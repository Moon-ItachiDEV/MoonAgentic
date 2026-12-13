// What is worth a notification when threads change: pure, so the page and the server (for
// Web Push) say the same. Easy to test.
import { type Bot, type BotColor, prReady, type Thread, type ThreadPullRequest } from "./index.ts";
import type { NoticeKind } from "./notification-settings.ts";

export interface Notice {
  /** One per thread and kind: a newer one replaces the one still on screen. */
  tag: string;
  threadId: string;
  title: string;
  body: string;
  /**
   * What it is about: the user chooses where each kind goes (`NotificationSettings`). The
   * summary of the day goes to the phone alone.
   */
  kind: NoticeKind | "digest";
}

/** Only presentation changes. The same tag still replaces and settles the
 * alert, and its click still opens the intended thread after unlock. */
export function displayNotice(notice: Notice, hideContent: boolean): Notice {
  return hideContent
    ? {
        kind: notice.kind,
        threadId: notice.threadId,
        tag: notice.tag,
        title: "MoonAgentic",
        body: "Ouvre l’application pour consulter l’alerte.",
      }
    : notice;
}

/**
 * A pull request that only waits for the user's merge, its checks all run and green: one
 * without any check is not said, nothing having been tested.
 */
export const greenToMerge = (pr: ThreadPullRequest | undefined): boolean => !!pr && prReady(pr);

/** The tag of the notice that says a thread's pull request is ready to merge. */
export const prReadyTag = (threadId: string) => `${threadId}:pr`;

/**
 * The notices owed for what changed between two lists of threads: a thread that now waits
 * for the user's answer, a pull request whose checks all passed and that only waits for its
 * merge, a turn that ended on an error, or one that ended well. Only a change counts, so
 * a thread seen for the first time says nothing, whatever its state.
 */
export function noticesFor(
  before: Thread[],
  after: Thread[],
  /** The bots: a bot's conversation says what its bot asks for, or nothing. */
  bots: readonly Bot[] = [],
): Notice[] {
  const known = new Map(before.map((t) => [t.id, t]));
  const notices: Notice[] = [];
  for (const thread of after) {
    const was = known.get(thread.id);
    if (!was || thread.archived) continue;
    if (thread.bot) {
      notices.push(
        ...botNotices(
          was,
          thread,
          bots.find((b) => b.id === thread.bot),
        ),
      );
      continue;
    }
    if (thread.status === "waiting" && was.status !== "waiting") {
      notices.push({
        tag: waitingTag(thread.id),
        threadId: thread.id,
        title: "Attend ta réponse",
        body: thread.title,
        kind: "waiting",
      });
    }
    if (thread.status === "error" && was.status !== "error" && !thread.parentId) {
      notices.push({
        tag: failedTag(thread.id),
        threadId: thread.id,
        title: "Fil en échec",
        body: thread.error ? `${thread.title} · ${thread.error}` : thread.title,
        kind: "failed",
      });
    }
    // A turn that ended well: from at work to idle, not one stopped while it waited. A review's
    // reviewers say nothing: the review's own thread does.
    if (thread.status === "idle" && was.status === "running" && !thread.parentId) {
      notices.push({
        tag: finishedTag(thread.id),
        threadId: thread.id,
        title: "Fil terminé",
        body: thread.title,
        kind: "finished",
      });
    }
    const pr = thread.pr;
    // Said again when new commits made its checks run again and pass.
    if (pr && greenToMerge(pr) && !(greenToMerge(was.pr) && was.pr?.number === pr.number)) {
      notices.push({
        tag: prReadyTag(thread.id),
        threadId: thread.id,
        title: `PR #${pr.number} prête à fusionner`,
        body: thread.title,
        kind: "prReady",
      });
    }
  }
  return notices;
}

/** Re-project a specific deferred alert from the latest state. Never reuse
 * old titles, a bot's previous message, or approval of a superseded PR. */
export function currentThreadNotice(
  held: Pick<Notice, "tag" | "kind" | "threadId">,
  thread: Thread | undefined,
  bots: readonly Bot[] = [],
) {
  if (!thread || thread.id !== held.threadId || thread.archived) return;
  // A neutral baseline reuses the normal eligibility checks for each kind.
  const baseline: Thread = { ...thread, status: "running", unread: false, pr: undefined };
  return noticesFor([baseline], [thread], bots).find(
    (n) => n.tag === held.tag && n.kind === held.kind,
  );
}

/** The tag of the notice that says a thread waits for an answer. */
export const waitingTag = (threadId: string) => `${threadId}:waiting`;

/** The tag of the notice that says a bot finished. */
export const botDoneTag = (threadId: string) => `${threadId}:done`;

/** The tag of the notice that says a thread's turn ended on an error. */
export const failedTag = (threadId: string) => `${threadId}:failed`;

/** The tag of the notice that says a thread's turn ended well. */
export const finishedTag = (threadId: string) => `${threadId}:finished`;

