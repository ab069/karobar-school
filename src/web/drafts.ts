import { parseDecimal, type Me } from "karobar-core/shared";
import { api, ApiError } from "karobar-core/ui";
import { useSyncExternalStore } from "react";
import { MARK_SCALE, type MarkSheet } from "../shared.ts";

/** What was typed for one student. `was` is the mark on screen when typing began, so a colleague's later one is never overwritten unseen. */
export interface Typing { text: string; absent: boolean; was?: number | null | undefined }
export type Typed = Record<string, Typing>;
/** What was typed on one mark sheet and the server doesn't have yet. It stays in the browser, so it holds no names of children. */
export interface Draft {
  path: string; subject: string; section: string; total: number; typed: Typed; reason: string;
  /** Save was pressed without a connection, so it is sent as soon as there is one. */
  send: boolean;
}

/** Tenths, null when absent, undefined when nothing is entered, or "bad". */
export function readMark(typed: Typing, total: number): number | null | undefined | "bad" {
  if (typed.absent) return null;
  if (typed.text.trim() === "") return undefined;
  const n = parseDecimal(typed.text.trim(), MARK_SCALE);
  return n === null || n < 0 || n > total ? "bad" : n;
}
export const isBad = (d: Draft) => Object.values(d.typed).some((v) => readMark(v, d.total) === "bad");
/** The changes to send. One without marks takes back what was entered. */
export const rowsOf = (d: Pick<Draft, "typed" | "total">) => Object.entries(d.typed).flatMap(([id, v]) => {
  const marks = readMark(v, d.total);
  return marks === "bad" || marks === v.was ? [] : [{ id, marks, was: v.was }];
});

// Session storage, so it survives a reload but not the tab.
const prefix = (me: Me) => `marks ${me.id} `;
const listeners = new Set<() => void>();
let version = 0;
let opened: string | undefined;
const changed = () => { version++; for (const tell of listeners) tell(); };

export function readDraft(me: Me, path: string): Draft | undefined {
  const saved = sessionStorage.getItem(prefix(me) + path);
  return saved === null ? undefined : JSON.parse(saved) as Draft;
}
export function keepDraft(me: Me, draft: Draft) {
  if (Object.keys(draft.typed).length === 0) sessionStorage.removeItem(prefix(me) + draft.path);
  else sessionStorage.setItem(prefix(me) + draft.path, JSON.stringify(draft));
  changed();
}
export const draftsOf = (me: Me): Draft[] => Object.keys(sessionStorage).filter((k) => k.startsWith(prefix(me))).toSorted()
  .map((k) => JSON.parse(sessionStorage.getItem(k)!) as Draft).filter((d) => rowsOf(d).length > 0 || isBad(d));
export function forgetDrafts(me: Me) {
  for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix(me))) sessionStorage.removeItem(key);
  changed();
}

/** The sheet on screen looks after its own marks. This says which one that is. */
export function openSheet(path: string): () => void {
  opened = path;
  changed();
  return () => { opened = undefined; changed(); };
}
export const isOpen = (path: string) => path === opened;
const subscribe = (tell: () => void) => { listeners.add(tell); return () => { listeners.delete(tell); }; };
export function useDrafts(me: Me): Draft[] {
  useSyncExternalStore(subscribe, () => version);
  return draftsOf(me);
}

export const saveMarks = (d: Draft) => api<MarkSheet>("PUT", d.path, { rows: rowsOf(d), ...(d.reason ? { reason: d.reason } : {}) });
/** Saves a sheet that isn't on screen. After a clear refusal it is not tried again by itself: a person has to look. */
export async function sendDraft(me: Me, draft: Draft): Promise<void> {
  try {
    await saveMarks(draft);
    if (!isOpen(draft.path)) keepDraft(me, { ...draft, send: false, typed: Object.fromEntries(Object.entries(draft.typed).filter(([, v]) => readMark(v, draft.total) === "bad")) });
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 0) && !isOpen(draft.path)) keepDraft(me, { ...draft, send: false });
    throw e;
  }
}
