import { ORIGIN_MARK, REPLY_MARK, type Item, type PlanEntry } from "@moonagentic/protocol";

const MAX_ENTRY = 2_000;
const MAX_TOTAL = 40_000;

const clip = (text: string) =>
  text.length > MAX_ENTRY ? `${text.slice(0, MAX_ENTRY).trimEnd()}…` : text;

/**
 * Strips MoonAgentic's reply guide (`REPLY_MARK` up to `ORIGIN_MARK` or end) while keeping
 * both the coordinator's brief and the user's original message (`ORIGIN_MARK`). Used when a
 * helper inherits its parent thread's history so parent PR/reply instructions never conflict
 * with `HELPER_GUIDE`.
 */
function stripReplyGuide(text: string): string {
  const start = text.indexOf(REPLY_MARK);
  if (start < 0) return text;
  const origin = text.indexOf(ORIGIN_MARK, start + REPLY_MARK.length);
  return origin >= 0 ? `${text.slice(0, start)}${text.slice(origin)}` : text.slice(0, start);
}

export interface HistoryOptions {
  /** Thread id, given when the agent has `read_thread` to inspect omitted earlier messages. */
  threadId?: string;
  /** Custom intro header instead of the default hand-off header. */
  header?: string;
  /** Strip MoonAgentic's `REPLY_MARK` section while preserving the brief and `ORIGIN_MARK`. */
  stripReplyGuide?: boolean;
}

/**
 * Formats a parent thread's current plan concisely for a helper taking one of its steps.
 * Returns undefined when the parent has no plan entries, so empty plans pay zero tokens.
 */
export function parentPlanContext(entries: readonly PlanEntry[] | undefined): string | undefined {
  if (!entries?.length) return undefined;
  const stateLabel = (entry: PlanEntry) => {
    const base =
      entry.status === "completed"
        ? "fait"
        : entry.status === "in_progress"
          ? "en cours"
          : "à faire";
    return entry.by ? `${base} · ${entry.by}` : base;
  };
  return [
    "Plan actuel du fil parent :",
    ...entries.map((entry) => `- [${stateLabel(entry)}] ${entry.content}`),
  ].join("\n");
}

/**
 * Formats a project's shared memory notes for injection at the start of a fresh session.
 * Returns undefined when the project has no saved memory, so empty projects pay zero tokens.
 */
export function projectMemoryContext(memory: string): string | undefined {
  const trimmed = memory.trim();
  if (!trimmed) return undefined;
  return [
    "Mémoire partagée du projet (notes durables communes à tous les fils, agents et branches de ce projet dans MoonAgentic) :",
    trimmed,
  ].join("\n\n");
}

/**
 * Formats the notes for every project, set by the user in Réglages › Mémoire, for injection
 * at the start of a fresh session, in a project or outside any.
 */
export function globalMemoryContext(memory: string): string | undefined {
  const trimmed = memory.trim();
  if (!trimmed) return undefined;
  return [
    "Mémoire commune (notes durables de l'utilisateur, valables dans tous ses projets et conversations dans MoonAgentic) :",
    trimmed,
  ].join("\n\n");
}

/**
 * Who wrote a message of the thread, as the live session tells it: « Utilisateur » for the
 * user's own words only (written here, or on Discord through Hermes), never for what a
 * coordinator, another bot or MoonAgentic itself sent.
 */
function whoWrote(item: Extract<Item, { kind: "user" }>): string {
  if (item.byTeam) return "Moteur de MoonAgentic";
  switch (item.from) {
    case undefined:
      return "Utilisateur";
    case "hermes":
      return "Utilisateur (écrit sur Discord)";
    case "coordinator":
      return "Coordinateur du projet (pas l'utilisateur lui-même)";
    case "bot":
      return "Un autre bot (pas l'utilisateur lui-même)";
    case "goal":
      return "MoonAgentic (objectif, relance automatique)";
    case "pr":
      return "MoonAgentic (pull request, correction automatique)";
    case "remarks":
      return "MoonAgentic (pull request, remarques de relecture)";
    default:
      return "MoonAgentic";
  }
}

/**
 * The thread's conversation before `itemId` (or the whole conversation when `itemId` is
 * omitted), written for an agent that starts without it: after a hand-off, a step back, a
 * session it could not resume, or a helper taking one step of a parent thread. When it is
 * too long, the original user request and the most recent part are kept, with a note of how
 * many intermediate messages were omitted. Undefined when nothing was said yet.
 */
