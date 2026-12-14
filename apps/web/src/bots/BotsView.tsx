// The bots' pages, over the main part of the app: their list, a bot's conversation, its profile
// and its routines. A page slides over the one before as on an iPhone, and goes back by its
// button or by a swipe from the screen's left edge; a long press on a bot opens its menu.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { connection, newId } from "../connection.ts";
import { BotChat } from "./BotChat.tsx";
import { BotMenu } from "./BotMenu.tsx";
import { BotHidden, BotProfile, BotRoutine, BotRoutines, BotsHome } from "./BotPages.tsx";
import { BotSheets } from "./BotSheets.tsx";
import { type BotSheet, type BotsEnv } from "./env.ts";
import { calm } from "./motion.ts";
import { type BotView, direction, parentOf, viewKey } from "./view.ts";
import "./bots.css";

/** How long a page takes to slide in, then a little more before the one it covers goes. */
const NAV_MS = 460;
/** A swipe starts this close to the left edge. */
const EDGE_PX = 28;
/** A press this long on a bot opens its menu. */
const HOLD_MS = 460;

interface Page {
  key: string;
  view: BotView;
  /** Shown; leaving under the new one (`gh`); or under the one being swiped away. */
  role: "cur" | "gh" | "under";
}

interface Swipe {
  x0: number;
  y0: number;
  lx: number;
  lt: number;
  vx: number;
  id: number;
  w: number;
  p: number;
  on: boolean;
  parent?: BotView;
  top?: HTMLElement | null;
  under?: HTMLElement | null;
}

export interface BotsViewProps extends Omit<BotsEnv, "go" | "back" | "openCtx" | "openSheet"> {
  view: BotView;
  inSettings?: boolean;
  /** Goes to a page; `back` when it is the one before. */
  onGo: (view: BotView, back: boolean) => void;
}

const desk = () => document.documentElement.dataset.dev === "desk";

