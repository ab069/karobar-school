import { writeFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** Set SCREENSHOTS to a folder to keep pictures of the screens. */
const shots = process.env.SCREENSHOTS;
export const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };

export async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);
}
export async function signIn(page: Page, code: string, address = "/") {
  await page.goto(address);
  await page.getByLabel("Staff code").fill(code);
  await page.getByLabel("PIN").fill("246810");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation")).toBeVisible();
}
export const signOut = (page: Page) => page.getByRole("button", { name: "Sign out" }).click();

/** Turns a printer's black and white bits back into a picture a person can look at. */
export async function savePicture(page: Page, bits: Buffer, name: string) {
  if (!shots) return;
  const url = await page.evaluate(({ data, across }) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: across * 8, height: data.length / across });
    const pen = canvas.getContext("2d")!;
    const image = pen.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < data.length * 8; i++) image.data.set((data[i >> 3]! << (i & 7)) & 0x80 ? [0, 0, 0, 255] : [255, 255, 255, 255], i * 4);
    pen.putImageData(image, 0, 0);
    return canvas.toDataURL();
  }, { data: [...bits], across: 72 });
  await writeFile(`${shots}/${name}.png`, Buffer.from(url.split(",")[1]!, "base64"));
}

/** Calls the server as the person signed in on this page, to set a test up quickly. */
export async function send(page: Page, path: string, body: unknown) {
  const res = await page.request.post(`/api${path}`, { data: body, headers: { "x-karobar": "1" } });
  expect(res.ok(), await res.text()).toBe(true);
}

/** Waits until no part of the page still says it is loading. */
export const loaded = (page: Page) => expect(page.locator("main").getByText(/^(Loading|لوڈ ہو رہا ہے)$/)).toHaveCount(0);

/** Opens every page in the menu at a phone's width, and fails if one is wider than the screen or not accessible. Sign in as the owner first. */
export async function fitsPhone(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  const wide: string[] = [];
  for (const link of await page.getByRole("navigation").getByRole("link").all()) {
    await link.click();
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(page.locator("main h1, main h2, main [type=search]").first()).toBeVisible();
    // What a page loads has to fit too, not only its heading.
    await loaded(page);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    await accessible(page);
    if (width > 390) wide.push(`${await link.innerText()}: ${width}`);
  }
  expect(wide).toEqual([]);
}
