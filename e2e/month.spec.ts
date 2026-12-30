import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { accessible, fitsPhone, loaded, shot, signIn, signOut } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const shots = process.env.SCREENSHOTS;
let today = "";
const day = (offset: number) => new Date(Date.parse(today) + offset * 86_400_000).toISOString().slice(0, 10);
const month = (offset: number) => { const at = new Date(`${today.slice(0, 7)}-01`); at.setUTCMonth(at.getUTCMonth() + offset); return at.toISOString().slice(0, 7); };

async function call(page: Page, method: string, path: string, data?: unknown) {
  const res = await page.request.fetch(`/api${path}`, { method, headers: { "x-karobar": "1" }, ...(data ? { data } : {}) });
  expect(res.ok(), `${method} ${path}: ${await res.text()}`).toBe(true);
  return res.status() === 204 ? undefined : res.json();
}
const link = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
const dialog = (page: Page) => page.getByRole("dialog").last();
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).click();

/** Presses a print button, then looks at the paper as the printer would get it. */
async function printed(page: Page, name: string, how: () => Promise<void>, size: { width: number; height: number }) {
  await page.evaluate(() => { (window as { prints?: number }).prints = 0; window.print = () => { (window as { prints?: number }).prints! += 1; }; });
  await how();
  await expect.poll(() => page.evaluate(() => (window as { prints?: number }).prints)).toBe(1);
  const before = page.viewportSize()!;
  await page.emulateMedia({ media: "print" });
  await page.setViewportSize(size);
  await expect(page.locator(".print-only")).toBeVisible();
  await expect(page.locator("#root")).toBeHidden();
  await shot(page, name);
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, ...(shots ? { path: `${shots}/${name}.pdf` } : {}) });
  await page.emulateMedia({ media: null });
  await page.setViewportSize(before);
  return (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
}
const wide = { width: 1123, height: 794 };
const tall = { width: 794, height: 1123 };

const names = [["Ahmed Farooq", "boy", "Farooq Azam"], ["Ayesha Tariq", "girl", "Tariq Mehmood"], ["Bilal Hussain", "boy", "Sajjad Hussain"], ["Fatima Noor", "girl", "Noor Muhammad"], ["Hamza Iqbal", "boy", "Iqbal Javed"], ["Maryam Saleem", "girl", "Saleem Akhtar"]] as const;
const subjects = [["English", 1_000, 330], ["Urdu", 1_000, 330], ["Mathematics", 1_000, 400], ["Science", 750, 250]] as const;
const exam = randomUUID();

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await signIn(page, "owner");
  const school = await call(page, "GET", "/school");
  today = school.today;
  await call(page, "PUT", "/settings", { ...(await call(page, "GET", "/settings")), shopName: "Chiragh Public School", address: "12 College Road, Sargodha", phone: "048 0000000", receiptFooter: "Please keep this receipt." });
  // Every day is a school day here, so the tests also pass on a Sunday.
  await call(page, "PATCH", "/school", { dueDay: 10, lateFee: 20_000, bankDetails: "Sargodha Bank, College Road. Account 0000 1234 5678", daysOff: [], grades: school.grades });
  await call(page, "PATCH", `/years/${school.years.at(-1).id}`, { name: school.years.at(-1).name, starts: `${month(-6)}-01` });
  for (const [code, name, role] of [["imran", "Imran", "cashier"], ["nasreen", "Nasreen Akhtar", "manager"], ["sadia", "Sadia Noor", "teacher"], ["kamran", "Kamran Ali", "teacher"]]) {
    await call(page, "POST", "/staff", { code, name, role, secret: "246810" });
  }
  const teachers = await call(page, "GET", "/teachers") as { id: string; name: string }[];
  const teacher = (name: string) => teachers.find((x) => x.name === name)!.id;
  const heads = await call(page, "GET", "/fee-heads") as { id: string; name: string }[];
  const head = (name: string) => heads.find((h) => h.name === name)!.id;
  let first = "";
  for (const [name, fee, letters] of [["Class 5", 420_000, ["A", "B"]], ["Class 6", 450_000, ["A"]]] as const) {
    const { id } = await call(page, "POST", "/classes", { name });
    await call(page, "PUT", `/classes/${id}/fees`, { fees: [{ headId: head("Monthly fee"), amount: fee }, { headId: head("Admission fee"), amount: 500_000 }, { headId: head("Transport"), amount: 180_000 }, { headId: head("Exam fee"), amount: 60_000 }] });
    for (const [subject, total, pass] of subjects) await call(page, "POST", `/classes/${id}/subjects`, { name: subject, total, pass });
    for (const letter of letters) {
      const section = await call(page, "POST", `/classes/${id}/sections`, { name: letter, teacherId: letter === "A" ? teacher("Sadia Noor") : teacher("Kamran Ali") });
      first ||= section.id;
    }
  }
  const [five] = await call(page, "GET", "/classes");
  await call(page, "PATCH", `/sections/${first}`, { name: "A", teacherId: teacher("Sadia Noor"), active: true, teaching: five.subjects.map((u: { id: string; name: string }) => ({ subjectId: u.id, teacherId: teacher(u.name === "Mathematics" ? "Sadia Noor" : "Kamran Ali") })) });
  for (const [i, [name, sex, guardian]] of names.entries()) {
    await call(page, "POST", "/students", {
      id: randomUUID(), name, sex, born: `2015-0${i + 1}-14`, admittedOn: `${month(-6)}-05`, sectionId: first, heads: i % 3 === 0 ? [head("Transport")] : [], healthNote: i === 2 ? "Asthma. Inhaler is in his bag." : "",
      family: { id: randomUUID(), name: guardian, phone: `0300-000012${i}` },
    });
  }
  await call(page, "POST", "/test-day", { day: `${month(-1)}-01` });
  const { total } = await call(page, "GET", `/fees/plan?month=${month(-1)}`);
  await call(page, "POST", "/fees", { id: randomUUID(), month: month(-1), heads: [], expectedTotal: total });
  await call(page, "POST", "/test-day", { day: null });
  await call(page, "POST", "/exams", { id: exam, name: "First term", starts: day(-7), ends: today });
  for (const back of [1, 2, 3]) await call(page, "PUT", `/attendance/${first}/${day(-back)}`, { version: 0, away: [] });
  await page.close();
});

