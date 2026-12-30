import { fileURLToPath } from "node:url";
import type { Product } from "karobar-core/server";
import { attendanceRoutes } from "./attendance.ts";
import { examRoutes } from "./exams.ts";
import { feeRoutes } from "./fees.ts";
import { schoolRoutes } from "./school.ts";
import { studentRoutes } from "./students.ts";

const path = (to: string) => fileURLToPath(new URL(to, import.meta.url));
// Nothing about money, and only their own sections: the routes check which those are.
const teacher = ["today.read", "sections.read", "attendance.write", "marks.write"];
// The core's cashier is the school office here.
const cashier = ["today.read", "sections.read", "students.read", "students.write", "fees.read", "fees.write"];
// The core's manager is the principal.
const manager = [...teacher, ...cashier, "attendance.any", "exams.manage", "discounts.write", "classes.write"];

export const product: Product = {
  webRoot: path("../dist"),
  migrations: { name: "school", dir: path("../migrations") },
  roles: { teacher, cashier, manager },
  routes: (app, sql) => {
    schoolRoutes(app, sql);
    studentRoutes(app, sql);
    attendanceRoutes(app, sql);
    feeRoutes(app, sql);
    examRoutes(app, sql);
  },
};
