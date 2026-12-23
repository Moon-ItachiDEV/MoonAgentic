import { useFocusScope } from "../access/focus.ts";
import { reducedMotion } from "../access/reading.ts";
// The Planner's menus: anchored to the button that opens them, same skin as the thread's « … ».
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { scrRoot } from "../v2/scr.ts";

export interface PopSpec {
  anchor: HTMLElement;
  width: number;
  content: ReactNode;
  /** Above a sheet (the pickers of « Nouvelle tâche »). */
  top?: boolean;
  /** Aligned on the anchor's left edge rather than its right. */
  left?: boolean;
  label?: string;
}

const EXIT_MS = 130;
const calm = (): boolean => reducedMotion();

/** One menu at a time. It fades out when it closes, and never opens empty. */
export function PnPop({ pop, onClose }: { pop: PopSpec | null; onClose: () => void }) {
  // The menu that closes stays drawn while it fades.
  const [leaving, setLeaving] = useState<PopSpec | null>(null);
  const last = useRef<PopSpec | null>(null);
  useEffect(() => {
    const was = last.current;
    last.current = pop;
    if (pop || !was || calm()) return setLeaving(null);
    setLeaving(was);
    const timer = setTimeout(() => setLeaving(null), EXIT_MS);
    return () => clearTimeout(timer);
  }, [pop]);

  useEffect(() => {
    if (!pop) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [pop, onClose]);

  // Each menu opened is placed anew; the one that leaves keeps its place while it fades.
  const seq = useRef({ n: 0, of: null as PopSpec | null });
  if (pop && pop !== seq.current.of) seq.current = { n: seq.current.n + 1, of: pop };
  const shown = pop ?? leaving;
  if (!shown) return null;
  return <Menu key={seq.current.n} spec={shown} leaving={!pop} onClose={onClose} />;
}

function Menu({
  spec,
  leaving,
  onClose,
}: {
  spec: PopSpec;
  leaving: boolean;
  onClose: () => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  useFocusScope(el, !leaving, {
    modal: false,
    opener: spec.anchor,
    initial: '[role="menuitem"]:not(:disabled)',
  });
  const host = spec.top ? scrRoot() : (document.getElementById("main") ?? scrRoot());
  const place = useRef<React.CSSProperties | null>(null);
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    const menu = el.current;
    if (!menu || leaving) return;
    const box = host.getBoundingClientRect();
    const r = spec.anchor.getBoundingClientRect();
    const h = menu.offsetHeight;
    const left = Math.max(
      12,
      Math.min(
        spec.left ? r.left - box.left : r.right - box.left - spec.width,
        box.width - spec.width - 12,
      ),
    );
    let top = r.bottom - box.top + 6;
    let up = false;
    if (top + h > box.height - 20) {
      top = r.top - box.top - h - 6;
      up = true;
    }
    place.current = {
      left,
      top: Math.max(12, top),
      transformOrigin: `${Math.round(r.left + r.width / 2 - box.left - left)}px ${up ? "100%" : "0"}`,
    };
    redraw((n) => n + 1);
    // Placed once, when it opens: its anchor does not move under it.
  }, [spec.anchor, spec.width, spec.left, host, leaving]);
  useLayoutEffect(() => {
    const menu = el.current;
    if (!menu || !leaving) return;
    menu.animate(
      [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "scale(.97)" },
      ],
      { duration: EXIT_MS, easing: "ease-out", fill: "forwards" },
    );
  }, [leaving]);
  return createPortal(
    <>
      {!leaving && (
        <div className={`pnscr${spec.top ? " top" : ""}`} onClick={onClose} aria-hidden />
      )}
      <div
        ref={el}
        className={`pnpop${spec.top ? " top" : ""}`}
        role="menu"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            !(event.target instanceof HTMLElement && event.target.matches('[role="menuitem"]'))
          )
            return;
          const items = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              '[role="menuitem"]:not(:disabled)',
            ),
          ];
          const i = items.indexOf(event.target);
          if (i < 0) return;
          let next;
          switch (event.key) {
            case "Home":
              next = 0;
              break;
            case "End":
              next = items.length - 1;
              break;
            case "ArrowUp":
              next = (i + items.length - 1) % items.length;
              break;
            case "ArrowDown":
              next = (i + 1) % items.length;
              break;
            default:
              return;
          }
          event.preventDefault();
          items[next]?.focus();
        }}
        aria-label={spec.label}
        inert={leaving}
        style={{
          width: spec.width,
          ...(place.current ?? { visibility: "hidden" }),
          ...(leaving ? { pointerEvents: "none" } : {}),
        }}
      >
        {spec.content}
      </div>
    </>,
    host,
  );
}

/** One line of a menu. */
export function Mi(props: {
  icon?: ReactNode;
  label: ReactNode;
  right?: ReactNode;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button className={`pi2${props.danger ? " dng" : ""}`} role="menuitem" onClick={props.onClick}>
      {props.icon}
      <span className="nm">{props.label}</span>
      {props.right}
    </button>
  );
}