test("the office admits two children of one family", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "imran");
  await expect(page.getByRole("heading", { name: "Collected today" })).toBeVisible();
  await expect(page.getByRole("navigation").getByRole("link", { name: "Exams" })).toHaveCount(0);
  await accessible(page);
  await shot(page, "01-office-today");
  await link(page, "Drawer");
  await page.getByLabel("Starting cash").fill("2000");
  await press(page, "Open drawer");

  await link(page, "Students");
  await press(page, "Admit a student");
  await expect(page.getByLabel("Admission fee")).toBeChecked();
  await accessible(page);
  await shot(page, "02-admit");
  await page.getByLabel("Guardian's name").fill("Raza Ahmed");
  await page.getByLabel("Guardian's phone").fill("0300-0000555");
  await page.getByLabel("Student's name").fill("Ali Raza");
  await page.getByLabel("Date of birth").fill("2015-02-10");
  await page.getByLabel("Boy", { exact: true }).check();
  await dialog(page).getByLabel("Section").selectOption({ label: "Class 5 A" });
  await press(page, "Admit");
  await expect(page.getByRole("dialog", { name: "Ali Raza" })).toContainText("Class 5 A");
  await expect(page.getByRole("dialog").getByRole("button", { name: "Discount" })).toHaveCount(0);
  await accessible(page);
  await shot(page, "03-student");
  await page.keyboard.press("Escape");

  await press(page, "Admit a student");
  await page.getByLabel("Is a brother or sister already here?").fill("raza");
  await press(page, /^Raza Ahmed/);
  await page.getByLabel("Student's name").fill("Hira Raza");
  await page.getByLabel("Date of birth").fill("2016-08-21");
  await page.getByLabel("Girl").check();
  await dialog(page).getByLabel("Section").selectOption({ label: "Class 6 A" });
  await page.getByLabel("Transport").check();
  await press(page, "Admit");
  await expect(page.getByRole("dialog", { name: "Hira Raza" }).getByRole("button", { name: /Ali Raza/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByLabel("Find a student").fill("0300-0000555");
  await expect(page.getByRole("row")).toHaveCount(3);
  await page.getByLabel("Find a student").fill("");
  await accessible(page);
  await shot(page, "04-students");
  expect(problems).toEqual([]);
});

test("the office creates the month's fees, takes a part payment and prints the slip", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "imran");
  await link(page, "Fees");
  await press(page, "Create fees");
  await expect(page.getByRole("row", { name: /Raza Ahmed/ })).toContainText("20,500");
  // An exam fee ticked for one month must not go along to the next.
  await page.getByLabel("Exam fee").check();
  await expect(page.locator(".facts > div", { hasText: "Exam fee" })).toContainText("Students: 8");
  await press(page, "Later month");
  await expect(page.getByLabel("Exam fee")).not.toBeChecked();
  await expect(page.locator(".facts > div", { hasText: "Exam fee" })).toHaveCount(0);
  await press(page, "Earlier month");
  await expect(page.getByLabel("Exam fee")).not.toBeChecked();
  await expect(page.getByRole("row", { name: /Raza Ahmed/ })).toContainText("20,500");
  await accessible(page);
  await shot(page, "05-create");
  await press(page, /^Create bills for .* \(7\)$/);
  await expect(page.getByText(/^Every fee for .* has been created\.$/)).toBeVisible();

  await press(page, "Take a payment");
  await page.getByLabel("Find a family").fill("raza");
  await expect(page.getByRole("row")).toHaveCount(2);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Raza Ahmed" })).toBeVisible();
  await press(page, "Take payment");
  await page.getByLabel("Amount").fill("12000");
  await expect(dialog(page).getByRole("status")).toContainText("8,500 still open");
  await accessible(page);
  await shot(page, "06-pay");
  await dialog(page).getByRole("button", { name: "Take payment" }).click();
  await expect(page.getByRole("dialog", { name: "Fee receipt" })).toContainText("8,500");
  await accessible(page);
  await shot(page, "07-receipt");
  await printed(page, "08-receipt-paper", () => press(page, "Print receipt"), { width: 302, height: 600 });
  await page.keyboard.press("Escape");
  await expect(page.locator(".total")).toContainText("8,500");
  await accessible(page);
  await shot(page, "09-family");
  expect(await printed(page, "10-slip", () => page.locator(".total").getByRole("button", { name: "Print slip" }).click(), wide)).toBe(1);
  await expect(page.locator(".slip")).toHaveCount(3);
  await expect(page.locator(".slip").first().locator("tfoot")).toContainText("8,500");
  await press(page, "Edit family");
  await accessible(page);
});

