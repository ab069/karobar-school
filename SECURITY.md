# Security

Report a vulnerability privately: open the repository's **Security** tab and choose **Report a vulnerability**. Please don't open a public issue.

## What this protects against

Karobar School runs on the school's own computer and is used over the school's network. It keeps records about children, so who can read them matters as much as the money. In order of how likely they are:

| Threat | What stops it |
|---|---|
| Staff hiding theft: deleting a sale, giving friends big discounts, false refunds | Sales, payments, stock and cash records are append-only in the database. Discounts over 10%, all refunds, going over a credit limit and correcting a customer's balance need a manager. Every such action is in the activity log. |
| A teacher looking up children they don't teach | The server gives a teacher only their own sections and subjects, and answers "not found" for any other address. A class teacher also sees the guardian's name and phone, the health note and who may collect the child, only while the child is in their section. Last year's exams are closed to teachers. A subject teacher sees names, numbers and marks. |
| A teacher or the office seeing what they don't need | Nothing about money is sent to a teacher, and no marks are sent to the office. The office does see the health note, because it writes it down when a child is admitted. The fields are left out of the answer, not only hidden on the screen, and tests check that. |
| Staff of another campus | Every student, section, exam and family account belongs to one campus, and staff reach only their own. |
| Quiet changes to a child's record | Attendance corrected after the day, any change to a mark that was already saved, discounts, leaving and changes to a student are in the activity log with the person and the time. |
| Giving a relative cheaper fees | Only the principal or the owner sets a discount, with a reason. The report lists discounts by reason. |
| Someone on the school's Wi-Fi guessing PINs | Five wrong tries lock a staff code for 15 minutes, and one address gets 30 tries a minute. PINs are stored with Argon2id. |
| A stolen or shared tablet | Sessions end after 12 hours, and at once when the person is switched off or their PIN changes. |
| A malicious website open in the same browser | `SameSite=Strict` cookies, and a required header other sites can't send. |
| A changed price sent from the browser | The server prices every sale itself. |
| Using the printer setting to reach other machines | Only private network addresses are allowed, only on the printer port, and only the owner can set one. |
| A route added without an access check | The server refuses to start. |

## What it does not protect against

- Anyone who can read the backups. They hold every child's name, birth date, health note and phone number, and they are not encrypted. Keep them in a folder only the owner can open, also in the cloud.
- What is printed or copied. Fee slips, registers, result cards and the reminder message leave the app's care.
- Someone using a shared tablet after a teacher who walked away. Sign out when you leave: marks that are not saved yet have to be saved or thrown away first, so nothing stays behind. If the session ended by itself, those marks stay in the browser tab, without children's names, until that teacher signs in there again or the tab is closed.
- Keeping records too long. There is no button yet to erase a child who left years ago.
- Someone with the database password or physical access to the server. They can switch the append-only rules off. Encrypt the disk and lock the machine away.
- Someone on the network deliberately locking a colleague out by typing five wrong PINs, or using up the 30 sign-in tries a minute that one address gets. Behind Docker Desktop, or any router that hides addresses, every device may count as one address. Keep parents and students off the staff network.
- Someone on the network printing to the receipt printer or opening the drawer directly. Receipt printers have no password.
- Reading traffic on the network when the app is served over plain `http`. Use `https`.
