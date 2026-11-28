// What is worth a notification when threads change: pure, so the page and the server (for
// Web Push) say the same. Easy to test.
import {
  type PlanTask,
  prReady,
  type Schedule,
  type Thread,
  type ThreadPullRequest,
} from "./index.ts";

export interface Notice {
  /** One per thread and kind: a newer one replaces the one still on screen. */
  tag: string;
  threadId: string;
  title: string;
  body: string;
  /** Where a touch on it leads when it has no thread: the planner, for a card not started. */
  path?: string;
}

const TEAM_NOTICE: Partial<Record<NonNullable<Thread["team"]>["phase"], string>> = {
  done: "Équipe terminée",
  failed: "Équipe en échec",
  blocked: "Équipe bloquée : à toi de décider",
};

/**
 * A pull request that only waits for the user's merge, its checks all run and green: one
 * without any check is not said, nothing having been tested.
 */
export const greenToMerge = (pr: ThreadPullRequest | undefined): boolean =>
  !!pr && prReady(pr) && pr.checks === "passed";

/** The tag of the notice that says a thread's pull request is ready to merge. */
export const prReadyTag = (threadId: string) => `${threadId}:pr`;

/**
 * The notices owed for what changed between two lists of threads: a thread that now waits
 * for the user's answer, a team that finished, failed or is stuck, a pull request whose
 * checks all passed and that only waits for its merge. Only a change counts, so
 * a thread seen for the first time says nothing, whatever its state.
 */
export function noticesFor(before: Thread[], after: Thread[]): Notice[] {
  const known = new Map(before.map((t) => [t.id, t]));
  const notices: Notice[] = [];
  for (const thread of after) {
    const was = known.get(thread.id);
    if (!was || thread.archived) continue;
    if (thread.status === "waiting" && was.status !== "waiting") {
      notices.push({
        tag: waitingTag(thread.id),
        threadId: thread.id,
        title: "Attend ta réponse",
        body: thread.title,
      });
    }
    const phase = thread.team?.phase;
    const title = phase && phase !== was.team?.phase ? TEAM_NOTICE[phase] : undefined;
    if (title) {
      notices.push({ tag: `${thread.id}:team`, threadId: thread.id, title, body: thread.title });
    }
    const pr = thread.pr;
    // Said again when new commits made its checks run again and pass.
    if (pr && greenToMerge(pr) && !(greenToMerge(was.pr) && was.pr?.number === pr.number)) {
      notices.push({
        tag: prReadyTag(thread.id),
        threadId: thread.id,
        title: `PR #${pr.number} prête à fusionner`,
        body: thread.title,
      });
    }
  }
  return notices;
}

/** The tag of the notice that says a thread waits for an answer. */
export const waitingTag = (threadId: string) => `${threadId}:waiting`;

/**
 * The notices that no longer hold: a thread that was waiting has been answered, archived or
 * removed, so the notification about it has nothing left to say.
 */
export function settledTags(before: Thread[], after: Thread[]): string[] {
  const now = new Map(after.map((t) => [t.id, t]));
  return before.flatMap((was) => {
    const thread = now.get(was.id);
    const gone = !thread || !!thread.archived;
    return [
      ...(was.status === "waiting" && (gone || thread.status !== "waiting")
        ? [waitingTag(was.id)]
        : []),
      // Merged, closed, or red again: the notice that it is ready says nothing true any more.
      ...(greenToMerge(was.pr) && (gone || !greenToMerge(thread.pr)) ? [prReadyTag(was.id)] : []),
    ];
  });
}

/** What the work MoonAgentic starts by itself is made of: its threads, cards and tasks. */
export interface Work {
  threads: Thread[];
  plan: PlanTask[];
  schedules: Schedule[];
}

/** A notice about that work, with its project: a project kept quiet hears none of it. */
export interface WorkNotice extends Notice {
  projectId: string;
}

/** The start of what a card says when its work could not start: the planner writes it. */
export const NOT_STARTED = "Pas lancée : ";
const PLANNER_PATH = "/planner";
const PLANNED_PATH = "/planner/planifiees";
/** A reason is cut there: a notification shows less anyway. */
const MAX_REASON = 160;