test("the office prints a section's slips, reminds who is late and adds a late fee", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "imran");
  await link(page, "Fees");
  await press(page, "Print slips");
  expect(await printed(page, "11-section-slips", () => press(page, "Print slips (7)"), wide)).toBe(7);
  await accessible(page);
  await shot(page, "12-slips");
  // Hira is in another section, but her family has one slip, with her elder brother's.
  await page.getByLabel("Section").selectOption({ label: "Class 6 A" });
  await expect(page.getByRole("row", { name: /Raza Ahmed/ })).toContainText("Printed with Class 5 A");
  await expect(page.getByRole("button", { name: "Print slips (0)" })).toBeDisabled();
  await page.getByLabel("Section").selectOption({ label: "Whole school" });
  expect(await printed(page, "12-school-slips", () => press(page, "Print slips (7)"), wide)).toBe(7);

  await press(page, "Who is late");
  const late = page.getByRole("row", { name: /Tariq Mehmood/ });
  await expect(late).toContainText("Ayesha Tariq");
  await accessible(page);
  await shot(page, "13-late");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await press(page, "Copy a message for Tariq Mehmood");
  await expect(page.getByText("Copied")).toBeVisible();
  const message = await page.evaluate(() => navigator.clipboard.readText());
  expect(message).toMatch(/^Dear Tariq Mehmood, the school fees for .*Chiragh Public School$/);
  expect(message).not.toMatch(/https?:|wa\.me/);

  await press(page, "Late fee");
  await press(page, "Earlier month");
  await expect(page.getByRole("button", { name: "Add a late fee to these families (6)" })).toBeVisible();
  await accessible(page);
  await shot(page, "14-late-fee");
  await press(page, "Add a late fee to these families (6)");
  await expect(page.getByText("Nobody is late for this month, or they already have a late fee.")).toBeVisible();
});

