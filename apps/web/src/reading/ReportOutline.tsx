import { count } from "../i18n/text.ts";
import { readingText } from "../i18n/messages/reading.ts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { sections, type Section } from "./report.ts";

export function ReportOutline({ body, expand }: { body: string; expand: () => void }) {
  const list = useMemo(() => sections(body), [body]);
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [jump, setJump] = useState<Section>();
  const [error, setError] = useState(false);
  const previous = useRef<{ view: HTMLElement; top: number } | undefined>(undefined);
  const [canReturn, setReturn] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const item = root.current?.closest("[data-item]");
    if (!item) return;
    const seek = (e: Event) => {
      const s = list[(e as CustomEvent<number>).detail];
      if (!s) return;
      const view = root.current?.closest<HTMLElement>(".view");
      if (view) previous.current = { view, top: view.scrollTop };
      expand();
      setJump(s);
    };
    item.addEventListener("reader:seek", seek);
    return () => item.removeEventListener("reader:seek", seek);
  }, [expand, list]);
  useLayoutEffect(() => {
    if (!jump) return;
    const frame = requestAnimationFrame(() => {
      const md = root.current?.nextElementSibling;
      const node = md?.querySelectorAll<HTMLElement>(":scope > :is(h1,h2,h3,h4,h5,h6)")[jump.index];
      setJump(undefined);
      if (!node || node.tagName !== "H" + jump.depth) {
        setError(true);
        return;
      }
      node.tabIndex = -1;
      node.focus({ preventScroll: true });
      const view = node.closest<HTMLElement>(".view");
      if (view) {
        const { top, height } = node.getBoundingClientRect();
        // Keep the side drawer in place during its closing transition.
        view.scrollTop += top - view.getBoundingClientRect().top + (height - view.clientHeight) / 2;
      } else node.scrollIntoView({ block: "center" });
      setReturn(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [jump]);
  if (!list.length) return null;
  const toggle = () => {
    const view = root.current?.closest<HTMLElement>(".view");
    if (view && !open) previous.current = { view, top: view.scrollTop };
    setError(false);
    setOpen(!open);
  };
  return (
    <div ref={root} className={`report-index${canReturn ? " back" : ""}`}>
      <button ref={trigger} className="press" aria-expanded={open} onClick={toggle}>
        {readingText("contents")} · {count("sections", list.length)}
      </button>
      {canReturn && (
        <button
          className="press"
          onClick={() => {
            const prior = previous.current;
            setOpen(false);
            setReturn(false);
            trigger.current?.focus({ preventScroll: true });
            if (prior) prior.view.scrollTop = prior.top;
          }}
        >
          {readingText("continueReading")}
        </button>
      )}
      {open && (
        <nav
          aria-label={readingText("outlines")}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setOpen(false);
              trigger.current?.focus();
            }
          }}
        >
          {list.map((s) => (
            <button
              type="button"
              className="press"
              key={s.index}
              style={{ paddingInlineStart: Math.min(s.depth, 4) * 10 }}
              onClick={() => {
                setOpen(false);
                expand();
                setJump(s);
              }}
            >
              {s.index + 1}. {s.label}
              {s.ordinal > 1 ? ` (${s.ordinal})` : ""}
            </button>
          ))}
        </nav>
      )}
      {error && <small role="alert">{readingText("changed")}</small>}
    </div>
  );
}
