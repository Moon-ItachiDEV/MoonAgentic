import { clockLabel, date as calendarDate, region } from "../i18n/locale.ts";
import { tr, count as plural } from "../i18n/text.ts";
import { keyboardActive } from "../access/focus.ts";
import { reducedMotion } from "../access/reading.ts";
// The Planner: what is planned, what works, what waits for him. The home page on the left,
// the agenda of a day on the right (one at a time on a phone).
import {
  plannerRevision,
  canConfirmMerge,
  type Bot,
  type BotRoutine,
  type PlannerInput,
  type Project,
} from "@moonagentic/protocol";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BotMascot } from "../bots/BotMascot.tsx";
import { useRoutines } from "../bots/data.ts";
import { failed, notify } from "../bots/toast.ts";
import { connection, newId } from "../connection.ts";
import { isDiscussionsProject } from "../default-models.ts";
import { modelNameOf } from "../model-label.ts";
import type { State } from "../state.ts";
import { I } from "../v2/I.tsx";
import { Masc } from "../v2/Masc.tsx";
import { scrRoot } from "../v2/scr.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { Procedure } from "./ProcedureSheet.tsx";
import { TaskInspector } from "./TaskInspector.tsx";
import { Pi } from "./icons.tsx";
import {
  byHour,
  CATEGORY,
  cap,
  categoryOf,
  type Draft,
  dayItems,
  dayStart,
  draftAt,
  draftDay,
  draftSays,
  found,
  isDone,
  isLive,
  lasted,
  matches,
  minOf,
  needsHim,
  type PnItem,
  type PnKind,
  type PnState,
  PRIORITY_LABEL,
  plannerItems,
  REPEAT_LABEL,
  STATE_LABEL,
  stacks,
  summary,
  todayOrder,
  todoOrder,
  fullDay,
  shortDay,
  weekOf,
  weekStart,
} from "./model.ts";
import { type ModelOption, PlanForm, Priority } from "./PlanSheet.tsx";
import { Mi, PnPop, type PopSpec } from "./PnPop.tsx";
import "../bots/bots.css";
import "./planner.css";

const MOVE = "cubic-bezier(.32,.72,0,1)";
const ENTER = "cubic-bezier(.23,1,.32,1)";
const calm = (): boolean => reducedMotion();
/** How many weeks the agenda goes back and ahead. */
const WEEKS = 4;
const kinds = (): [PnKind, string][] => [
  ["all", tr("everything")],
  ["task", tr("tasks")],
  ["pr", tr("pullRequests")],
  ["routine", tr("botRoutines")],
];
const CHECKS_LABEL = {
  get verify() {
    return tr("prToVerify");
  },
  get merged() {
    return tr("mergedLower");
  },
  get ok() {
    return tr("checksOk");
  },
  get run() {
    return tr("checksPending");
  },
  get fail() {
    return tr("checksFail");
  },
} as const;

/** The day he was looking at, found again when he comes back from a thread or a bot. */
let kept: { today: number; day: number; week: number } | null = null;

function useNow(everyMs = 20_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** Reads one bot's routines for the Planner; draws nothing. */
function RoutineFeed(props: {
  botId: string;
  rev: number;
  onRoutines: (botId: string, routines: BotRoutine[] | undefined) => void;
}) {
  const now = useRoutines(props.botId, props.rev);
  const { botId, onRoutines } = props;
  const routines = now?.routines;
  useEffect(() => onRoutines(botId, routines), [botId, routines, onRoutines]);
  return null;
}

/**
 * Nothing jumps: what stays on screen slides to its new place, what arrives fades in. Places
 * are kept in the page's own coordinates, so a scroll between two paints moves nothing.
 */
function useFlip(view: React.RefObject<HTMLDivElement | null>, scope: string, sig: string): void {
  const prev = useRef<{ scope: string; places: Map<string, { x: number; y: number }> } | null>(
    null,
  );
  useLayoutEffect(() => {
    const root = view.current;
    if (!root) return;
    const box = root.getBoundingClientRect();
    const nodes = [...root.querySelectorAll<HTMLElement>("[data-fk]")].filter(
      (n) => n.offsetParent !== null,
    );
    const places = new Map<string, { x: number; y: number }>();
    const first = new Map<string, HTMLElement>();
    for (const n of nodes) {
      const k = n.dataset.fk ?? "";
      if (places.has(k)) continue;
      const r = n.getBoundingClientRect();
      places.set(k, { x: r.left - box.left, y: r.top - box.top + root.scrollTop });
      first.set(k, n);
    }
    const was = prev.current;
    prev.current = { scope, places };
    if (!was || was.scope !== scope || calm()) return;
    for (const [k, n] of first) {
      const a = was.places.get(k);
      const b = places.get(k);
      if (!b) continue;
      if (a) {
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        if ((Math.abs(dx) > 1 || Math.abs(dy) > 1) && Math.abs(dy) < innerHeight) {
          n.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }], {
            duration: 440,
            easing: MOVE,
          });
        }
      } else if (getComputedStyle(n).animationName === "none") {
        n.animate(
          [
            { opacity: 0, transform: "scale(.97)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 280, easing: ENTER },
        );
      }
    }
    // `sig` names what is on the page: the places are read again when it changes.
  }, [view, scope, sig]);
}

const onKey = (event: React.KeyboardEvent<HTMLElement>): void => {
  if (event.target !== event.currentTarget) return;
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  event.currentTarget.click();
};

/** Roving focus for the seven visible days. The week menu changes the week. */
function nextWeekday(index: number, key: string): number | undefined {
  switch (key) {
    case "ArrowLeft":
    case "ArrowUp":
      return (index + 6) % 7;
    case "ArrowRight":
    case "ArrowDown":
      return (index + 1) % 7;
    case "Home":
      return 0;
    case "End":
      return 6;
    default:
      return undefined;
  }
}

function Dot({ st }: { st: PnState }) {
  return (
    <span className={`pndt ${st}`}>
      {st === "done" || st === "merged" ? (
        <Pi n="check" s={13} w={2.6} />
      ) : st === "fail" || st === "miss" ? (
        <Pi n="no" s={11} w={2.6} />
      ) : st === "pause" ? (
        <Pi n="pause" s={11} w={2.4} />
      ) : null}
    </span>
  );
}

const Check = ({ on }: { on: boolean }) => (
  <span className="pnck">{on && <Pi n="check" s={18} w={2} />}</span>
);