test("a class teacher marks attendance on a phone, and only the principal corrects an earlier day", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "sadia");
  for (const hidden of ["Fees", "Students", "Bills", "Drawer"]) await expect(page.getByRole("navigation").getByRole("link", { name: hidden, exact: true })).toHaveCount(0);
  await accessible(page);
  await shot(page, "15-teacher-today");
  await press(page, "Mark attendance Class 5 A");
  await page.getByRole("group", { name: "Bilal Hussain" }).getByRole("button", { name: "Absent" }).click();
  await page.getByRole("group", { name: "Fatima Noor" }).getByRole("button", { name: "Late" }).click();
  await expect(page.getByText("Present: 6 of 7")).toBeVisible();
  await accessible(page);
  await shot(page, "16-mark");
  await press(page, "Save attendance");
  await expect(page.getByRole("button", { name: "Correct attendance Class 5 A" })).toBeVisible();
  await press(page, "Class list Class 5 A");
  await expect(page.getByRole("row", { name: /Bilal Hussain/ })).toContainText("Inhaler");
  await accessible(page);
  await link(page, "Attendance");
  await press(page, "Day before");
  await expect(page.getByText("Only the principal can change an earlier day")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await signOut(page);

  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "nasreen");
  await link(page, "Attendance");
  await press(page, "Day before");
  await page.getByRole("group", { name: "Hamza Iqbal" }).getByRole("button", { name: "Leave" }).click();
  await press(page, "Save changes");
  await expect(page.getByText("Present: 5 of 6")).toBeVisible();
  await accessible(page);
  await shot(page, "17-correct");
  await press(page, "Whole month");
  await expect(page.getByRole("row", { name: /Bilal Hussain/ })).toBeVisible();
  await accessible(page);
  await shot(page, "18-register");
  expect(await printed(page, "19-register-paper", () => press(page, "Print register"), wide)).toBe(1);
});

test("two people marking one section never overwrite each other silently", async ({ page, browser }) => {
  await signIn(page, "nasreen");
  await link(page, "Attendance");
  await page.getByLabel("Section").selectOption({ label: "Class 6 A" });
  await expect(page.getByRole("group", { name: "Hira Raza" })).toBeVisible();
  const other = await browser.newPage();
  await signIn(other, "sadia");
  await other.getByRole("button", { name: "Mark attendance Class 6 A" }).click();
  await other.getByRole("group", { name: "Hira Raza" }).getByRole("button", { name: "Late" }).click();
  await other.getByRole("button", { name: "Save attendance" }).click();
  await expect(other.getByRole("button", { name: "Correct attendance Class 6 A" })).toBeVisible();
  await other.close();
  await press(page, "Save attendance");
  await expect(page.getByRole("alert")).toContainText("Someone else saved this section while you were marking it.");
  await expect(page.getByRole("group", { name: "Hira Raza" }).getByRole("button", { name: "Late" })).toHaveAttribute("aria-pressed", "true");
});

test("marks typed while the connection is down are kept, and sent when it is back", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "sadia");
  await press(page, "Enter marks Mathematics Class 5 A");
  await page.getByLabel("Marks for Ahmed Farooq").fill("120");
  await expect(page.getByText("Check the marks for Ahmed Farooq. The most is 100.")).toBeVisible();
  await page.getByLabel("Marks for Ahmed Farooq").fill("88");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Marks for Ali Raza")).toBeFocused();
  await page.keyboard.type("91.5");
  await context.setOffline(true);
  await press(page, "Save marks");
  await expect(page.getByText("No connection. Your marks are kept on this device")).toBeVisible();
  await page.getByLabel("Marks for Ayesha Tariq").fill("88");
  await accessible(page);
  await shot(page, "20-offline");
  await context.setOffline(false);
  await expect(page.getByText("Entered: 3 of 7")).toBeVisible();
  // Leaving before saving keeps what was typed too.
  await page.getByLabel("Marks for Bilal Hussain").fill("35");
  await page.reload();
  await press(page, "Enter marks Mathematics Class 5 A");
  await expect(page.getByLabel("Marks for Bilal Hussain")).toHaveValue("35");
  await expect(page.getByLabel("Marks for Ali Raza")).toHaveValue("91.5");
  await page.getByLabel("Marks for Fatima Noor").fill("72");
  await press(page, "Absent Hamza Iqbal");
  await page.getByLabel("Marks for Maryam Saleem").fill("64");
  await press(page, "Save marks");
  await expect(page.getByText("Entered: 7 of 7")).toBeVisible();
  await accessible(page);
  await shot(page, "21-marks");
});