/**
 * The notices that no longer hold: a thread that was waiting has been answered, archived or
 * removed, or a bot's words were read, so the notification about it has nothing left to say.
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
      // A bot's words read in the app: the notice that it finished has been seen.
      ...(was.bot && was.unread && (gone || !thread.unread) ? [botDoneTag(was.id)] : []),
      // At work again, or set right: the failure is behind.
      ...(was.status === "error" && (gone || thread.status !== "error") ? [failedTag(was.id)] : []),
      // Its answer read, at work again, or gone: the end of that turn has been seen.
      ...(!was.bot &&
      was.status === "idle" &&
      was.unread &&
      (gone || !thread.unread || thread.status !== "idle")
        ? [finishedTag(was.id)]
        : []),
    ];
  });
}

/*
 * A notification can carry no picture of the bot: on the iPhone a web app's notification only
 * shows the app's icon, whatever `icon` says. An emoji in the title is all that can stand for the
 * bot: its shape when there is one (a round, a square, a heart), else a round of its colour.
 */
const ROUND: Record<BotColor, string> = {
  noir: "⚫",
  brun: "🟤",
  rouge: "🔴",
  orange: "🟠",
  ambre: "🟠",
  jaune: "🟡",
  vert: "🟢",
  menthe: "🟢",
  bleu: "🔵",
  violet: "🟣",
  // No pink round among the emoji: the pink heart is the nearest.
  rose: "🩷",
  gris: "⚪",
};
const SQUARE: Record<BotColor, string> = {
  noir: "⬛",
  brun: "🟫",
  rouge: "🟥",
  orange: "🟧",
  ambre: "🟧",
  jaune: "🟨",
  vert: "🟩",
  menthe: "🟩",
  bleu: "🟦",
  violet: "🟪",
  rose: "🩷",
  gris: "⬜",
};
const HEART: Record<BotColor, string> = {
  noir: "🖤",
  brun: "🤎",
  rouge: "❤️",
  orange: "🧡",
  ambre: "🧡",
  jaune: "💛",
  vert: "💚",
  menthe: "🩵",
  bleu: "💙",
  violet: "💜",
  rose: "🩷",
  gris: "🩶",
};

/** The emoji that stands for a bot in a notification: none for Hermes, whose look is his picture. */
export function botEmoji(bot: Pick<Bot, "shape" | "color" | "main">): string {
  if (bot.main) return "";
  const set = bot.shape === "carre" ? SQUARE : bot.shape === "galet" ? HEART : ROUND;
  return set[bot.color] ?? ROUND.gris;
}

/** A bot's notification title: its emoji, then its name (« 🟠 Nova »). */
export function botTitle(bot: Pick<Bot, "name" | "shape" | "color" | "main">): string {
  const emoji = botEmoji(bot);
  return emoji ? `${emoji} ${bot.name}` : bot.name;
}

/**
 * What a bot's conversation is worth a notification for, when its bot asks for them: it waits
 * for the user's answer, or it said something no one has read yet (a turn ended, a routine
 * ran) — its last words. Nothing for a bot that does not notify, nor for one gone.
 */
export function botNotices(was: Thread, thread: Thread, bot: Bot | undefined): Notice[] {
  if (!bot?.notify) return [];
  if (thread.status === "waiting" && was.status !== "waiting") {
    return [
      {
        tag: waitingTag(thread.id),
        threadId: thread.id,
        title: botTitle(bot),
        body: "Attend ta réponse",
        kind: "bots",
      },
    ];
  }
  if (thread.unread && thread.summary && (!was.unread || thread.summary !== was.summary)) {
    return [
      {
        tag: botDoneTag(thread.id),
        threadId: thread.id,
        title: botTitle(bot),
        body: thread.summary,
        kind: "bots",
      },
    ];
  }
  return [];
}

/**
 * The summary of the day: what waits for the user now, among the threads they see (no archived
 * one, no bot's, none of a project kept `hidden`). Nothing when nothing waits.
 */
export function digestNotice(
  threads: readonly Thread[],
  hidden: (projectId: string) => boolean = () => false,
): Notice | undefined {
  const seen = threads.filter((t) => !t.archived && !t.bot && !t.parentId && !hidden(t.projectId));
  const waiting = seen.filter((t) => t.status === "waiting").length;
  const ready = seen.filter((t) => greenToMerge(t.pr)).length;
  const failed = seen.filter((t) => t.status === "error").length;
  const unread = seen.filter((t) => t.unread).length;
  const parts = [
    waiting && `${waiting} ${waiting > 1 ? "fils t'attendent" : "fil t'attend"}`,
    ready && `${ready} PR ${ready > 1 ? "prêtes" : "prête"} à fusionner`,
    failed && `${failed} en échec`,
    unread && `${unread} non ${unread > 1 ? "lus" : "lu"}`,
  ].filter((p): p is string => !!p);
  if (!parts.length) return undefined;
  return {
    tag: "digest",
    threadId: "",
    title: "Résumé du jour",
    body: parts.join(" · "),
    kind: "digest",
  };
}