const cardName = (card: PlanTask) => `#${card.number} · ${card.title}`;
const reasonOf = (text: string) => {
  const line = text.trim().split("\n")[0]!.trim();
  return line.length > MAX_REASON ? `${line.slice(0, MAX_REASON - 1)}…` : line;
};
/** The tag of the notice that says a card's work started: one per card, whoever started it. */
const startTag = (cardId: string) => `plan:${cardId}:start`;

/**
 * The notices owed for the work MoonAgentic starts without the user: a card that starts by
 * itself (after the cards it waited for, or at the time of its planned task), a planned task
 * that starts, one of them that could not start, and the thread of one that stops on an
 * error. What the user starts by hand says nothing: they know. Only what is in both lists
 * and changed counts; the rest of `after` is read to name things. Pure, as `noticesFor`.
 */
export function workNoticesFor(before: Work, after: Work): WorkNotice[] {
  const notices = new Map<string, WorkNotice>();
  const say = (notice: WorkNotice) => notices.set(notice.tag, notice);
  const cards = new Map(after.plan.map((c) => [c.id, c]));

  const wasCard = new Map(before.plan.map((c) => [c.id, c]));
  for (const card of after.plan) {
    const was = wasCard.get(card.id);
    if (!was) continue;
    // Started by itself once the cards it waited for were done: « Lancer » is the user's.
    if (card.threadId && !was.threadId && was.after?.length) {
      say({
        tag: startTag(card.id),
        threadId: card.threadId,
        projectId: card.projectId,
        title: "Carte lancée",
        body: cardName(card),
      });
    }
    if (card.held?.startsWith(NOT_STARTED) && card.held !== was.held) {
      say({
        tag: `plan:${card.id}:failed`,
        threadId: "",
        path: PLANNER_PATH,
        projectId: card.projectId,
        title: "Carte pas lancée",
        body: `${cardName(card)} : ${reasonOf(card.held.slice(NOT_STARTED.length))}`,
      });
    }
  }

  const wasSchedule = new Map(before.schedules.map((s) => [s.id, s]));
  for (const schedule of after.schedules) {
    const was = wasSchedule.get(schedule.id);
    if (!was || schedule.lastAt === was.lastAt) continue;
    // « Lancer maintenant »: the user knows.
    if (schedule.lastBy === "hand") continue;
    const card = schedule.cardId ? cards.get(schedule.cardId) : undefined;
    if (schedule.lastError) {
      // The same reason as last time was already said.
      if (schedule.lastError === was.lastError) continue;
      say({
        tag: `schedule:${schedule.id}:failed`,
        threadId: "",
        path: PLANNED_PATH,
        projectId: schedule.projectId,
        title: card ? "Carte pas lancée" : "Tâche planifiée pas lancée",
        body: `${card ? cardName(card) : schedule.title} : ${reasonOf(schedule.lastError)}`,
      });
    } else if (schedule.lastThreadId && schedule.runs > was.runs) {
      say({
        tag: card ? startTag(card.id) : `schedule:${schedule.id}:start`,
        threadId: schedule.lastThreadId,
        projectId: schedule.projectId,
        title: card ? "Carte lancée" : "Tâche planifiée lancée",
        body: card ? cardName(card) : schedule.title,
      });
    }
  }

  const wasThread = new Map(before.threads.map((t) => [t.id, t]));
  for (const thread of after.threads) {
    const was = wasThread.get(thread.id);
    if (!was || thread.archived || thread.status !== "error" || was.status === "error") continue;
    const card = after.plan.find((c) => c.threadId === thread.id && !c.team);
    const schedule = card ? undefined : after.schedules.find((s) => s.lastThreadId === thread.id);
    if (!card && !schedule) continue;
    const reason = thread.error ? ` : ${reasonOf(thread.error)}` : "";
    say({
      tag: `${thread.id}:failed`,
      threadId: thread.id,
      projectId: thread.projectId,
      title: card ? "Carte en échec" : "Tâche planifiée en échec",
      body: `${card ? cardName(card) : schedule!.title}${reason}`,
    });
  }
  return [...notices.values()];
}
