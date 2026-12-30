import { can, type Me } from "karobar-core/shared";
import { audit, type Db, notFound, type Tx } from "karobar-core/server";
import { z } from "zod";

export const text = (max: number) => z.string().trim().max(max);
/** A date a school could mean. Anything else is a slip of the finger. */
export const schoolDay = z.iso.date().refine((d) => d >= "1990-01-01" && d < "2100-01-01", "Check the year of this date");
export const monthInput = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/, "Choose a month");

export const today = async (sql: Db | Tx): Promise<string> => (await sql<{ day: string }[]>`select school_today()::text as day`)[0]!.day;

/** The school year a day belongs to. Before the first year starts, that is the first one. */
export async function yearOf(sql: Db | Tx, day: string): Promise<{ id: string; name: string }> {
  const [year] = await sql<{ id: string; name: string }[]>`select id, name from school_years where id = year_on(${day}::date)`;
  return year!;
}

/** The body of an edit: only the fields a person changed, so it can't undo what a colleague did to the others. */
export const partly = <T extends z.ZodRawShape>(fields: T) => z.object(fields).partial().refine((b) => Object.keys(b).length > 0, "Nothing to change");
/** Logs the fields an edit really changed, if any did. `what` says whose they are. */
export async function auditEdit(tx: Tx, me: Me, action: string, id: string | null, what: object, before: object, after: object) {
  const was = before as Record<string, unknown>;
  const changed = Object.entries(after).filter(([k, v]) => was[k] !== v);
  if (changed.length > 0) await audit(tx, me.id, action, id, { from: Object.fromEntries(changed.map(([k]) => [k, was[k]])), to: { ...what, ...Object.fromEntries(changed) } });
}

export interface SectionInfo { id: string; classId: string; title: string; teacher: string | null }
/**
 * A section of this person's campus, for its class teacher or someone who looks after all of them.
 * To anyone else it looks as if it doesn't exist.
 */
export async function ownSection(sql: Db | Tx, me: Me, id: string): Promise<SectionInfo> {
  const [section] = await sql<SectionInfo[]>`
    select s.id, s.class_id, c.name || ' ' || s.name as title, f.name as teacher
    from sections s join classes c on c.id = s.class_id left join staff f on f.id = s.teacher_id
    where s.id = ${id} and c.branch_id = ${me.branchId} ${can(me, "attendance.any") ? sql`` : sql`and s.teacher_id = ${me.id}`}`;
  if (!section) throw notFound("Section");
  return section;
}

/** Whether anyone at a campus was marked on a day. That makes it a school day for good, whatever the weekly day off becomes. */
export const markedOn = (sql: Db | Tx, branchId: string, day: unknown) => sql`exists (select from attendance_days k join sections ks on ks.id = k.section_id join classes kc on kc.id = ks.class_id
  where kc.branch_id = ${branchId} and k.day = ${day as string})`;
/** Why there is no school on a day, or null if there is. */
export async function dayOff(sql: Db | Tx, branchId: string, day: string): Promise<string | null> {
  const [row] = await sql<{ holiday: string | null; weekly: boolean }[]>`
    select (select name from holidays where branch_id = ${branchId} and day = ${day}) as holiday,
      extract(dow from ${day}::date)::int = any(days_off) and not ${markedOn(sql, branchId, day)} as weekly from school_settings`;
  return row!.holiday ?? (row!.weekly ? "Weekly day off" : null);
}
