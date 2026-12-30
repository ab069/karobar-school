import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/noto-nastaliq-urdu/arabic-400.css";
import "@fontsource/noto-nastaliq-urdu/arabic-700.css";
import "karobar-core/ui/styles.css";
import "./school.css";
import { ActivityScreen, App, DrawerScreen, SalesScreen, StaffScreen, type Page } from "karobar-core/ui";
import { createRoot } from "react-dom/client";
import { AttendanceScreen } from "./attendance.tsx";
import { ClassesScreen } from "./classes.tsx";
import { ExamsScreen } from "./exams.tsx";
import { FeesScreen } from "./fees.tsx";
import { ReportsPage } from "./reports.tsx";
import { SettingsPage } from "./settings.tsx";
import { StudentsScreen } from "./students.tsx";
import { TodayScreen } from "./today.tsx";
import { labels, urdu } from "./urdu.ts";
import { signOutSafely, Waiting } from "./waiting.tsx";

const pages: Page[] = [
  { id: "today", label: "Today", needs: "today.read", screen: TodayScreen },
  { id: "students", label: "Students", needs: "students.read", screen: StudentsScreen },
  { id: "attendance", label: "Attendance", needs: "attendance.write", screen: AttendanceScreen },
  { id: "fees", label: "Fees", needs: "fees.write", screen: FeesScreen },
  { id: "exams", label: "Exams", needs: "marks.write", screen: ExamsScreen },
  { id: "sales", label: "Bills", needs: "sales.read", screen: SalesScreen },
  { id: "classes", label: "Classes", needs: "classes.write", screen: ClassesScreen },
  { id: "drawer", label: "Drawer", needs: "shift.use", screen: DrawerScreen },
  { id: "reports", label: "Reports", needs: "reports.read", screen: ReportsPage },
  { id: "activity", label: "Activity", needs: "audit.read", screen: ActivityScreen },
  { id: "staff", label: "Staff", needs: "staff.write", screen: StaffScreen },
  { id: "settings", label: "Settings", needs: "settings.write", screen: SettingsPage },
];

const everywhere = pages.map((page): Page => ({ ...page, screen: ({ me }) => <Waiting me={me}><page.screen me={me} /></Waiting> }));

createRoot(document.getElementById("root")!).render(<App product="Karobar School" pages={everywhere} phrases={urdu} labels={labels} signOut={signOutSafely} />);
