# Karobar School

Admissions, attendance, fees and results for a small private school or academy. It runs on one computer in the building and keeps working when the internet is down.

![One family's account: what is owed, month by month, for two children](docs/family.png)

- **One account for each family**: brothers and sisters share one bill, and a payment settles the oldest month first
- **A month's fees in one step**, shown before they are created. Pressing twice, or two people pressing at once, never charges a student twice.
- **Fee slips on A4** with a bank, school and parent copy, for one family, a section or the whole school. A family gets one slip, printed with its eldest child's section.
- **Who is late**, for how many months and how much, with a reminder to paste into WhatsApp yourself
- **Attendance on a phone**: everyone is present until you press absent, late or leave. The month prints as a register.
- **Marks and result cards**: total, percent, grade, position and attendance. Marks saved without a connection are kept while the browser tab stays open, and sent when it is back.
- **A new school year**: move a whole section up at once, and choose who stays or leaves
- **Private by role**: a teacher sees only their own classes and nothing about money, and the office sees no marks
- **English and Urdu**, on a computer, tablet or phone

| Marking a class | A fee slip |
|---|---|
| <img src="docs/attendance.png" width="260" alt="A class on a phone, with one child absent and one late"> | <img src="docs/slip.png" width="560" alt="Three copies of one family's fee slip side by side"> |

> **Early version (0.1).** Try it alongside your current registers before you rely on it. Not here yet: an app or sign-in for parents, sending messages, a timetable, a library, transport routes, optional subjects, homework, selling books and uniforms, importing students from a spreadsheet, moving a family to another campus, and erasing the record of a child who left long ago. Teachers' pay belongs in [karobar-hr](https://github.com/ab069/karobar-hr). The Urdu needs a native reader's review.

## Install

You need [Docker](https://docs.docker.com/get-docker/).

```sh
git clone https://github.com/ab069/karobar-school.git
cd karobar-school
cp .env.example .env        # then set DB_PASSWORD in it
docker compose up -d --build
docker compose exec app node src/create-owner.ts
```

Open <http://localhost:3000> and sign in with the staff code and PIN you just chose. Then:

1. **Settings**: the school's name, the day fees are due, a late fee if you charge one, the bank account for slips, and your weekly day off
2. **Staff**: add the principal, the office and the teachers
3. **Classes**: add each class with its fees and subjects, then its sections and who teaches them
4. **Students**: admit them, with brothers and sisters in one family

**Phones, tablets and other computers** on the school's network need the two settings explained in `.env`. Keep parents and students on a separate Wi-Fi.

**To update**, run `git pull` and then `docker compose up -d --build`. Your data stays.

**Backups** are made every hour the computer is on, one file for each day, into the `backups` folder. They are kept for 30 days. Set `BACKUP_DIR` in `.env` to a folder that Google Drive or OneDrive syncs, so a fire or a theft doesn't take them too. A backup holds every child's record, so only the owner should be able to open that folder. The number at the end of a file's name belongs to one installation. To bring a backup into a new, empty installation, use the name of your file here:

```sh
docker compose stop app backup
docker compose exec -T db dropdb -U karobar karobar
docker compose exec -T db createdb -U karobar karobar
docker compose exec -T db pg_restore -U karobar -d karobar --single-transaction < backups/karobar-2026-12-31-123456.dump
docker compose start app backup
```

## Who can do what

| | Teacher | Office | Principal | Owner |
|---|:-:|:-:|:-:|:-:|
| Mark their own section today | ✓ | | ✓ | ✓ |
| See the guardian's phone and the health note | Own section | ✓ | ✓ | ✓ |
| Enter marks for their own subjects, in this school year's exams | ✓ | | ✓ | ✓ |
| Admissions with the health note, families, fees, payments, slips, cash drawer | | ✓ | ✓ | ✓ |
| Correct an earlier day's attendance, add exams, lock results, open last year's exams, change locked marks | | | ✓ | ✓ |
| Discounts, classes and their fees, moving a section up, holidays, reports, activity | | | ✓ | ✓ |
| School years, kinds of fees, late fee, grades, staff, campuses, settings | | | | ✓ |

## How fees work

- A discount comes off the regular monthly fee only, never off admission, exam or transport fees. A percent is rounded to the whole rupee.
- A payment settles the oldest month first. Anything over is kept as an advance and settles the next month's fees by itself.
- A child who joins in the middle of a month is billed the whole month. To charge less, the principal gives the child a discount in rupees before the fees are created, such as half the monthly fee with "Joined on the 16th" as the reason, and takes it away again afterwards.
- A child who left before the month's fees were created is not billed, but listed with the day they left. Tick them to charge them after all. A fee that was refunded is listed the same way, and is not charged again by itself.
- Fees are due on the day set in Settings, or three days after the bill was made if that is later. The slip shows that date, and nobody is late before it has passed.
- A late fee is never added silently. A person presses the button, and each family gets it once for a month.
- A family is never refused its bill because of a credit limit. Who is late is a list to act on, not a block.

## Work on it

Needs Node 24. Tests run against a real PostgreSQL that is downloaded for you, and in a real browser.

```sh
npm install
npx playwright install chromium
npm test                             # rules, access and money
npm run build && npm run test:e2e    # the screens
```

To run it by hand, set `DATABASE_URL` to a PostgreSQL 18 database, then `npm run dev:server` and `npm run dev`.

Sign-in, billing, family accounts, branches and staff live in [karobar-core](https://github.com/ab069/karobar-core), with [a guide to how apps are built on it](https://github.com/ab069/karobar-core/blob/main/docs/BUILDING.md). Security and children's privacy: see [SECURITY.md](SECURITY.md).

## Licence

[AGPL-3.0](LICENSE). You may use, change and sell it. If you let people use a changed version, including over a network, you must offer them its source.