test("a colleague's mark is never overwritten by a forgotten one, and a mark in the wrong row can be taken back", async ({ page, browser }) => {
  await signIn(page, "kamran");
  await press(page, "Enter marks English Class 5 A");
  await page.getByLabel("Marks for Ahmed Farooq").fill("55");
  await page.getByLabel("Marks for Bilal Hussain").fill("40");
  await press(page, "Back");
  const other = await browser.newPage();
  await signIn(other, "nasreen");
  const { sections } = await call(other, "GET", `/exams/${exam}`) as { sections: { id: string; title: string; sheets: { subjectId: string; subject: string }[] }[] };
  const five = sections.find((s) => s.title === "Class 5 A")!;
  const sheet = `/marks/${exam}/${five.id}/${five.sheets.find((s) => s.subject === "English")!.subjectId}`;
  const marks = async () => Object.fromEntries((await call(other, "GET", sheet)).students.map((s: { name: string; marks?: number }) => [s.name, s.marks]));
  const { students } = await call(other, "GET", sheet) as { students: { id: string; name: string }[] };
  await call(other, "PUT", sheet, { rows: [{ id: students.find((s) => s.name === "Ahmed Farooq")!.id, marks: 610 }] });

  await press(page, "Enter marks English Class 5 A");
  await expect(page.getByLabel("Marks for Ahmed Farooq")).toHaveValue("61");
  await expect(page.getByRole("alert")).toContainText("Ahmed Farooq: 55");
  await expect(page.getByLabel("Marks for Bilal Hussain")).toHaveValue("40");
  await accessible(page);
  await shot(page, "21a-colleague");
  await press(page, "Save marks");
  await expect(page.getByText("Marks saved")).toBeVisible();
  expect(await marks()).toMatchObject({ "Ahmed Farooq": 610, "Bilal Hussain": 400 });

  await page.getByLabel("Marks for Bilal Hussain").fill("");
  await expect(page.getByText("Not saved yet: 1")).toBeVisible();
  await press(page, "Save marks");
  await expect(page.getByText(/^Entered: 1 of/)).toBeVisible();
  await expect(page.getByText("Not saved yet: 1")).toHaveCount(0);
  expect((await marks())["Bilal Hussain"]).toBeUndefined();
  await other.close();
});

test("marks saved offline are sent from any page, and nothing stays on the device after signing out", async ({ page, context }) => {
  await signIn(page, "kamran");
  const enter = async (subject: string, name: string, mark: string) => { await press(page, `Enter marks ${subject} Class 5 A`); await page.getByLabel(`Marks for ${name}`).fill(mark); };
  const kept = () => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("marks")).length);
  await enter("Science", "Ayesha Tariq", "60");
  await context.setOffline(true);
  await press(page, "Save marks");
  await expect(page.getByText("No connection. Your marks are kept on this device")).toBeVisible();
  await press(page, "Back");
  await expect(page.getByText("They are sent when the connection is back.")).toBeVisible();
  await accessible(page);
  await shot(page, "21b-waiting");
  await context.setOffline(false);
  await expect(page.getByText("Marks saved")).toBeVisible();
  await expect(page.getByText("Marks that are not saved yet")).toHaveCount(0);
  await page.reload();
  await press(page, "Enter marks Science Class 5 A");
  await expect(page.getByLabel("Marks for Ayesha Tariq")).toHaveValue("60");

  await page.getByLabel("Marks for Fatima Noor").fill("51");
  await press(page, "Back");
  await signOut(page);
  await expect(page.getByRole("dialog", { name: "Marks that are not saved yet" })).toContainText("Science, Class 5 A");
  await accessible(page);
  await shot(page, "21c-leaving");
  await press(page, "Save them and sign out");
  await expect(page.getByLabel("Staff code")).toBeVisible();
  expect(await kept()).toBe(0);

  await signIn(page, "kamran");
  await press(page, "Enter marks Science Class 5 A");
  await expect(page.getByLabel("Marks for Fatima Noor")).toHaveValue("51");
  await page.getByLabel("Marks for Fatima Noor").fill("52");
  await signOut(page);
  await press(page, "Throw them away and sign out");
  await expect(page.getByLabel("Staff code")).toBeVisible();
  expect(await kept()).toBe(0);
  await signIn(page, "kamran");
  await press(page, "Enter marks Science Class 5 A");
  await expect(page.getByLabel("Marks for Fatima Noor")).toHaveValue("51");
});

