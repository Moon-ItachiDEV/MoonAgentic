import { tr } from "../i18n/text.ts";
import type { Item, PlanEntry, Thread } from "@moonagentic/protocol";
import { I } from "../v2/I.tsx";

/** The steps done, and all of them. */
export function planCount(entries: PlanEntry[]): { done: number; total: number } {
  return { done: entries.filter((e) => e.status === "completed").length, total: entries.length };
}

/** Whether the thread's agent is at work now: its step under way turns. */
export const atWork = (thread: Thread) =>
  // A helper on one of its steps keeps it at work once its own turn is over.
  thread.status === "running" || thread.status === "waiting" || !!thread.helper;

/**
 * How far the plan is: a thin ring that fills with the steps done, a check once all are. Only
 * what the agent said is shown: an empty ring for a plan not started.
 */
function PlanRing({ entries }: { entries: PlanEntry[] }) {
  const { done, total } = planCount(entries);
  if (total && done === total) {
    return (
      <span className="plr all" aria-hidden="true">
        <I n="check" s={12} />
      </span>
    );
  }
  const r = 8;
  const around = 2 * Math.PI * r;
  return (
    <svg className="plr" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r={r} fill="none" className="trk" strokeWidth="1.6" />
      {done > 0 && (
        <circle
          cx="10"
          cy="10"
          r={r}
          fill="none"
          className="arc"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeDasharray={`${((around * done) / total).toFixed(1)} ${around.toFixed(1)}`}
          transform="rotate(-90 10 10)"
        />
      )}
    </svg>
  );
}

/** The line the pill and the panel share: how far, the thread's name, the count. */
export function PlanHead({ thread, entries }: { thread: Thread; entries: PlanEntry[] }) {
  const { done, total } = planCount(entries);
  return (
    <>
      <PlanRing entries={entries} />
      <b>{thread.title}</b>
      <span className="pln">
        {done}/{total}
      </span>
    </>
  );
}

/**
 * At the top of a thread on the phone, in place of its name: its plan in one line. A touch
 * opens the whole list.
 */
export function PlanPill({
  thread,
  entries,
  open,
  onOpen,
}: {
  thread: Thread;
  entries: PlanEntry[];
  open: boolean;
  onOpen: () => void;
}) {
  const { done, total } = planCount(entries);
  return (
    <button
      type="button"
      className="ttl glass plp press"
      aria-label={tr("stepProgress", thread.title, done, total, done, total)}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onOpen}
    >
      <PlanHead thread={thread} entries={entries} />
    </button>
  );
}

/**
 * Whether a stretch of work is left out of the conversation because the plan's card under its
 * turn tells it: on the iPad and the computer, a turn with a plan (his choice of 2026-12-09).
 * A message searched for inside it still opens it.
 */
export function foldedIntoPlan(turn: number, cards: Set<number>, revealed: boolean): boolean {
  // Before any message, nothing says where a turn starts: everything stays.
  return turn >= 0 && cards.has(turn) && !revealed;
}

type PlanItem = Extract<Item, { kind: "plan" }>;

/**
 * On the iPad and the computer, each turn's plan as it was left, keyed by the index of the
 * message that started the turn (-1 before any). Of two plans in a turn, the one the thread's
 * plan names wins, else the one kept with the tool, else the last given.
 */
export function turnPlans(
  items: Item[],
  current?: string,
): { starts: number[]; plans: Map<number, PlanItem> } {
  // A turn can hold the agent's own plan and the one kept with MoonAgentic's tool: its card is
  // the one the thread's plan names, else the tool's, as the thread's plan follows it.
  const rank = (p: PlanItem) => (p.id === current ? 2 : p.from === "tool" ? 1 : 0);
  const starts: number[] = [];
  const plans = new Map<number, PlanItem>();
  let start = -1;
  items.forEach((item, i) => {
    if (item.kind === "user") start = i;
    starts[i] = start;
    if (item.kind !== "plan" || !item.entries.length) return;
    const had = plans.get(start);
    if (!had || rank(item) >= rank(had)) plans.set(start, item);
  });
  return { starts, plans };
}

/** A step's mark: a check once done, a turning mark while the agent is on it, else a ring. */
function StepMark({ entry, live }: { entry: PlanEntry; live: boolean }) {
  if (entry.status === "completed") {
    return (
      <i className="plm d">
        <I n="check" s={13} />
      </i>
    );
  }
  if (entry.status === "in_progress" && live) {
    return (
      <i className="plm c">
        <span className="plspin">
          {Array.from({ length: 8 }, (_, k) => (
            <b key={k} style={{ transform: `rotate(${-k * 45}deg)`, opacity: 1 - k * 0.1 }} />
          ))}
        </span>
      </i>
    );
  }
  return <i className={`plm${entry.status === "in_progress" ? " h" : ""}`} />;
}

/** The steps, joined by a line, the one at work turning while its agent works. */
export function PlanSteps({
  thread,
  entries,
  doing,
  past,
}: {
  thread: Thread;
  entries: PlanEntry[];
  /** What the agent does now, under the step at work. */
  doing?: string;
  /** An earlier turn's plan: left as it was, nothing turns on it. */
  past?: boolean;
}) {
  const live = atWork(thread) && !past;
  const { done, total } = planCount(entries);
  return (
    <ol className="plst" aria-label={tr("completedSteps", done, total)}>
      {entries.map((entry, i) => {
        const now = entry.status === "in_progress";
        return (
          <li
            key={i}
            className={entry.status === "completed" ? "d" : now ? "c" : undefined}
            style={{ "--i": i } as React.CSSProperties}
            aria-current={now ? "step" : undefined}
          >
            <StepMark entry={entry} live={live} />
            <span>
              {entry.content}
              {entry.by && <span className="plby">{entry.by}</span>}
              {now && live && doing && <small className="pldo shimmer">{doing}</small>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * On the iPad and the computer, under the conversation: the thread's plan, step by step, as
 * the agent keeps it.
 */
export function PlanCard({
  thread,
  entries,
  doing,
  past,
}: {
  thread: Thread;
  entries: PlanEntry[];
  doing?: string;
  past?: boolean;
}) {
  return (
    <div className="plcard" role="group" aria-label={tr("planFor", thread.title)}>
      <PlanSteps thread={thread} entries={entries} doing={doing} past={past} />
    </div>
  );
}
