// What the threads a coordinator opened have just done, kept until their coordinator is free to
// hear it: it is then woken with all of it in one message, a turn of its own that the user did
// not write. It answers a thread's question itself when it can, and tells the user otherwise.
import type { ToolQuestion } from "@moonagentic/protocol";

/** Times a coordinator is woken on its own before the user writes to it again. */
export const MAX_WAKES = 5;
/** How long a thread holds its turn on a question before its coordinator hears of it. */
export const WAIT_NOTICE_MS = 90_000;
/** Characters of a thread's last words told to its coordinator, its start and its end. */
const SAID_MAX = 1_500;
const SAID_HEAD = 500;
const SAID_TAIL = 900;

export type NewsKind = "done" | "failed" | "waiting";

export interface News {
  threadId: string;
  /** What the coordinator is told of it, already written. */
  line: string;
  /** Whether it is still true: news of a turn followed by another, or answered, is no news. */
  still: () => boolean;
}

/** The head of the wake: who speaks, so the coordinator never takes it for the user. */
export const NEWS_HEAD =
  "Nouvelles des fils que tu as ouverts (message de MoonAgentic, pas de l'utilisateur) :";

/** Told before the news, unseen: what the coordinator does with it. */
export const WAKE_GUIDE = `Ce tour ne vient pas de l'utilisateur : MoonAgentic te réveille parce qu'un fil que tu as ouvert a fini son tour, s'est arrêté sur une erreur, ou attend une réponse. Ce que tu fais :
- Il pose une question ou il bloque, et la réponse ressort clairement de la demande de l'utilisateur, de la mémoire du projet ou des autres fils : réponds-lui toi-même avec message_thread, puis dis à l'utilisateur en une phrase ce que tu as répondu.
- La réponse demande l'avis de l'utilisateur (un choix qui change son objectif, un vrai doute, une étape qu'on ne peut pas défaire) : ne tranche pas à sa place. Dis-lui en une ou deux phrases ce qu'il doit décider, avec le lien du fil.
- Une demande d'autorisation, seul l'utilisateur peut l'accepter, dans le fil : dis-lui seulement qu'elle l'attend, avec le lien.
- Une question à choix qui retient le fil : si tu sais y répondre, envoie ta réponse avec message_thread en mode steer ; sinon laisse-la à l'utilisateur.
- Il a fini sans rien demander : dis le résultat en une phrase. La carte du résultat est déjà affichée juste au-dessus : ne la recopie pas. Si l'utilisateur avait déjà demandé une suite, lance-la.
- Il s'est arrêté sur une erreur : dis pourquoi en une phrase et ce que l'utilisateur peut faire. Relance-le avec message_thread seulement si la cause est claire et passagère.
N'ouvre pas de fil que l'utilisateur n'a pas demandé et ne relance pas un fil en boucle : MoonAgentic ne te réveille que ${MAX_WAKES} fois tant que l'utilisateur ne t'écrit pas. Réponds en français, en une à trois phrases.`;

/** Added to the guide for the last wake before the user writes again. */
export const LAST_WAKE =
  "C'est ton dernier réveil avant que l'utilisateur t'écrive : ne relance plus de fil, dis-lui où on en est et ce qu'il doit faire.";

/** A thread named as a link the coordinator can copy into its answer. */
const link = (title: string, threadId: string) =>
  `[${title.replace(/[[\]]/g, "").trim() || "Fil"}](fil:${threadId})`;

/** A long answer keeps its start, where the result is, and its end, where questions are. */
export function clipSaid(text: string): string {
  const said = text.trim();
  if (said.length <= SAID_MAX) return said;
  // Never half an emoji: a cut inside a surrogate pair drops the lone half.
  const head = said.slice(0, SAID_HEAD).replace(/[\uD800-\uDBFF]$/, "");
  const tail = said.slice(-SAID_TAIL).replace(/^[\uDC00-\uDFFF]/, "");
  return `${head.trimEnd()}\n[…]\n${tail.trimStart()}`;
}

const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/** What the coordinator is told of one thread. */
export function newsLine(news: {
  kind: NewsKind;
  threadId: string;
  title: string;
  /** Its last words: the thread's answer, or a team's outcome. */
  said?: string;
  /** The questions it asked and that nobody answered yet. */
  questions?: ToolQuestion[];
  /** Why it stopped. */
  error?: string;
}): string {
  const name = link(news.title, news.threadId);
  if (news.kind === "failed")
    return `${name} s'est arrêté sur une erreur : ${news.error?.trim().replace(/\.$/, "") || "sans raison donnée"}.`;
  const asked = (news.questions ?? []).map(
    (q) => `« ${q.question} » (${q.options.join(" / ")}${q.multi ? ", plusieurs possibles" : ""})`,
  );
  if (news.kind === "waiting")
    return `${name} attend, son tour retenu, une réponse à sa question : ${asked.join(" ; ")}.`;
  const lines = [`${name} a fini son tour.`];
  const said = news.said && clipSaid(news.said);
  if (said) lines.push(`Ses derniers mots :\n${quoted(said)}`);
  if (asked.length) lines.push(`Il pose une question à choix : ${asked.join(" ; ")}.`);
  return lines.join("\n");
}

/**
 * The news waiting for each coordinator, and how often each was woken since the user last
 * wrote to it. Kept in memory only: after a restart, the cards in its conversation remain.
 */
export class ThreadNews {
  /** The latest news of each thread: a thread that finished after it waited says only that. */
  private readonly pending = new Map<string, News>();
  /** Wakes of each coordinator since the user last wrote to it. */
  private readonly wakes = new Map<string, number>();

  add(news: News): void {
    this.pending.set(news.threadId, news);
  }

  /** A thread or a coordinator that is gone: nothing is kept for it. */
  forget(threadId: string): void {
    this.pending.delete(threadId);
    this.wakes.delete(threadId);
  }

  /** The user wrote to the coordinator: it may be woken again. */
  userWrote(coordinatorId: string): void {
    this.wakes.delete(coordinatorId);
  }

  /**
   * The message that wakes the coordinator now, and whether it is the last one before the
   * user writes: the news still true of the threads `mine` says it opened. Each is given
   * once. Past `MAX_WAKES`, nothing more: its news is dropped, the cards in its conversation
   * stay.
   */
  take(
    coordinatorId: string,
    mine: (news: News) => boolean,
  ): { text: string; last: boolean } | undefined {
    const told: News[] = [];
    for (const [threadId, news] of this.pending) {
      if (!mine(news)) continue;
      this.pending.delete(threadId);
      if (news.still()) told.push(news);
    }
    if (!told.length) return undefined;
    const woken = this.wakes.get(coordinatorId) ?? 0;
    if (woken >= MAX_WAKES) return undefined;
    this.wakes.set(coordinatorId, woken + 1);
    return {
      text: [NEWS_HEAD, ...told.map((n) => n.line)].join("\n\n"),
      last: woken + 1 === MAX_WAKES,
    };
  }
}
