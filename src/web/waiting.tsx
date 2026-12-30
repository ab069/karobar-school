import type { Me } from "karobar-core/shared";
import { Dialog, Form, type SignOut, useLang, useToast } from "karobar-core/ui";
import { useEffect, useState, type ReactNode } from "react";
import { draftsOf, forgetDrafts, isBad, isOpen, rowsOf, sendDraft, useDrafts } from "./drafts.ts";
import { MarksPage } from "./exams.tsx";

let ask: SignOut | undefined;
/** For the core's Sign out button. */
export const signOutSafely: SignOut = (go) => (ask ? ask(go) : go());

/**
 * Goes round every page. It says which mark sheets the server doesn't have yet, sends those that were saved without a
 * connection, and makes the person decide before they sign out, so no child's marks stay behind on a shared computer.
 */
export function Waiting({ me, children }: { me: Me; children: ReactNode }) {
  const { t } = useLang();
  const toast = useToast();
  const drafts = useDrafts(me);
  const [open, setOpen] = useState<string>();
  /** Signs out, once the person has decided what happens to their marks. */
  const [leaving, setLeaving] = useState<() => Promise<void>>();
  const others = drafts.filter((d) => !isOpen(d.path));
  const sending = others.some((d) => d.send);

  useEffect(() => {
    if (!sending) return;
    let busy = false;
    const go = async () => {
      if (busy) return;
      busy = true;
      // One by one, and the rest wait for the next round when one doesn't get through.
      try {
        for (const d of draftsOf(me)) if (d.send && !isOpen(d.path)) { await sendDraft(me, d); toast(t("Marks saved")); }
      } catch { /* The list on screen still shows it. */ }
      busy = false;
    };
    void go();
    const timer = setInterval(go, 5_000);
    window.addEventListener("online", go);
    return () => { clearInterval(timer); window.removeEventListener("online", go); };
  }, [sending, me, toast, t]);

  useEffect(() => {
    ask = async (go) => {
      if (draftsOf(me).length > 0) { setLeaving(() => go); return; }
      await go();
      forgetDrafts(me);
    };
    return () => { ask = undefined; };
  }, [me]);
  const leave = async () => {
    await leaving!();
    forgetDrafts(me);
  };

  const [, , exam, section, subject] = open?.split("/") ?? [];
  return <>
    {others.length > 0 && <div className="notice waiting" role="status"><p><strong>{t("Marks that are not saved yet")}</strong> {sending && t("They are sent when the connection is back.")}</p>
      <ul>{others.map((d) => <li key={d.path}><button type="button" className="link" onClick={() => setOpen(d.path)}><bdi>{d.subject}</bdi>, <bdi>{d.section}</bdi></button> <small>{t("Not saved yet: {n}", { n: rowsOf(d).length })}</small></li>)}</ul></div>}
    {open ? <MarksPage key={open} me={me} examId={exam!} sectionId={section!} subjectId={subject!} onBack={() => setOpen(undefined)} /> : children}
    {leaving && <Dialog title={t("Marks that are not saved yet")} onClose={() => setLeaving(undefined)}>
      <ul>{drafts.map((d) => <li key={d.path}><bdi>{d.subject}</bdi>, <bdi>{d.section}</bdi></li>)}</ul>
      <p>{t("Nothing is kept on this device after you sign out. Save these marks, or throw them away.")}</p>
      <Form submit={t("Save them and sign out")} onSubmit={async () => {
        for (const d of draftsOf(me)) {
          if (isBad(d)) throw new Error("Some of these marks can't be right. Open the sheet and check them first.");
          await sendDraft(me, d);
        }
        await leave();
      }}>{null}</Form>
      <Form submit={t("Throw them away and sign out")} className="quiet-form" onSubmit={leave}>{null}</Form>
    </Dialog>}
  </>;
}