export function PlannerView(props: {
  view: "home" | "agenda";
  state: Pick<
    State,
    | "planner"
    | "coordinator"
    | "threads"
    | "projects"
    | "bots"
    | "botRoutinesRev"
    | "requests"
    | "agents"
    | "favoriteOrder"
  >;
  roomy: boolean;
  wide: boolean;
  /** Opens the menu (the phone's drawer). */
  menu: () => void;
  onView: (view: "home" | "agenda", back?: boolean) => void;
  onOpenThread: (threadId: string) => void;
  onOpenProject: (projectId: string) => void;
  onOpenBot: (botId: string, routineId?: string) => void;
  onOpenPrs: () => void;
}) {
  const { state, view, wide } = props;
  const now = useNow();
  const today = dayStart(now);
  const [routines, setRoutines] = useState<Record<string, BotRoutine[] | undefined>>({});
  const onRoutines = useCallback(
    (botId: string, list: BotRoutine[] | undefined) =>
      setRoutines((all) => (all[botId] === list ? all : { ...all, [botId]: list })),
    [],
  );
  const items = useMemo(
    () =>
      plannerItems({
        tasks: state.planner,
        threads: state.threads,
        bots: state.bots,
        routines,
        now,
      }),
    [state.planner, state.threads, state.bots, routines, now],
  );

  const [ui, setUi] = useState(() => ({
    day: kept?.today === today ? kept.day : 0,
    week: kept?.today === today ? kept.week : 0,
    query: "",
    kind: "all" as PnKind,
    projectId: undefined as string | undefined,
    hideDone: false,
    noBots: false,
    open: {} as Record<string, boolean>,
    /** The pile last folded or unfolded: its rows play their entrance. */
    moved: null as string | null,
    /** Where the agenda's day comes from when it changes. */
    from: "" as "" | "in-r" | "in-l",
  }));
  kept = { today, day: ui.day, week: ui.week };
  const [pop, setPop] = useState<PopSpec | null>(null);
  // Focus the newly selected date after its accessible state has been committed.
  const dayRow = useRef<HTMLDivElement>(null);
  const focusDay = useRef(false);
  useLayoutEffect(() => {
    if (!focusDay.current) return;
    focusDay.current = false;
    dayRow.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [ui.day, pop]);
  const closePop = useCallback(() => setPop(null), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [procedure, showProcedure] = useState(false);
  const [inspected, inspect] = useState<string>();
  const [merging, setMerging] = useState<ReadonlySet<string>>(() => new Set());
  const mergingRef = useRef<Set<string>>(new Set());
  const [born, setBorn] = useState<string | null>(null);
  const viewEl = useRef<HTMLDivElement>(null);
  const stopStripDrag = useRef<(() => void) | null>(null);
  // With a mouse the row of projects is pulled like with a finger, and a pull is not a click.
  const onStripDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || event.button) return;
    stopStripDrag.current?.();
    const el = event.currentTarget;
    const start = { x: event.clientX, left: el.scrollLeft, moved: false };
    const move = (e: PointerEvent) => {
      const dx = e.clientX - start.x;
      if (!start.moved && Math.abs(dx) < 5) return;
      start.moved = true;
      el.classList.add("drag");
      el.scrollLeft = start.left - dx;
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      stopStripDrag.current = null;
    };
    const up = () => {
      cleanup();
      if (!start.moved) return;
      const w = (el.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0;
      el.dataset.mv = "1";
      setTimeout(() => delete el.dataset.mv, 80);
      el.scrollTo({
        left: Math.round(el.scrollLeft / (w + 12)) * (w + 12),
        behavior: "smooth",
      });
      setTimeout(() => el.classList.remove("drag"), 360);
    };
    stopStripDrag.current = () => {
      cleanup();
      el.classList.remove("drag");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }, []);

  const projects = useMemo(() => new Map(state.projects.map((p) => [p.id, p])), [state.projects]);
  const bots = useMemo(() => new Map(state.bots.map((b) => [b.id, b])), [state.bots]);
  const threads = useMemo(() => new Map(state.threads.map((t) => [t.id, t])), [state.threads]);
  const pickable = useMemo(
    () => state.projects.filter((p) => !p.archived && !p.locked && !isDiscussionsProject(p)),
    [state.projects],
  );
  const models = useMemo<ModelOption[]>(
    () =>
      state.favoriteOrder.map((f) => ({
        agentId: f.agentId,
        model: f.model,
        label:
          modelNameOf(state.agents.find((a) => a.id === f.agentId)?.models, f.model) ?? f.model,
      })),
    [state.favoriteOrder, state.agents],
  );

  const botOf = (x: PnItem): Bot | undefined => (x.botId ? bots.get(x.botId) : undefined);
  const projectOf = (x: PnItem): Project | undefined =>
    x.projectId ? projects.get(x.projectId) : undefined;
  const who = (x: PnItem): string => botOf(x)?.name ?? projectOf(x)?.name ?? "";
  const tint = (project: Project | undefined): string =>
    project?.color ? `var(--pc-${project.color})` : "var(--accent)";
  const col = (x: PnItem): string => {
    const bot = botOf(x);
    return bot
      ? `var(--bk-${bot.color},var(--muted))`
      : x.projectId
        ? tint(projectOf(x))
        : "var(--muted)";
  };
  const pdot = (project: Project): ReactNode => (
    <span className="pdot" style={{ background: tint(project) }} />
  );
  const modelOf = (x: PnItem): string | undefined => {
    const thread = x.threadId ? threads.get(x.threadId) : undefined;
    if (!thread) return undefined;
    return modelNameOf(state.agents.find((a) => a.id === thread.agentId)?.models, thread.model);
  };
  const filter = { query: ui.query, kind: ui.kind, projectId: ui.projectId };
  const pass = (x: PnItem): boolean => matches(x, filter, who(x));

  /* ----- Where a line leads, and what can be done with it ----- */

  /** Its bot's conversation, its thread once there is one, its coordinator while it has it. */
  const dest = (x: PnItem): "bot" | "thread" | "project" | null =>
    x.botId
      ? "bot"
      : x.threadId
        ? "thread"
        : x.task?.coordinatorId && x.projectId && projects.has(x.projectId) && !x.later
          ? "project"
          : null;
  const open = (x: PnItem, routine = false) => {
    setPop(null);
    const to = dest(x);
    if (to === "bot" && x.botId) props.onOpenBot(x.botId, routine ? x.routineId : undefined);
    else if (to === "thread" && x.threadId) props.onOpenThread(x.threadId);
    else if (to === "project" && x.projectId) props.onOpenProject(x.projectId);
  };
  const ask = (message: Parameters<typeof connection.ask>[0], said?: string) => {
    setPop(null);
    connection.ask(message).then(() => said && notify(said), failed);
  };
  const run = (x: PnItem) =>
    x.task && ask({ type: "planner.run", requestId: newId(), id: x.task.id }, tr("started"));
  const patch = (
    x: PnItem,
    change: Omit<
      Extract<Parameters<typeof connection.ask>[0], { type: "planner.update" }>,
      "type" | "requestId" | "id"
    >,
    said?: string,
  ) =>
    x.task &&
    ask(
      {
        type: "planner.update",
        requestId: newId(),
        id: x.task.id,
        expected: plannerRevision(x.task),
        ...change,
      },
      said,
    );
  const remove = (x: PnItem) =>
    x.task && ask({ type: "planner.delete", requestId: newId(), id: x.task.id }, tr("deleted"));
  const requestOf = (x: PnItem) =>
    x.threadId ? state.requests.find((r) => r.threadId === x.threadId) : undefined;
  const answer = (x: PnItem, allow: boolean) => {
    setPop(null);
    const request = requestOf(x);
    const option = request?.options.find((o) =>
      allow ? o.kind === "allow_once" : o.kind === "reject_once",
    );
    if (!request || !option) return open(x);
    const ok = connection.send({
      type: "permission.respond",
      threadId: request.threadId,
      itemId: request.itemId,
      optionId: option.optionId,
    });
    if (ok) notify(allow ? tr("allowed") : tr("denied"));
  };
  const merge = (x: PnItem) => {
    setPop(null);
    const threadId = x.threadId;
    if (!threadId || mergingRef.current.has(threadId)) return;
    mergingRef.current.add(threadId);
    setMerging(new Set(mergingRef.current));
    void (async () => {
      // Re-reading must not silently retarget an action opened before a push.
      const seen = await connection.ask({ type: "workspace.pr", requestId: newId(), threadId });
      if (!seen.pr) throw new Error(seen.error ?? tr("missingPr"));
      if (
        !x.pr ||
        seen.pr.number !== x.pr.number ||
        seen.pr.head !== x.pr.head ||
        !canConfirmMerge(seen.pr)
      )
        throw new Error(tr("prChanged"));
      const done = await connection.ask({
        type: "workspace.mergePr",
        requestId: newId(),
        threadId,
        number: seen.pr.number,
        head: seen.pr.head,
      });
      if (done.error) throw new Error(done.error);
      notify(tr("mergedPr", seen.pr.number));
    })()
      .catch(failed)
      .finally(() => {
        mergingRef.current.delete(threadId);
        setMerging(new Set(mergingRef.current));
      });
  };

  const startDraft = (more: Partial<Draft> = {}) => {
    setPop(null);
    const day = Math.max(0, ui.day);
    const next = new Date(now + 3_600_000).getHours();
    const late = day === 0 && next < new Date(now).getHours();
    const fallback =
      (ui.projectId && pickable.find((p) => p.id === ui.projectId)) ||
      pickable.find((p) =>
        state.threads.some((t) => t.projectId === p.id && t.kind === "coordinator" && !t.archived),
      ) ||
      pickable[0];
    setDraft({
      text: "",
      day: late ? 1 : day,
      undated: false,
      hour: day > 0 || late ? "09:00" : `${String(next).padStart(2, "0")}:00`,
      priority: "medium",
      projectId: fallback?.id ?? "",
      access: "full",
      ...more,
    });
  };
  const submit = (d: Draft) => {
    if (!projects.has(d.projectId)) return notify(tr("selectFirst"));
    // A task leaves through its project's coordinator: said now rather than at its hour.
    if (
      !state.threads.some(
        (t) => t.projectId === d.projectId && t.kind === "coordinator" && !t.archived,
      )
    ) {
      return notify(tr("noCoordinator", projects.get(d.projectId)?.name));
    }
    const afterTitle = d.after ? items.find((x) => x.task?.id === d.after)?.title : undefined;
    const input: PlannerInput = {
      text: d.text.trim(),
      projectId: d.projectId,
      access: d.access,
      ...(d.agentId && d.model ? { agentId: d.agentId, model: d.model } : {}),
      ...(d.undated
        ? { priority: d.priority }
        : d.after
          ? { after: d.after }
          : { at: draftAt(d, now), ...(d.repeat ? { repeat: d.repeat } : {}) }),
    };
    setBusy(true);
    connection
      .ask({ type: "planner.add", requestId: newId(), ...input })
      .then((reply) => {
        // Given a date, the task without one it came from leaves the list.
        if (d.from) connection.send({ type: "planner.delete", requestId: newId(), id: d.from });
        setDraft(null);
        if (reply.type === "created") setBorn(reply.id);
        if (d.undated) {
          if (view !== "home") props.onView("home", true);
          return notify(tr("addedTodo"));
        }
        const day = d.after ? 0 : draftDay(d, now);
        setUi((u) => ({ ...u, day, week: weekOf(day, now), from: "" }));
        if (!wide && view !== "agenda") props.onView("agenda");
        notify(tr("scheduled", draftSays(d, now, afterTitle)));
      }, failed)
      .finally(() => setBusy(false));
  };

  /** The menu of a line: only what can really be done in its state, and never empty. */
  const menuOf = (x: PnItem): ReactNode => {
    const to = dest(x);
    const sep = <div className="psep" />;
    const openIt =
      to === "bot" ? (
        <>
          <Mi icon={<Pi n="open" />} label={tr("openChat")} onClick={() => open(x)} />
          <Mi
            icon={<I n="clock" s={20} />}
            label={tr("viewRoutine")}
            onClick={() => open(x, true)}
          />
        </>
      ) : to ? (
        <Mi
          icon={<Pi n="open" />}
          label={
            to === "project"
              ? tr("openCoordinator")
              : x.st === "fail"
                ? tr("viewError")
                : tr("openThread")
          }
          onClick={() => open(x)}
        />
      ) : null;
    const pr = x.pr ? (
      <Mi
        icon={<I n="branch" s={20} />}
        label={tr("viewPr", x.pr.number)}
        onClick={() => {
          setPop(null);
          props.onOpenPrs();
        }}
      />
    ) : null;
    const del = x.task ? (
      <>
        {sep}
        <Mi
          icon={<Pi n="trash" />}
          label={x.task.repeat ? tr("deleteSeries") : tr("removeForever")}
          danger
          onClick={() => remove(x)}
        />
      </>
    ) : null;
    const again = x.task ? (
      <Mi icon={<Pi n="redo" />} label={tr("restart")} onClick={() => run(x)} />
    ) : null;
    const head = who(x) ? (
      <div className="pnmh">
        <i style={{ background: col(x) }} />
        <span>{who(x)}</span>
      </div>
    ) : null;
    let body: ReactNode;
    if (!x.task) body = openIt;
    else if (x.st === "todo") {
      body = (
        <>
          <Mi icon={<Pi n="play" />} label={tr("runNow")} onClick={() => run(x)} />
          <Mi
            icon={<Pi n="cal" />}
            label={tr("pickDate")}
            onClick={() =>
              x.task &&
              startDraft({
                text: x.task.text,
                projectId: x.task.projectId,
                agentId: x.task.agentId,
                model: x.task.model,
                access: x.task.access,
                priority: x.task.priority ?? "medium",
                from: x.task.id,
              })
            }
          />
          {sep}
          {(["high", "medium", "low"] as const).map((level) => (
            <Mi
              key={level}
              icon={
                <span className="pnck">
                  <i className={`pnprd ${level[0]}`} />
                </span>
              }
              label={tr("priorityLevel", PRIORITY_LABEL[level].toLowerCase())}
              right={<Check on={x.priority === level} />}
              onClick={() => patch(x, { priority: level })}
            />
          ))}
          {del}
        </>
      );
    } else if (x.st === "next") {
      const at = x.task.at;
      body = (
        <>
          <Mi icon={<Pi n="play" />} label={tr("runNow")} onClick={() => run(x)} />
          {x.waitsAfter ? (
            <Mi
              icon={<Pi n="no" />}
              label={tr("stopWaiting")}
              onClick={() => patch(x, { after: null }, tr("todoNoDate"))}
            />
          ) : (
            !x.task.repeat &&
            at !== undefined && (
              <Mi
                icon={<Pi n="cal" />}
                label={tr("tomorrowMove")}
                onClick={() => {
                  const d = new Date(at);
                  d.setDate(d.getDate() + 1);
                  patch(x, { at: d.getTime() }, tr("tomorrowMoved"));
                }}
              />
            )
          )}
          <Mi
            icon={<Pi n="pause" />}
            label={tr("pause")}
            onClick={() => patch(x, { paused: true }, tr("paused"))}
          />
          {del}
        </>
      );
    } else if (x.st === "pause") {
      body = (
        <>
          <Mi
            icon={<Pi n="play" />}
            label={tr("resume")}
            onClick={() => patch(x, { paused: false }, tr("resumed"))}
          />
          {del}
        </>
      );
    } else if (x.st === "work") {
      body = (
        <>
          {openIt}
          {pr}
          {!x.threadId && del}
        </>
      );
    } else if (x.st === "wait" && x.ask === "merge") {
      body = (
        <>
          {!(x.threadId && merging.has(x.threadId)) && (
            <Mi
              icon={<I n="merge" s={20} />}
              label={x.pr ? tr("mergePrNumber", x.pr.number) : tr("mergePr")}
              onClick={() => merge(x)}
            />
          )}
          {pr}
          {openIt}
        </>
      );
    } else if (x.st === "wait") {
      body = (
        <>
          {requestOf(x) && (
            <>
              <Mi
                icon={<Pi n="check" w={2} />}
                label={tr("allow")}
                onClick={() => answer(x, true)}
              />
              <Mi icon={<Pi n="no" />} label={tr("decline")} onClick={() => answer(x, false)} />
              {sep}
            </>
          )}
          {openIt}
          {pr}
        </>
      );
    } else if (x.st === "fail" || x.st === "miss") {
      body = (
        <>
          {again}
          {openIt}
          {del}
        </>
      );
    } else {
      body = (
        <>
          {openIt}
          {pr}
          {x.st !== "merged" && again}
          {del}
        </>
      );
    }
    return (
      <>
        {head}
        {x.task && (
          <Mi
            icon={<I n="branch" s={20} />}
            label={tr("timing")}
            onClick={() => {
              setPop(null);
              inspect(x.task!.id);
            }}
          />
        )}
        {body}
      </>
    );
  };
  const showMenu = (x: PnItem, anchor: HTMLElement) =>
    setPop({ anchor, width: 236, content: menuOf(x), label: x.title });
  /** A touch on a line opens where it leads; one that leads nowhere yet opens its menu. */
  const tap = (x: PnItem, event: React.MouseEvent<HTMLElement>) => {
    if (dest(x)) return open(x);
    showMenu(x, event.currentTarget.querySelector<HTMLElement>(".pnmore") ?? event.currentTarget);
  };
  const more = (x: PnItem) => (
    <button
      className="pnmore"
      aria-label={tr("actions")}
      aria-haspopup="menu"
      onClick={(event) => {
        event.stopPropagation();
        showMenu(x, event.currentTarget);
      }}
    >
      <I n="dots" s={18} />
    </button>
  );

  /* ----- Home: header, search, the day's card, projects, today's lines ----- */

  const todayAll = dayItems(items, 0);
  const cat = (x: PnItem) => {
    const [label, colour] = CATEGORY[categoryOf(x)];
    return (
      <span className="pntag cat tint" style={{ "--pc": `var(--pc-${colour})` } as CSSProperties}>
        {label}
      </span>
    );
  };
  const row = (x: PnItem, far = "") => {
    const s = isLive(x) ? x.st : "";
    const when = x.waitsAfter
      ? tr("sequence")
      : `${far ? cap(far) : s ? STATE_LABEL[x.st] : tr("today")}${x.time ? ` · ${clockLabel(x.time)}` : ""}`;
    const name = who(x);
    return (
      <div
        key={x.key}
        data-fk={`row|${x.key}`}
        data-pk={x.task?.id}
        className={`pnrow st-${x.st}${born && born === x.task?.id ? " new" : ""} press`}
        role="button"
        tabIndex={0}
        data-pj={name || undefined}
        style={{ "--pc": col(x) } as CSSProperties}
        aria-label={name ? `${x.title}, ${name}` : x.title}
        onClick={(event) => tap(x, event)}
        onKeyDown={onKey}
      >
        <Dot st={x.st} />
        <span className="pnrt">
          <span className="pnr1">
            <b>{x.title}</b>
            {more(x)}
          </span>
          <span className="pnrm">
            {cat(x)}
            <span className="sp" />
            {x.st === "todo" ? (
              <Priority level={x.priority ?? "medium"} />
            ) : (
              <span className={`pnrw ${far ? "" : s}`}>{when}</span>
            )}
          </span>
        </span>
      </div>
    );
  };
  const farOf = (x: PnItem): string => {
    if (x.day === null) return tr("todoLower");
    if (x.day === 0) return "";
    if (x.day === -1) return "hier";
    if (x.day === 1) return "demain";
    const d = new Date(dayStart(now, x.day));
    return `${shortDay(d)} ${d.getDate()}`;
  };
  const toggleStack = (key: string) => {
    setPop(null);
    setUi((u) => ({ ...u, open: { ...u.open, [key]: !u.open[key] }, moved: key }));
  };
  const stackOf = (g: { key: string; items: PnItem[] }) => {
    const n = g.items.length;
    const top = g.items[0];
    if (!top) return null;
    if (n < 2) return row(top);
    const name = who(top);
    const style = { "--pc": col(top) } as CSSProperties;
    const an = ui.moved === g.key ? " an" : "";
    if (ui.open[g.key]) {
      return (
        <div key={g.key} className={`pnstk exp${an}`} style={style}>
          <button
            className="pnsth press"
            data-fk={`sth|${g.key}`}
            aria-expanded
            aria-label={tr("collapseTasks", name, plural("tasks", n))}
            onClick={() => toggleStack(g.key)}
          >
            <i />
            <b>{name}</b>
            <em>{n}</em>
            <span className="sp" />
            <span>{tr("collapse")}</span>
            <I n="down" s={14} />
          </button>
          {g.items.map((x) => row(x))}
        </div>
      );
    }
    const rest = g.items.slice(1);
    const dots = (["wait", "fail", "work"] as const).filter((st) => rest.some((y) => y.st === st));
    const others = plural("remaining", n - 1);
    return (
      <div key={g.key} className={`pnstk${an}`} style={style}>
        {row(top)}
        <button
          className="pnstm press"
          data-fk={`stm|${g.key}`}
          aria-expanded={false}
          aria-label={tr("expandTasks", name, plural("remainingTasks", n - 1))}
          onClick={() => toggleStack(g.key)}
        >
          <i />
          <span>
            {name} · {others}
          </span>
          {dots.length > 0 && (
            <span className="pnsts">
              {dots.map((st) => (
                <i key={st} className={st} />
              ))}
            </span>
          )}
          <I n="down" s={14} />
        </button>
        {n > 2 && <i className="pnstl" data-fk={`stl|${g.key}`} aria-hidden />}
      </div>
    );
  };
  const searching = ui.query.trim().length > 0;
  const filtered = searching || ui.kind !== "all" || ui.projectId !== undefined;
  const list = () => {
    let lines: PnItem[];
    let head: ReactNode;
    if (searching) {
      lines = found(items.filter(pass));
      head = (
        <>
          <h2>{tr("results")}</h2>
          <span className="mono">{lines.length}</span>
        </>
      );
    } else {
      const all = todayAll.filter(pass).sort(todayOrder);
      const left = all.filter((x) => !isDone(x));
      lines = left.length ? left : all;
      head = (
        <>
          <h2>{tr("today")}</h2>
          <button className="pnsee" onClick={() => showDay(0)}>
            {tr("seeEverything")}
            <Pi n="arrow" s={15} w={1.9} />
          </button>
        </>
      );
    }
    const todo = searching ? [] : items.filter((x) => x.st === "todo" && pass(x)).sort(todoOrder);
    const rows =
      searching || ui.projectId !== undefined
        ? lines.slice(0, searching ? 24 : 8).map((x) => row(x, searching ? farOf(x) : ""))
        : stacks(lines).map(stackOf);
    return (
      <>
        {(lines.length > 0 || filtered) && (
          <>
            <div className="pnsh" data-fk="sh|today">
              {head}
            </div>
            <div className="pnrows">
              {lines.length ? (
                rows
              ) : (
                <p className="pnnone" data-fk="none|home">
                  {tr("noMatch")}
                </p>
              )}
            </div>
          </>
        )}
        {todo.length > 0 && (
          <>
            <div className="pnsh td" data-fk="sh|todo">
              <h2>{tr("todo")}</h2>
              <span className="mono">{todo.length}</span>
            </div>
            <div className="pnrows">{todo.map((x) => row(x))}</div>
          </>
        )}
      </>
    );
  };
  const hero = () => {
    const d = new Date(today);
    const n = todayAll.length;
    const done = todayAll.filter(isDone).length;
    const next = todayAll.find((x) => x.st === "next" && x.time);
    const working = todayAll.find((x) => x.st === "work");
    const date = fullDay(d);
    const count = plural("progress", done, n);
    const says = next
      ? tr("nextAt", clockLabel(next.time!))
      : working
        ? tr("atWork")
        : tr("noneLater");
    return (
      <div
        className="pnhero h1 press"
        role="button"
        tabIndex={0}
        aria-description={tr("viewCalendar", n ? `${count}. ` : "")}
        onClick={() => showDay(0)}
        onKeyDown={onKey}
      >
        <div className="pnh1t">
          <span>{date}</span>
          <span className="pnhgo">
            {tr("agenda")}
            <Pi n="arrow" s={15} w={1.9} />
          </span>
        </div>
        <div className="pnh1b">
          <small>
            <I n="clock" s={14} />
            {says}
          </small>
          <b>{(next ?? working)?.title ?? (n ? count : tr("dayFree"))}</b>
          {n > 0 && (
            <div className="pnh1p" aria-hidden>
              <span className="pnsegs">
                {todayAll.map((x) => (
                  <i
                    key={x.key}
                    className={
                      isDone(x)
                        ? "d"
                        : x.st === "fail"
                          ? "f"
                          : x.st === "wait"
                            ? "w"
                            : x.st === "work"
                              ? "k"
                              : "n"
                    }
                  />
                ))}
              </span>
              <em>
                {done} sur {n}
              </em>
            </div>
          )}
        </div>
      </div>
    );
  };
  const projectCards = () => {
    const a = weekStart(now);
    const week = items.filter((x) => x.day !== null && x.day >= a && x.day < a + 7);
    if (!week.length) return null;
    const card = (
      id: string | null,
      name: string,
      icon: ReactNode,
      all: PnItem[],
      day: PnItem[],
    ) => {
      const done = all.filter(isDone).length;
      const sums = summary(day);
      const next = day.find((x) => x.st === "next" && x.time);
      const pc = all.length ? Math.round((done / all.length) * 100) : 0;
      const sub = sums.length
        ? sums.slice(0, 2).join(" · ")
        : next
          ? tr("nextAt", clockLabel(next.time!))
          : done === all.length
            ? tr("allDone")
            : tr("nothingElse");
      const pick = () => {
        setPop(null);
        setUi((u) => ({
          ...u,
          projectId: id === null || u.projectId === id ? undefined : id,
        }));
      };
      return (
        <div
          key={id ?? "all"}
          className="pnpj press"
          role="button"
          tabIndex={0}
          style={{ "--pc": id ? tint(projects.get(id)) : "var(--accent)" } as CSSProperties}
          aria-pressed={id === null ? ui.projectId === undefined : ui.projectId === id}
          onClick={pick}
          onKeyDown={onKey}
        >
          <span className="pnpjh">
            <span className="pnti">{icon}</span>
            <span className="sp" />
            <button
              className="pnmore"
              aria-label={tr("actions")}
              aria-haspopup="menu"
              onClick={(event) => {
                event.stopPropagation();
                setPop({
                  anchor: event.currentTarget,
                  width: 264,
                  label: name,
                  content: (
                    <>
                      <Mi
                        icon={<Pi n="funnel" />}
                        label={id ? tr("viewTasks") : tr("allTasks")}
                        onClick={() => {
                          setPop(null);
                          setUi((u) => ({ ...u, projectId: id ?? undefined }));
                        }}
                      />
                      <Mi
                        icon={<I n="plus" s={20} />}
                        label={id ? tr("scheduleInProject") : tr("planTask")}
                        onClick={() => startDraft(id ? { projectId: id } : {})}
                      />
                    </>
                  ),
                });
              }}
            >
              <I n="dots" s={18} />
            </button>
          </span>
          <b>{name}</b>
          <small>{sub}</small>
          <span className="pnpf">
            <span className="pnpb">
              <i style={{ width: `${pc}%` }} />
            </span>
            <span className="pnpn">{pc} %</span>
          </span>
        </div>
      );
    };
    const mine = state.projects
      .map((p) => ({ p, all: week.filter((x) => x.projectId === p.id) }))
      .filter((x) => x.all.length);
    return (
      <>
        <div className="pnsh">
          <h2>{tr("projects")}</h2>
          <span>{tr("thisWeek")}</span>
        </div>
        <div
          className="pnpjs"
          onPointerDown={onStripDown}
          onClickCapture={(event) => {
            if (!event.currentTarget.dataset.mv) return;
            event.stopPropagation();
            event.preventDefault();
          }}
        >
          {card(null, tr("allProjects"), <I n="stack" s={21} />, week, todayAll)}
          {mine.map(({ p, all }) =>
            card(
              p.id,
              p.name,
              <I n="folder" s={21} />,
              all,
              todayAll.filter((x) => x.projectId === p.id),
            ),
          )}
        </div>
      </>
    );
  };
  const bell = (event: React.MouseEvent<HTMLElement>) => {
    const rank: Partial<Record<PnState, number>> = { wait: 0, fail: 1, work: 2 };
    const lines = todayAll
      .filter((x) => rank[x.st] !== undefined)
      .sort((a, b) => (rank[a.st] ?? 9) - (rank[b.st] ?? 9) || byHour(a, b));
    setPop({
      anchor: event.currentTarget,
      width: 316,
      label: tr("today"),
      content: lines.length ? (
        lines.map((x) => (
          <Mi
            key={x.key}
            icon={<Dot st={x.st} />}
            label={x.title}
            right={<span className={`pnbw ${x.st}`}>{STATE_LABEL[x.st]}</span>}
            onClick={() => (dest(x) ? open(x) : showDay(0))}
          />
        ))
      ) : (
        <div className="pnbe">{tr("quiet")}</div>
      ),
    });
  };
  const sums = summary(todayAll);
  const home = (
    <>
      <div className="pnhd">
        <button className="pnmn press" aria-label={tr("menu")} onClick={props.menu}>
          <I n="menu2" s={24} />
        </button>
        <button
          className="gb glass press pnbl"
          aria-label={sums.length ? sums.join(", ") : tr("quiet")}
          aria-haspopup="menu"
          onClick={bell}
        >
          <Pi n="bell" s={21} />
          {needsHim(items) && <i />}
        </button>
        <button className="pnplus press" aria-label={tr("planTask")} onClick={() => startDraft()}>
          <I n="plus" s={22} />
        </button>
      </div>
      <label className="pnsf">
        <I n="search" s={20} />
        <input
          placeholder={tr("taskSearch")}
          value={ui.query}
          autoComplete="off"
          enterKeyHint="search"
          onChange={(event) => setUi((u) => ({ ...u, query: event.target.value }))}
        />
        <button
          className={`pnfb${ui.kind !== "all" ? " on" : ""}`}
          aria-label={tr("filter")}
          aria-haspopup="menu"
          onClick={(event) => {
            event.preventDefault();
            setPop({
              anchor: event.currentTarget,
              width: 232,
              label: tr("filter"),
              content: kinds().map(([kind, label]) => (
                <Mi
                  key={kind}
                  icon={<Check on={ui.kind === kind} />}
                  label={label}
                  onClick={() => {
                    setPop(null);
                    setUi((u) => ({ ...u, kind }));
                  }}
                />
              )),
            });
          }}
        >
          <Pi n="funnel" />
        </button>
      </label>
      {hero()}
      <button className="pn-procedure press" onClick={() => showProcedure(true)}>
        <I n="plus" s={16} /> {tr("procedures")}
      </button>
      {projectCards()}
      {list()}
    </>
  );

  /* ----- Agenda: hours on the left, a coloured thread, the day's cards ----- */

  const showDay = (day: number, moveFocus = false) => {
    focusDay.current = moveFocus;
    setPop(null);
    setUi((u) => ({
      ...u,
      day,
      week: weekOf(day, now),
      from: day > u.day ? "in-r" : day < u.day ? "in-l" : "",
    }));
    if (view !== "agenda") props.onView("agenda");
    else if (wide) {
      document.getElementById("pntl")?.scrollIntoView({
        block: "nearest",
        behavior: calm() ? "auto" : "smooth",
      });
    }
  };
  const showWeek = (by: number) => {
    focusDay.current = keyboardActive();
    setPop(null);
    setUi((u) => {
      const week = Math.max(-WEEKS, Math.min(WEEKS, u.week + by));
      const a = weekStart(now, week);
      const day = a + (u.day - weekStart(now, u.week));
      return { ...u, week, day, from: by > 0 ? "in-r" : "in-l" };
    });
  };
  const prPill = (x: PnItem) => {
    if (!x.pr) return null;
    const k = x.pr.checks;
    return (
      <button
        className={`pnprn ${k}`}
        aria-label={tr("prLabel", x.pr.number, CHECKS_LABEL[k])}
        onClick={(event) => {
          event.stopPropagation();
          setPop(null);
          props.onOpenPrs();
        }}
      >
        {k === "run" ? (
          <span className="pnspin" />
        ) : (
          <I n={k === "merged" ? "merge" : "branch"} s={13} />
        )}
        #{x.pr.number}
      </button>
    );
  };
  const card = (x: PnItem) => {
    const bot = botOf(x);
    const name = who(x);
    const live = isLive(x);
    const model = modelOf(x);
    const solo = model ? ` · ${model}` : "";
    const label = <span className="s">{STATE_LABEL[x.st]}</span>;
    const took =
      x.startedAt !== undefined && x.endedAt !== undefined && x.endedAt > x.startedAt
        ? tr("took", lasted(x.endedAt - x.startedAt))
        : "";
    let says: ReactNode;
    if (x.st === "done") {
      says = tr("endedTask", took, solo, x.late ? tr("late", clockLabel(x.late)) : "");
    } else if (x.st === "merged") says = tr("merged");
    else if (x.st === "work") {
      says = x.phase ? (
        <>
          {x.phase === "send" && <span className="pnspin" />}
          <span className="s">
            {x.phase === "send" ? tr("sendingCoordinator") : tr("coordinatorBusy")}
          </span>
        </>
      ) : (
        <>
          {label}
          {x.startedAt !== undefined && now > x.startedAt
            ? tr("forDuration", lasted(now - x.startedAt))
            : ""}
          {x.afterTitle ? tr("afterTitle", x.afterTitle) : ""}
        </>
      );
    } else if (x.st === "next") {
      says = x.waitsAfter
        ? tr("afterNamed", x.afterTitle ?? "")
        : x.repeat
          ? REPEAT_LABEL[x.repeat] + (x.estimated ? tr("estimated") : "")
          : tr("upcoming");
    } else {
      const why =
        x.why ??
        (x.ask === "merge"
          ? tr("prMergeReady")
          : x.ask === "checks"
            ? tr("prToVerify")
            : x.ask === "permission"
              ? (requestOf(x)?.title ?? tr("approval"))
              : x.ask === "question"
                ? tr("questionTitle")
                : "");
      says = (
        <>
          {label}
          {why ? ` · ${why}` : ""}
        </>
      );
    }
    const stop = (event: React.MouseEvent) => event.stopPropagation();
    const action =
      x.st === "wait" ? (
        x.ask === "merge" && x.pr ? (
          <button
            className="pnab ink press"
            aria-haspopup="menu"
            disabled={!!x.threadId && merging.has(x.threadId)}
            onClick={(event) => {
              stop(event);
              setPop({
                anchor: event.currentTarget,
                width: 264,
                label: tr("merge"),
                content: (
                  <>
                    <Mi
                      icon={<I n="merge" s={20} />}
                      label={tr("mergePrNumber", x.pr?.number)}
                      onClick={() => merge(x)}
                    />
                    <Mi icon={<span className="pnck" />} label={tr("cancel")} onClick={closePop} />
                  </>
                ),
              });
            }}
          >
            {x.threadId && merging.has(x.threadId) ? tr("merging") : tr("merge")}
          </button>
        ) : requestOf(x) ? (
          <button
            className="pnab ink press"
            onClick={(event) => {
              stop(event);
              answer(x, true);
            }}
          >
            {tr("allow")}
          </button>
        ) : dest(x) ? (
          <button
            className="pnab ink press"
            onClick={(event) => {
              stop(event);
              open(x);
            }}
          >
            {x.ask === "checks" ? tr("openThread") : tr("answer")}
          </button>
        ) : null
      ) : (x.st === "fail" || x.st === "miss") && x.task ? (
        <button
          className="pnab press"
          onClick={(event) => {
            stop(event);
            run(x);
          }}
        >
          {tr("restart")}
        </button>
      ) : x.st === "pause" && x.task ? (
        <button
          className="pnab press"
          onClick={(event) => {
            stop(event);
            patch(x, { paused: false }, tr("resumed"));
          }}
        >
          {tr("resume")}
        </button>
      ) : null;
    const pr = prPill(x);
    const crew =
      !bot && x.threadId ? (
        <span className="pncw">
          <span className="pnav">
            <Masc
              job="rev"
              phase="star"
              preview
              state={x.st === "fail" ? "erreur" : x.st === "work" ? "modifie" : "repos"}
            />
          </span>
          {model && <em>{model}</em>}
        </span>
      ) : null;
    const foot = live && (crew || (x.st !== "merged" && pr) || action);
    return (
      <div
        key={x.key}
        data-fk={`card|${x.key}`}
        data-pk={x.later ? undefined : x.task?.id}
        className={`pnc st-${x.st}${live ? " lv" : ""}${born && born === x.task?.id && !x.later ? " new" : ""} press`}
        style={{ "--sc": col(x) } as CSSProperties}
        role="button"
        tabIndex={0}
        onClick={(event) => tap(x, event)}
        onKeyDown={onKey}
      >
        <i className="pndot" />
        <span className="pnbar" />
        <div className="pnk">
          {x.st === "merged" && pr ? pr : cat(x)}
          {bot ? (
            <span className="pntag cat who bot">
              <BotMascot bot={bot} />
              {bot.name}
            </span>
          ) : (
            name && (
              <span className="pntag cat who">
                <i style={{ background: col(x) }} />
                {name}
              </span>
            )
          )}
          <span className="pnkt">
            {clockLabel(x.time ?? "")}
            {x.repeat && (
              <i title={REPEAT_LABEL[x.repeat]} role="img" aria-label={REPEAT_LABEL[x.repeat]}>
                <Pi n="rep" s={13} w={1.9} />
              </i>
            )}
          </span>
        </div>
        <div className="pnct">
          <b>{x.title}</b>
          {more(x)}
        </div>
        <div className="pnds">{says}</div>
        {x.st === "done" && x.result && <div className="pnrs">{x.result}</div>}
        {foot && (
          <div className="pnfo">
            {crew}
            {x.st !== "merged" && pr}
            {action}
          </div>
        )}
      </div>
    );
  };
  /**
   * The hours: one label per card; the empty hours that follow sit beside it while there is
   * room; the hour it is carries the pill.
   */
  const hours = (lines: PnItem[], day: number) => {
    const nowMin = minOf(now);
    const at = (x: PnItem): number => {
      if (x.min !== undefined) return x.min;
      const first = x.task?.after ? items.find((y) => y.task?.id === x.task?.after) : undefined;
      return first?.min !== undefined ? first.min + 1 : nowMin;
    };
    const nowH = day === 0 ? Math.floor(nowMin / 60) : -1;
    const by = new Map<number, PnItem[]>();
    for (const x of [...lines].sort((a, b) => at(a) - at(b) || a.key.localeCompare(b.key))) {
      const h = Math.min(23, Math.floor(at(x) / 60));
      by.set(h, [...(by.get(h) ?? []), x]);
    }
    const all = [...new Set([...by.keys(), ...(nowH >= 0 ? [nowH] : [])])].sort((a, b) => a - b);
    const label = (h: number) =>
      h === nowH ? (
        <span key={h}>
          <b className="pnnow">
            {region().startsWith("fr")
              ? `${h} h`
              : calendarDate(new Date(2026, 0, 14, h), { hour: "numeric" })}
          </b>
        </span>
      ) : (
        <span key={h}>
          {region().startsWith("fr")
            ? `${h} h`
            : calendarDate(new Date(2026, 0, 14, h), { hour: "numeric" })}
        </span>
      );
    return all.map((h, i) => {
      const cards = by.get(h);
      const nx = all[i + 1];
      const nextCards = nx !== undefined ? by.get(nx) : undefined;
      const nextCol = nextCards?.[0] ? col(nextCards[0]) : undefined;
      if (!cards) {
        return (
          <div
            key={h}
            className="pnb n"
            style={{ "--sn": nextCol ?? "var(--accent)" } as CSSProperties}
          >
            <div className="pngt" data-fk={`gt|${h}`}>
              {label(h)}
            </div>
            <div className="pnln">
              <i />
            </div>
            <div />
          </div>
        );
      }
      const last = cards[cards.length - 1];
      const lastCol = last ? col(last) : "var(--accent)";
      const empty = (nx ?? 24) - h - 1;
      // An empty hour only sits beside a lone card, never across from another one.
      const beside = nx === undefined || cards.length > 1 ? 0 : Math.min(empty, 1);
      return (
        <div
          key={h}
          className={`pnb${nx !== undefined && empty > beside ? " sk" : ""}`}
          style={
            {
              "--sc": lastCol,
              "--sn": nextCol ?? (nx !== undefined ? "var(--accent)" : lastCol),
            } as CSSProperties
          }
        >
          <div className="pngt" data-fk={`gt|${h}`}>
            {Array.from({ length: beside + 1 }, (_, j) => label(h + j))}
          </div>
          <div className="pnln" />
          <div className="pncs">{cards.map(card)}</div>
        </div>
      );
    });
  };
  const agenda = () => {
    const a = weekStart(now, ui.week);
    const sel = new Date(dayStart(now, ui.day));
    const mid = new Date(dayStart(now, a + 3));
    const dayAll = dayItems(items, ui.day);
    const lines = dayAll.filter((x) => (!ui.hideDone || !isDone(x)) && (!ui.noBots || !x.botId));
    const C = 81.68;
    return (
      <>
        <div className="pnmo">
          <button
            className="pnmb press"
            aria-haspopup="menu"
            onClick={(event) =>
              setPop({
                anchor: event.currentTarget,
                width: 248,
                left: true,
                label: tr("week"),
                content: (
                  <>
                    {ui.week > -WEEKS && (
                      <Mi
                        icon={<I n="left" s={20} />}
                        label={tr("previousWeek")}
                        onClick={() => showWeek(-1)}
                      />
                    )}
                    <Mi
                      icon={<Pi n="cal" />}
                      label={tr("today")}
                      onClick={() => showDay(0, keyboardActive())}
                    />
                    {ui.week < WEEKS && (
                      <Mi
                        icon={<I n="right" s={20} />}
                        label={tr("nextWeek")}
                        onClick={() => showWeek(1)}
                      />
                    )}
                  </>
                ),
              })
            }
          >
            <h2>{cap(calendarDate(mid, { month: "long", year: "numeric" }))}</h2>
            <I n="down" s={15} />
          </button>
          <button
            className="pnmore pnmoo"
            aria-label={tr("display")}
            aria-haspopup="menu"
            onClick={(event) => options(event.currentTarget)}
          >
            <I n="dots" s={18} />
          </button>
        </div>
        <div ref={dayRow} className="pnwk" role="radiogroup" aria-label={tr("day")}>
          {Array.from({ length: 7 }, (_, i) => {
            const o = a + i;
            const d = new Date(dayStart(now, o));
            const all = dayItems(items, o);
            const n = all.length;
            const done = all.filter(isDone).length;
            // A past day carries its ring: full when all is done, else the share that is.
            const ring = o < 0 && n > 0;
            return (
              <button
                key={o}
                className={`press${o === 0 ? " td" : ""}${ring ? " rg" : ""}`}
                role="radio"
                aria-checked={o === ui.day}
                aria-current={o === 0 ? "date" : undefined}
                tabIndex={o === ui.day ? 0 : -1}
                aria-label={
                  fullDay(d, true) +
                  (ring ? (done === n ? tr("suffixDone") : ", " + plural("progress", done, n)) : "")
                }
                onKeyDown={(event) => {
                  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                  const next = nextWeekday(i, event.key);
                  if (next === undefined) return;
                  event.preventDefault();
                  if (next !== i) showDay(a + next, true);
                }}
                onClick={() => showDay(o)}
              >
                <span>{cap(shortDay(d))}</span>
                <b>
                  {ring && (
                    <svg viewBox="0 0 30 30" aria-hidden="true">
                      <circle cx="15" cy="15" r="13" />
                      {done > 0 && (
                        <circle
                          className="a"
                          cx="15"
                          cy="15"
                          r="13"
                          transform="rotate(-90 15 15)"
                          strokeDasharray={`${((C * done) / n).toFixed(2)} ${C}`}
                        />
                      )}
                    </svg>
                  )}
                  {d.getDate()}
                </b>
              </button>
            );
          })}
        </div>
        <div
          key={ui.day}
          className={`pntl${ui.from ? ` ${ui.from}` : ""}`}
          id="pntl"
          aria-label={fullDay(sel)}
        >
          {lines.length ? (
            hours(lines, ui.day)
          ) : (
            <p className="pnnone" data-fk="none|day">
              {dayAll.length ? tr("hiddenToday") : tr("nothingScheduled")}
            </p>
          )}
        </div>
      </>
    );
  };
  const options = (anchor: HTMLElement) =>
    setPop({
      anchor,
      width: 264,
      label: tr("display"),
      content: (
        <>
          <Mi
            icon={<Check on={ui.hideDone} />}
            label={tr("hideCompleted")}
            onClick={() => {
              setPop(null);
              setUi((u) => ({ ...u, hideDone: !u.hideDone }));
            }}
          />
          <Mi
            icon={<Check on={ui.noBots} />}
            label={tr("hideRoutines")}
            onClick={() => {
              setPop(null);
              setUi((u) => ({ ...u, noBots: !u.noBots }));
            }}
          />
        </>
      ),
    });

  /* ----- The page: its edges, its movement ----- */

  useEffect(() => () => stopStripDrag.current?.(), []);

  // The page's edges: a progressive blur at the bottom while content remains below, at the
  // top once scrolled.
  const edges = useCallback(() => {
    const v = viewEl.current;
    if (!v) return;
    const scr = scrRoot();
    scr.dataset.pnt = v.scrollTop > 6 ? "1" : "0";
    scr.dataset.pnb = v.scrollTop + v.clientHeight < v.scrollHeight - 6 ? "1" : "0";
  }, []);
  useEffect(() => {
    edges();
  });
  useEffect(() => {
    addEventListener("resize", edges);
    // The lines stagger in on arrival only: later paints do not replay it.
    const timer = setTimeout(() => {
      if (viewEl.current) viewEl.current.dataset.pnq = "1";
    }, 900);
    return () => {
      removeEventListener("resize", edges);
      clearTimeout(timer);
      const scr = scrRoot();
      delete scr.dataset.pnt;
      delete scr.dataset.pnb;
    };
  }, [edges]);

  // On a phone the home page and the agenda are two pages: each arrives from its side.
  const shownView = useRef(view);
  const [arrived, setArrived] = useState<"home" | "agenda" | null>(null);
  useLayoutEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    setArrived(view);
    if (!wide && viewEl.current) viewEl.current.scrollTop = 0;
  }, [view, wide]);

  // The task just made: brought on screen, where it enters once the page or window is gone.
  useEffect(() => {
    if (!born) return;
    const node = [
      ...(viewEl.current?.querySelectorAll<HTMLElement>(`[data-pk="${CSS.escape(born)}"]`) ?? []),
    ].find((n) => n.offsetParent !== null);
    if (!node) return;
    node.scrollIntoView({ block: "center", behavior: wide && !calm() ? "smooth" : "auto" });
    const timer = setTimeout(() => setBorn(null), 2400);
    return () => clearTimeout(timer);
  }, [born, wide, view]);

  const scope = `${view}|${wide}|${ui.day}|${ui.week}|${ui.query}`;
  const sig = `${items.map((x) => `${x.key}:${x.st}:${x.phase ?? ""}:${x.priority ?? ""}`).join(",")}|${ui.kind}|${ui.projectId}|${ui.hideDone}|${ui.noBots}|${Object.entries(
    ui.open,
  )
    .filter(([, on]) => on)
    .map(([k]) => k)
    .join(",")}`;
  useFlip(viewEl, scope, sig);

  const running = items.filter(
    (x) =>
      x.task &&
      !x.later &&
      !x.task.repeat &&
      (x.st === "work" || x.st === "wait" || (x.st === "next" && x.day === 0)) &&
      x.task.id !== draft?.from,
  );
  return (
    <>
      {state.bots
        .filter((bot) => !bot.hidden)
        .map((bot) => (
          <RoutineFeed
            key={bot.id}
            botId={bot.id}
            rev={state.botRoutinesRev[bot.id] ?? 0}
            onRoutines={onRoutines}
          />
        ))}
      <div className="view" id="view" ref={viewEl} onScroll={edges}>
        <div className="pnw" data-v={view}>
          <div className={`pncol a${arrived === "home" ? " in-l" : ""}`}>{home}</div>
          <div className={`pncol b${arrived === "agenda" ? " in-r" : ""}`}>{agenda()}</div>
        </div>
        <div className="end" style={{ height: 44 }} />
      </div>
      <div className="tfade" />
      <div className="bfade" />
      <div className="mtop" id="top">
        {!wide && view === "agenda" && (
          <>
            <button
              className="gb glass press"
              aria-label={tr("back")}
              onClick={() => props.onView("home", true)}
            >
              <Pi n="left" s={21} w={1.9} />
            </button>
            <div className="ctr">
              <b className="pntt">{tr("agenda")}</b>
            </div>
            <button
              className="gb glass press"
              aria-label={tr("display")}
              aria-haspopup="menu"
              onClick={(event) => options(event.currentTarget)}
            >
              <I n="dots" s={20} />
            </button>
          </>
        )}
      </div>
      {procedure && (
        <Procedure
          projects={pickable.filter((p) =>
            state.threads.some(
              (t) => t.projectId === p.id && t.kind === "coordinator" && !t.archived,
            ),
          )}
          agents={state.agents}
          onClose={() => showProcedure(false)}
          onCreated={(projectId) => {
            showProcedure(false);
            setUi((u) => ({ ...u, query: "", projectId, kind: "all" }));
            notify(tr("savedProcedure"));
          }}
        />
      )}
      {inspected && (
        <TaskInspector
          key={inspected}
          tasks={state.planner}
          id={inspected}
          now={now}
          projects={projects}
          threads={state.threads}
          maxTurns={state.coordinator.maxTurns}
          onInspect={inspect}
          onClose={() => inspect(undefined)}
        />
      )}
      <Sheet
        open={draft !== null}
        onClose={() => {
          setPop(null);
          setDraft(null);
        }}
        label={tr("newTaskTitle")}
        className="pnpage"
      >
        {draft && (
          <PlanForm
            init={draft}
            now={now}
            roomy={props.roomy}
            projects={pickable}
            running={running}
            models={models}
            busy={busy}
            projectDot={pdot}
            onClose={() => {
              setPop(null);
              setDraft(null);
            }}
            onSubmit={submit}
            onPick={setPop}
          />
        )}
      </Sheet>
      <PnPop pop={pop} onClose={closePop} />
    </>
  );
}