export function BotsView(props: BotsViewProps) {
  const { view } = props;
  const key = viewKey(view);
  const [pages, setPages] = useState<Page[]>(() => [{ key, view, role: "cur" }]);
  const [dir, setDir] = useState<"fwd" | "bck">();
  const [ctx, setCtx] = useState<{ botId: string; chat: boolean } | null>(null);
  const [sheet, setSheet] = useState<BotSheet | null>(null);
  /** The bots' list's search, kept while a bot is open. */
  const [query, setQuery] = useState("");
  const zone = useRef<HTMLDivElement>(null);

  // A new address: the new page comes over the one shown, which leaves under it.
  let shown = pages;
  const cur = pages.find((p) => p.role === "cur") ?? pages[0]!;
  if (cur.key !== key) {
    const under = pages.find((p) => p.role === "under" && p.key === key);
    const next: Page[] =
      under || calm()
        ? [{ key, view, role: "cur" }]
        : [
            { key, view, role: "cur" },
            { ...cur, role: "gh" },
          ];
    shown = next;
    setPages(next);
    setDir(under || calm() ? undefined : direction(cur.view, view));
  } else if (cur.view !== view && JSON.stringify(cur.view) !== JSON.stringify(view)) {
    shown = pages.map((p) => (p === cur ? { ...p, view } : p));
    setPages(shown);
  }
  // The page that left is taken away once it is out of sight.
  const leaving = shown.some((p) => p.role === "gh");
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => {
      setPages((now) => now.filter((p) => p.role !== "gh"));
      setDir(undefined);
    }, NAV_MS + 60);
    return () => clearTimeout(timer);
  }, [leaving, key]);
  // What had the focus on the page that leaves lets it go: a keyboard stays up otherwise.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".bzpg.gh")) active.blur();
  }, [key]);
  // A new page closes the menu of the one before.
  useEffect(() => setCtx(null), [key]);

  // The bots' page opened: Hermes himself is made the first time.
  useEffect(() => {
    void connection
      .whenOpen()
      .then(() => connection.ask({ type: "bots.open", requestId: newId() }))
      .catch(() => undefined);
  }, []);

  const latest = useRef({ view, bots: props.bots, sheet, ctx, onGo: props.onGo });
  useLayoutEffect(() => {
    latest.current = { view, bots: props.bots, sheet, ctx, onGo: props.onGo };
  });

  const go = (next: BotView) => props.onGo(next, false);
  const back = () => props.onGo(parentOf(view, props.bots), true);

  // Back by a swipe from the left edge: the page follows the finger, then finishes its way.
  const swipe = useRef<Swipe | null>(null);
  const swipedAt = useRef(0);
  /** A long press opened a menu: the click that ends it does nothing else. */
  const held = useRef(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const z = zone.current;
    if (!z) return;
    const place = (d: Swipe, p: number) => {
      if (!d.top || !d.under) return;
      d.top.style.transform = `translate3d(${(p * d.w).toFixed(1)}px,0,0)`;
      d.under.style.transform = `translate3d(${(-0.28 * d.w * (1 - p)).toFixed(1)}px,0,0)`;
      d.under.style.setProperty("--dim", (1 - p).toFixed(3));
    };
    const swallow = (event: MouseEvent) => {
      if (Date.now() - swipedAt.current < 400 || held.current) {
        held.current = false;
        event.stopPropagation();
        event.preventDefault();
      }
    };
    const openHeld = (row: HTMLElement) => {
      const id = row.dataset.bot;
      if (!id) return;
      held.current = true;
      setCtx({ botId: id, chat: false });
      navigator.vibrate?.(8);
    };
    const down = (event: PointerEvent) => {
      swipe.current = null;
      clearTimeout(holdTimer.current);
      held.current = false;
      const now = latest.current;
      const row = (event.target as Element).closest<HTMLElement>("[data-bot]");
      if (row && !now.ctx && event.button === 0) {
        holdTimer.current = setTimeout(() => openHeld(row), HOLD_MS);
      }
      if (desk() || now.ctx || now.sheet || event.button > 0 || now.view.v === "home") return;
      const box = z.getBoundingClientRect();
      if (event.clientX - box.left > EDGE_PX) return;
      if (z.querySelector(".bzpg.gh")) return;
      swipe.current = {
        x0: event.clientX,
        y0: event.clientY,
        lx: event.clientX,
        lt: event.timeStamp,
        vx: 0,
        id: event.pointerId,
        w: box.width,
        p: 0,
        on: false,
      };
    };
    const move = (event: PointerEvent) => {
      if (Math.abs(event.movementX) + Math.abs(event.movementY) > 6) {
        clearTimeout(holdTimer.current);
      }
      const d = swipe.current;
      if (!d || event.pointerId !== d.id) return;
      const dx = event.clientX - d.x0;
      const dy = event.clientY - d.y0;
      if (!d.on) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > dx) {
          swipe.current = null;
          return;
        }
        if (dx < 8) return;
        d.on = true;
        clearTimeout(holdTimer.current);
        try {
          z.setPointerCapture(event.pointerId);
        } catch {
          // the pointer is gone already
        }
        const now = latest.current;
        const parent = parentOf(now.view, now.bots);
        const parentKey = viewKey(parent);
        d.parent = parent;
        flushSync(() => {
          setDir(undefined);
          setPages((ps) => [
            ...ps.filter((p) => p.role === "cur"),
            { key: parentKey, view: parent, role: "under" },
          ]);
        });
        z.classList.add("drag");
        d.top = z.querySelector<HTMLElement>(".bzpg:not(.under):not(.gh)");
        d.under = z.querySelector<HTMLElement>(".bzpg.under");
        if (!d.top || !d.under) {
          z.classList.remove("drag");
          swipe.current = null;
          setPages((ps) => ps.filter((p) => p.role !== "under"));
          return;
        }
      }
      const dt = event.timeStamp - d.lt;
      if (dt > 0) {
        d.vx = 0.7 * d.vx + 0.3 * ((event.clientX - d.lx) / dt);
        d.lx = event.clientX;
        d.lt = event.timeStamp;
      }
      d.p = Math.max(0, Math.min(1, dx / d.w));
      place(d, d.p);
      event.preventDefault();
    };
    const end = (event: PointerEvent) => {
      clearTimeout(holdTimer.current);
      const d = swipe.current;
      if (!d || event.pointerId !== d.id) return;
      swipe.current = null;
      if (!d.on) return;
      swipedAt.current = Date.now();
      const done = event.type !== "pointercancel" && (d.p > 0.42 || (d.vx > 0.3 && d.p > 0.04));
      z.classList.add("settle");
      void z.offsetWidth;
      place(d, done ? 1 : 0);
      setTimeout(
        () => {
          z.classList.remove("drag", "settle");
          if (done && d.parent) {
            // The page under is in place: it becomes the page shown, the swiped one goes.
            d.under?.style.removeProperty("transform");
            d.under?.style.removeProperty("--dim");
            latest.current.onGo(d.parent, true);
            return;
          }
          for (const el of [d.top, d.under]) {
            el?.style.removeProperty("transform");
            el?.style.removeProperty("--dim");
          }
          setPages((ps) => ps.filter((p) => p.role !== "under"));
        },
        Math.round(320 * (done ? 1 - d.p : d.p)) + 40,
      );
    };
    const menu = (event: MouseEvent) => {
      const row = (event.target as Element).closest<HTMLElement>("[data-bot]");
      if (!row) return;
      event.preventDefault();
      clearTimeout(holdTimer.current);
      held.current = false;
      const id = row.dataset.bot;
      if (id) setCtx({ botId: id, chat: false });
    };
    const leave = () => clearTimeout(holdTimer.current);
    z.addEventListener("click", swallow, true);
    z.addEventListener("pointerdown", down);
    z.addEventListener("pointermove", move);
    z.addEventListener("pointerup", end);
    z.addEventListener("pointercancel", end);
    z.addEventListener("pointerleave", leave);
    z.addEventListener("contextmenu", menu);
    return () => {
      clearTimeout(holdTimer.current);
      z.removeEventListener("click", swallow, true);
      z.removeEventListener("pointerdown", down);
      z.removeEventListener("pointermove", move);
      z.removeEventListener("pointerup", end);
      z.removeEventListener("pointercancel", end);
      z.removeEventListener("pointerleave", leave);
      z.removeEventListener("contextmenu", menu);
    };
  }, []);

  // Escape closes the menu open over the page.
  useEffect(() => {
    if (!ctx) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setCtx(null);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [ctx]);

  const env: BotsEnv = {
    bots: props.bots,
    threads: props.threads,
    agents: props.agents,
    hermes: props.hermes,
    routinesRev: props.routinesRev,
    ready: props.ready,
    online: props.online,
    wide: props.wide,
    go,
    back,
    openCtx: (botId, chat) => setCtx({ botId, chat }),
    openSheet: setSheet,
    confirm: props.confirm,
    menu: props.menu,
    decision: props.decision,
    openSettings: props.openSettings,
  };

  return (
    <div className="botz" ref={zone} data-v={view.v} {...(dir ? { "data-dir": dir } : {})}>
      {shown.map((p) => (
        <div
          key={p.key}
          className={`bzpg${p.role === "gh" ? " gh" : p.role === "under" ? " under" : ""}`}
          data-v={p.view.v}
          inert={p.role !== "cur"}
        >
          <PageBody
            view={p.view}
            current={!props.inSettings && p.role === "cur"}
            env={env}
            query={query}
            onQuery={setQuery}
          />
        </div>
      ))}
      {ctx && (
        <BotMenu
          env={env}
          view={view}
          botId={ctx.botId}
          chat={ctx.chat}
          onClose={() => setCtx(null)}
        />
      )}
      <BotSheets env={env} sheet={sheet} onClose={() => setSheet(null)} />
    </div>
  );
}

function PageBody(props: {
  view: BotView;
  current: boolean;
  env: BotsEnv;
  query: string;
  onQuery: (q: string) => void;
}) {
  const { view, env } = props;
  switch (view.v) {
    case "home":
      return <BotsHome env={env} query={props.query} onQuery={props.onQuery} />;
    case "hidden":
      return <BotHidden env={env} current={props.current} />;
    case "chat":
      return <BotChat env={env} view={view} current={props.current} />;
    case "profile":
      return <BotProfile env={env} view={view} current={props.current} />;
    case "routines":
      return <BotRoutines env={env} view={view} current={props.current} />;
    case "routine":
      return <BotRoutine env={env} view={view} current={props.current} />;
  }
}