export function historyBefore(
  items: Item[],
  itemId: string | undefined,
  agentName: (agentId: string) => string,
  /** Where an image of the thread is kept, so the agent taking over can open it. */
  imageFile?: (id: string) => string | undefined,
  options?: HistoryOptions,
): string | undefined {
  const end = itemId ? items.findIndex((i) => i.id === itemId) : -1;
  const cleanUser = (text: string) => (options?.stripReplyGuide ? stripReplyGuide(text) : text);
  const entries = (end === -1 ? items : items.slice(0, end)).flatMap((item) => {
    switch (item.kind) {
      case "user":
        // What woke a coordinator is MoonAgentic's news of its threads, not the user's words.
        if (item.from === "threads")
          return [{ isUser: false, text: `MoonAgentic : ${clip(cleanUser(item.text))}` }];
        return [
          {
            // A message that asked something: the first one is kept when the history is cut.
            isUser: true,
            text: `${whoWrote(item)} : ${clip(cleanUser(item.text))}${(item.images ?? [])
              .map((image) => {
                const loc = imageFile?.(image.id) ?? image.name;
                return image.mime.startsWith("video/")
                  ? ` [vidéo jointe : ${loc} (video_id: ${image.id})]`
                  : ` [image jointe : ${loc}]`;
              })
              .join("")}`,
          },
        ];
      case "agent":
        return [{ isUser: false, text: `Agent : ${clip(item.text)}` }];
      case "tool":
        return [
          {
            isUser: false,
            text: `Outil : ${item.title}${item.status === "failed" ? " (échoué)" : ""}`,
          },
        ];
      case "handoff":
        return [
          {
            isUser: false,
            text: `(${agentName(item.from)} passe le relais à ${agentName(item.to)}.)`,
          },
        ];
      case "moved":
        return [
          { isUser: false, text: `(La conversation a été déplacée dans le projet ${item.name}.)` },
        ];
      case "artifact":
        return [
          {
            isUser: false,
            text: `(Artefact publié : « ${item.title} », version ${item.version}, artifact_id ${item.artifactId}.)`,
          },
        ];
      case "cancelled":
        return [{ isUser: false, text: "(Tour arrêté par l'utilisateur.)" }];
      default:
        return [];
    }
  });
  if (!entries.length) return undefined;

  const header =
    options?.header ??
    "Tu reprends une conversation déjà commencée dans MoonAgentic, avec un autre agent ou dans une session précédente. Voici ce qui s'est dit jusqu'ici, du plus ancien au plus récent. Le nouveau message de l'utilisateur suit à part.";
  const totalSize = entries.reduce((sum, e) => sum + e.text.length, 0);
  if (totalSize <= MAX_TOTAL) {
    return [header, ...entries.map((e) => e.text)].join("\n\n");
  }

  const firstUser = entries.findIndex((e) => e.isUser);
  if (firstUser !== -1) {
    const origin = entries[firstUser]!;
    const budget = Math.max(0, MAX_TOTAL - origin.text.length);
    let kept = entries.length;
    let size = 0;
    while (kept > firstUser + 1 && size + (entries[kept - 1]?.text.length ?? 0) <= budget) {
      size += entries[kept - 1]?.text.length ?? 0;
      kept -= 1;
    }
    const omitted = kept - firstUser - 1;
    const hint = options?.threadId
      ? ` Tu peux relire les messages précédents avec read_thread (thread_id : "${options.threadId}").`
      : "";
    return [
      header,
      ...(firstUser > 0 ? ["(Le début de la conversation est coupé.)"] : []),
      origin.text,
      ...(omitted > 0
        ? [
            `(${omitted} ${omitted > 1 ? "messages intermédiaires omis" : "message intermédiaire omis"}.${hint})`,
          ]
        : []),
      ...entries.slice(kept).map((e) => e.text),
    ].join("\n\n");
  }

  let kept = entries.length;
  let size = 0;
  while (kept > 0 && size + (entries[kept - 1]?.text.length ?? 0) <= MAX_TOTAL) {
    size += entries[kept - 1]?.text.length ?? 0;
    kept -= 1;
  }
  const recent = entries.slice(kept).map((e) => e.text);
  return [
    header,
    ...(kept > 0 ? ["(Le début de la conversation est coupé.)"] : []),
    ...recent,
  ].join("\n\n");
}