test("a form waits for its lists, so saving early can't clear what was chosen", async ({ page }) => {
  await signIn(page, "nasreen");
  const [ahmed] = await call(page, "GET", "/students?q=Ahmed%20Farooq") as { id: string }[];
  const before = await call(page, "GET", `/students/${ahmed!.id}`) as { heads: string[] };
  expect(before.heads).toHaveLength(1);
  for (const list of ["fee-heads", "teachers"]) await page.route(`**/api/${list}`, (route) => route.abort());
  await link(page, "Students");
  await press(page, "Ahmed Farooq");
  await press(page, "Edit");
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Save" })).toHaveCount(0);
  await page.unroute("**/api/fee-heads");
  await dialog(page).getByRole("button", { name: "Try again" }).click();
  await expect(dialog(page).getByLabel("Transport")).toBeChecked();
  await dialog(page).getByLabel("Who may collect them").fill("His uncle, Imtiaz");
  await press(page, "Save");
  await expect(page.getByRole("dialog", { name: "Ahmed Farooq" })).toContainText("His uncle, Imtiaz");
  expect(await call(page, "GET", `/students/${ahmed!.id}`)).toMatchObject({ heads: before.heads });
  await page.keyboard.press("Escape");
  await link(page, "Classes");
  await press(page, "Class 5 A");
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Save" })).toHaveCount(0);
});

test("the principal locks the results and prints a result card", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "nasreen");
  const { sections } = await call(page, "GET", `/exams/${exam}`) as { sections: { id: string; title: string; sheets: { subjectId: string; subject: string; total: number }[] }[] };
  const five = sections.find((s) => s.title === "Class 5 A")!;
  for (const [k, sheet] of five.sheets.filter((s) => s.subject !== "Mathematics").entries()) {
    const { students } = await call(page, "GET", `/marks/${exam}/${five.id}/${sheet.subjectId}`);
    await call(page, "PUT", `/marks/${exam}/${five.id}/${sheet.subjectId}`, { rows: students.map((s: { id: string; marks?: number }, i: number) => ({ id: s.id, was: s.marks, marks: [610, 700, 700, 420, 680, 590, 660][(i + k) % 7]! })) });
  }
  await link(page, "Exams");
  await accessible(page);
  await press(page, "First term");
  await accessible(page);
  await shot(page, "22-exam");
  await press(page, "Subjects and totals");
  await accessible(page);
  await shot(page, "23-papers");
  await press(page, "Back");
  await press(page, "Results Class 5 A");
  await expect(page.getByRole("row", { name: /Hamza Iqbal/ })).toContainText("Missed a paper");
  await press(page, "Lock results");
  await accessible(page);
  await dialog(page).getByRole("button", { name: "Lock results" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Locked", { exact: true })).toBeVisible();
  await accessible(page);
  await shot(page, "24-results");
  expect(await printed(page, "25-result-card", () => press(page, "Print the result card of Ali Raza"), tall)).toBe(1);
  await expect(page.locator(".result-card")).toContainText("Chiragh Public School");
  expect(await printed(page, "26-all-cards", () => press(page, "Print all result cards"), tall)).toBe(7);

  await press(page, "Back");
  await press(page, "Class 5 A Mathematics");
  await page.getByLabel("Marks for Bilal Hussain").fill("41");
  await press(page, "Save marks");
  await expect(page.getByRole("alert")).toContainText("Give a reason");
  await page.getByLabel("Reason").fill("Question 4 was added up wrongly");
  await press(page, "Save marks");
  await expect(page.getByText("Marks saved")).toBeVisible();
  await accessible(page);
});

