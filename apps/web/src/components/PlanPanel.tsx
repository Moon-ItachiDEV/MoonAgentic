import { appText } from "../i18n/messages/app.ts";
import { useFocusScope } from "../access/focus.ts";
// The whole plan of a thread on the phone, opened from its pill: loaded the first time it
// opens, over the top of the page.
import type { PlanEntry, Thread } from "@moonagentic/protocol";
import { useEffect, useRef } from "react";
import { I } from "../v2/I.tsx";
import { useScrFlag } from "../v2/scr.ts";
import { useExit } from "../v2/use-exit.ts";
import { PlanHead, PlanSteps } from "./ThreadPlan.tsx";

/**
 * The thread's whole plan, over the top of the page: its steps joined by a line, the one at
 * work turning while its agent works. Closed with the cross, a touch beside it, or Escape.
 */
export function PlanPanel({
  thread,
  entries,
  open,
  onClose,
}: {
  thread: Thread;
  entries: PlanEntry[];
  open: boolean;
  onClose: () => void;
}) {
  const { mounted, leaving } = useExit(open, 200);
  useScrFlag("pl", open);
  const root = useRef<HTMLDivElement>(null);
  useFocusScope(root, open && mounted);
  const close = useRef<HTMLButtonElement>(null);
  const shut = useRef(onClose);
  shut.current = onClose;
  useEffect(() => {
    if (!open) return;
    close.current?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      shut.current();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open]);
  if (!mounted) return null;
  return (
    <>
      <div className={`plscrim${leaving ? " out" : ""}`} onClick={onClose} />
      <div
        ref={root}
        tabIndex={-1}
        inert={!open}
        aria-modal
        className={`plpan${leaving ? " out" : ""}`}
        role="dialog"
        aria-label={appText("plan", thread.title)}
      >
        <div className="plhd">
          <PlanHead thread={thread} entries={entries} />
          <button
            ref={close}
            type="button"
            className="plx press"
            aria-label={appText("closePlan")}
            onClick={onClose}
          >
            <I n="x" s={20} />
          </button>
        </div>
        <PlanSteps thread={thread} entries={entries} />
      </div>
    </>
  );
}
