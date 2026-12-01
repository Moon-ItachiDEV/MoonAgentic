// What is worth a notification when threads change: pure, so the page and the server (for
// Web Push) say the same. Easy to test.
import { type Bot, type BotColor, prReady, type Thread, type ThreadPullRequest } from "./index.ts";

export interface Notice {
  /** One per thread and kind: a newer one replaces the one still on screen. */
  tag: string;
  threadId: string;
  title: string;
  body: string;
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

/** The tag of the notice that says a bot finished. */
export const botDoneTag = (threadId: string) => `${threadId}:done`;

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
      },
    ];
  }
  return [];
}