test("the principal gives a discount, and moves a section up into the next year", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "owner");
  await link(page, "Settings");
  await press(page, "Add year");
  await page.getByLabel("Name", { exact: true }).fill("Next year");
  await page.getByLabel("First day").fill(day(60));
  await accessible(page);
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Next year")).toBeVisible();
  await press(page, "Add a fee");
  await accessible(page);
  await page.keyboard.press("Escape");
  await accessible(page);
  await shot(page, "27-settings");
  await signOut(page);

  await signIn(page, "nasreen");
  await link(page, "Students");
  await press(page, "Ali Raza");
  await press(page, "Discount");
  await page.getByLabel("Percent").last().fill("25");
  await page.getByLabel("Reason").fill("Brother or sister at school");
  await accessible(page);
  await shot(page, "28-discount");
  await press(page, "Save");
  await expect(page.getByRole("dialog", { name: "Ali Raza" })).toContainText("25%");
  await press(page, "Left the school");
  await accessible(page);
  await page.keyboard.press("Escape");
  await press(page, "Edit");
  await accessible(page);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  await link(page, "Classes");
  await accessible(page);
  await shot(page, "29-classes");
  for (const open of ["Add class", "Set fees Class 5", "Add subject Class 5", "Class 5 A", "Add holiday"]) {
    await press(page, open);
    await expect(page.getByRole("dialog")).toBeVisible();
    await accessible(page);
    if (open === "Class 5 A") await shot(page, "30-section");
    await page.keyboard.press("Escape");
  }
  await press(page, "Move up Class 5 A");
  await expect(page.getByLabel("Those who move up go to")).toHaveValue(/.+/);
  await page.getByRole("group", { name: "Bilal Hussain" }).getByRole("button", { name: "Stays" }).click();
  await page.getByRole("group", { name: "Hamza Iqbal" }).getByRole("button", { name: "Leaves" }).click();
  await page.getByLabel("Reason for leaving").fill("Moving to Lahore");
  await accessible(page);
  await shot(page, "31-move-up");
  await press(page, "Move students (7)");
  await expect(page.getByText("Moved up: 5. Stayed: 1. Left: 1.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Move up Class 5 A" })).toHaveCount(0);
});

test("a child who left before the bills were made can still be charged", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "imran");
  const section = (await call(page, "GET", "/sections") as { id: string; title: string }[]).find((s) => s.title === "Class 5 B")!.id;
  const student = randomUUID();
  await call(page, "POST", "/students", { id: student, name: "Usman Ghani", sex: "boy", born: "2015-05-05", admittedOn: `${month(-1)}-01`, sectionId: section, heads: [], family: { id: randomUUID(), name: "Ghani Khan", phone: "" } });
  await call(page, "POST", `/students/${student}/leave`, { leftOn: `${month(-1)}-28`, reason: "Moved away" });
  await link(page, "Fees");
  await press(page, "Create fees");
  await press(page, "Earlier month");
  const list = page.getByRole("region", { name: /^Not charged/ });
  await expect(list).toContainText(/Usman Ghani .*Left on 28 .*, not charged/);
  await accessible(page);
  await shot(page, "32-left");
  await list.getByLabel("Charge anyway Usman Ghani").check();
  await press(page, /^Create bills for .* \(1\)$/);
  await expect(page.getByText(/^Every fee for .* has been created\.$/)).toBeVisible();
  await expect(list).toHaveCount(0);
});

for (const lang of ["English", "Urdu"]) {
  test(`every page fits a phone and is accessible for the owner in ${lang}`, async ({ page }) => {
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(e.message));
    await signIn(page, "owner");
    if (lang === "Urdu") await press(page, "اردو");
    await fitsPhone(page);
    if (shots) for (const [i, item] of (await page.getByRole("navigation").getByRole("link").all()).entries()) {
      await item.click();
      await loaded(page);
      await page.screenshot({ path: `${shots}/${lang}-${String(i).padStart(2, "0")}.png`, fullPage: true });
    }
    expect(problems).toEqual([]);
  });
}

test("the fee slip and the result card are right in Urdu", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "nasreen");
  await press(page, "اردو");
  await link(page, "فیس");
  await page.getByRole("searchbox").fill("raza");
  await press(page, "Raza Ahmed");
  expect(await printed(page, "40-slip-urdu", () => page.locator(".total").getByRole("button", { name: "سلپ پرنٹ کریں" }).click(), wide)).toBe(1);
  await expect(page.locator(".slip").first()).toContainText("بینک کی کاپی");
  await link(page, "امتحانات");
  await press(page, "First term");
  await press(page, "نتیجہ Class 5 A");
  await shot(page, "41-results-urdu");
  expect(await printed(page, "42-card-urdu", () => press(page, "Ali Raza کا رزلٹ کارڈ پرنٹ کریں"), tall)).toBe(1);
});
