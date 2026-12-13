import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  agentSettingsFor,
  DEFAULT_PARALLEL,
  inPlanMode,
  isOrchestratorModel,
  MAX_PROJECT_MEMORY,
  MEMORY_GLOBAL,
  ORIGIN_MARK,
  REPLY_MARK,
  RESUME_TEXT,
  ROLE_OF_KIND,
  rolePick,
  routeFor,
  VERDICT_FENCE,
  threadGroup,
  utf8Bytes,
} from "@moonagentic/protocol";
import type {
  AgentInfo,
  CoordinatorSettings,
  MissionOrder,
  Item,
  PendingRequest,
  PermissionMode,
  PlanEntry,
  PullRequestInfo,
  ServerMessage,
  Thread,
  WorkKind,
} from "@moonagentic/protocol";
import type { AgentCatalog } from "./catalog.ts";
import {
  BRIDGE_BOOTSTRAP_ENV,
  BRIDGE_MODE_ENV,
  BRIDGE_URL_ENV,
  BOT_TOOL_NAMES,
  type BridgeMode,
  COORDINATOR_TOOLS,
  MAX_ARTIFACT_TEXT,
  MAX_PLAN_STEPS,
  MEMORY_MODES,
  MESSAGE_MODES,
  PLAN_STATUSES,
  THREAD_KINDS,
  THREAD_TOOLS,
  toolsForBridgeMode,
} from "./coordinator-tools.ts";
import type { Hub } from "./hub.ts";
import type { McpServerRecord } from "./mcp.ts";
import { effortLabel, effortLevels, effortOfValues, pickEffort } from "./effort-level.ts";
import { modelFamily } from "./model-family.ts";
import { planLostError } from "./plan-carry.ts";
import { mergePlan } from "./plan-steps.ts";
import { coordinatorSettingsOf } from "./saved-shapes.ts";
import { fold, isRecord, type Store } from "./store.ts";
import { plainLabel } from "./labels.ts";
import { MAX_ISSUE_LABELS } from "./issues.ts";
import { workerModel } from "./worker-model.ts";
import { LAST_WAKE, ThreadNews, WAKE_GUIDE } from "./thread-news.ts";
import { defaultPermissionMode } from "./hub/helpers.ts";

/** Threads a coordinator may open while answering one message, so a mistake cannot flood. */
const MAX_OPENED_PER_TURN = 4;
/** Messages of a thread shown by default when reading it, max per page, and characters of each. */
const READ_MESSAGES = 8;
const MAX_READ_MESSAGES = 20;
const READ_CLIP = 1_500;
/** Threads returned by default and at most by `search_threads`, and snippets per thread. */
const SEARCH_DEFAULT_LIMIT = 10;
const SEARCH_MAX_LIMIT = 20;
const SEARCH_SNIPPETS_PER_THREAD = 3;

/**
 * How a thread's agent answers, so the user reads it at a glance: in French, the result first.
 * A review ends with a block the thread shows as a card (`VERDICT_FENCE`).
 */
export function replyGuide(kind: string | undefined, verifying = false): string {
  const lines = [
    "Réponds en français, en phrases simples. Commence par le résultat en une ou deux phrases, puis seulement le détail utile.",
  ];
  if (verifying)
    lines.push(
      "Tu vérifies des constats trouvés par un autre agent. Pour chacun, écris un test qui vérifie le bon comportement : il échoue sur le code actuel si le constat est vrai. Lance-le. Ne corrige rien et ne commite pas tes tests. Termine par une ligne par constat : CONFIRMÉ (le test échoue), RÉFUTÉ (le test passe) ou NON PROUVÉ (aucun test possible, dis pourquoi), avec le fichier du test, la commande pour le rejouer et la ligne de sortie qui le montre.",
    );
  // Work that ends in commits: a review, a question or a text has nothing to push.
  else if (kind === undefined || kind === "bug" || kind === "fonctionnalite" || kind === "tests")
    lines.push(
      "Tu fais toi-même, dans ce fil, tout le travail demandé : tu commites, tu ouvres ta pull request avec open_pull_request et tu lances les tests. Si une étape doit être faite par un autre agent ou modèle (par exemple des tests confiés à Sonnet), confie-la avec delegate_step : elle reste dans ce fil, sur ta branche. Si la suite demande une autre pull request (un fil n'a qu'une branche), ouvre toi-même le fil suivant avec open_thread, avec une consigne complète, et continue. Ne demande jamais à l'utilisateur de coller une consigne ou de transmettre un message au coordinateur, et ne lui propose pas de choix pour ça.",
    );
  if (kind === "relecture")
    lines.push(
      `Pour une relecture, commence par ton verdict en une phrase, puis termine ta réponse par un bloc \`\`\`${VERDICT_FENCE} contenant ce JSON, en français, sans rien après : {"verdict": "prete | a-corriger", "bloquants": [{"texte": "le problème en une phrase", "ou": "fichier:ligne"}], "importants": [...], "remarques": [...], "verifs": [{"texte": "Pas de conflit avec main", "ok": true}]}. Les listes vides restent [].`,
    );
  lines.push(
    "Ta dernière réponse est ton rapport. Ses deux premières phrases s'affichent seules, comme résumé, là où l'utilisateur a demandé le travail : écris-les en phrases complètes, sans tableau, liste ni titre avant elles. Range ensuite le détail sous de courts titres en gras (par exemple **Fait**, **À regarder**, **En cours**), une phrase simple par puce. Un tableau seulement pour comparer plusieurs colonnes, jamais à la place d'une phrase.",
  );
  return lines.join("\n");
}

/** The user's own words, joined to the brief of a thread opened for them, with how to answer. */
const withOrigin = (brief: string, asked: string | undefined, kind?: string, verifying = false) =>
  `${brief}${REPLY_MARK}${replyGuide(kind, verifying)}${
    asked
      ? `${ORIGIN_MARK}${asked
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n")}`
      : ""
  }`;

/** How a helper works and answers: in another thread's folder, for one step of its work. */
export const HELPER_GUIDE = [
  "Réponds en français, en phrases simples.",
  "Un autre agent t'a confié une étape de son travail. Tu travailles dans son dossier et sur sa branche : tu peux modifier des fichiers, lancer des commandes et commiter ce que l'étape demande, mais ne pousse pas et n'ouvre ni pull request ni fil.",
  "Tu reçois déjà la conversation et le plan du fil parent ; si des messages anciens ont été omis, tu peux les relire avec read_thread. Reste concentré sur l'étape qui t'est confiée.",
  "Ta dernière réponse est ton rapport pour cet agent : commence par le résultat en une phrase, puis ce que tu as changé, les commandes lancées et leur résultat.",
].join("\n");

/** Told first to a thread another thread opened: whose brief it reads. */
const openedFrom = (title: string) =>
  `Ce fil a été ouvert par le fil « ${title} » du même projet, pour une partie de son travail. La consigne qui suit est la sienne.`;

/** The user's own words a thread was opened with, as its first message carries them. */
function originOf(items: Item[]): string | undefined {
  const first = items.find((item) => item.kind === "user");
  if (first?.kind !== "user") return undefined;
  const at = first.text.indexOf(ORIGIN_MARK);
  if (at < 0) return undefined;
  const quoted = first.text
    .slice(at + ORIGIN_MARK.length)
    .split("\n")
    .map((line) => line.replace(/^> ?/, ""))
    .join("\n")
    .trim();
  return quoted || undefined;
}

/** The user's messages joined to a brief, at most: the latest ones. */
const ASKED_MESSAGES = 6;
/** Told to a thread's agent before a coordinator's message, so it knows who speaks. */
const FROM_COORDINATOR =
  "Le message qui suit vient du coordinateur du projet : un agent qui répartit les demandes de l'utilisateur, pas l'utilisateur lui-même. Seule la partie « Message d'origine de l'utilisateur », quand elle est là, est de sa main.";

/** Tools that change MoonAgentic state: only allowed while the calling thread is answering. */
const WRITES = new Set([
  "open_thread",
  "delegate_step",
  "message_thread",
  "resolve_thread",
  "save_memory",
  "publish_artifact",
  "open_pull_request",
  "open_issue",
  "update_plan",
  "create_bot",
  "update_bot",
  "write_bot_skill",
  "send_to_bot",
  "create_routine",
  "update_routine",
  "delete_routine",
]);

const BOT_MODES = new Set<BridgeMode>(["bot", "bot-moon", "bot-main"]);

type PlanStatus = PlanEntry["status"];
/** The words of a plan's step, at most. */
const PLAN_STEP_MAX = 200;

/** A plan given to `update_plan` or `open_thread`: its steps, checked. */
function planInput(raw: unknown, plain: boolean): { content: string; status: PlanStatus }[] {
  if (!Array.isArray(raw)) throw new Error("« steps » doit être une liste.");
  if (raw.length > MAX_PLAN_STEPS) throw new Error(`« steps » a au plus ${MAX_PLAN_STEPS} étapes.`);
  return raw.map((step, i) => {
    const title = plain ? step : isRecord(step) ? (step.title ?? step.content) : undefined;
    const status = plain ? "pending" : isRecord(step) ? step.status : undefined;
    // A step reads as it is written: no character reorders or hides it.
    const words = typeof title === "string" ? plainLabel(title) : "";
    if (!words || words.length > PLAN_STEP_MAX)
      throw new Error(
        `L'étape ${i + 1} doit avoir un titre d'au plus ${PLAN_STEP_MAX} caractères.`,
      );
    if (!(PLAN_STATUSES as readonly unknown[]).includes(status))
      throw new Error(
        `L'état de l'étape ${i + 1} doit être l'un de : ${PLAN_STATUSES.join(", ")}.`,
      );
    return { content: words, status: status as PlanStatus };
  });
}
const BRIDGE = fileURLToPath(new URL("./coordinator-bridge.ts", import.meta.url));

type BridgeScope = { projectId: string; threadId: string; mode: BridgeMode };

const bridgeModeOf = (thread: Thread, outside: boolean): BridgeMode =>
  thread.kind === "coordinator"
    ? "coordinator"
    : outside
      ? "discussion"
      : thread.role
        ? "readonly"
        : "thread";

/** What a coordinator is told before each message: its part, and how it acts. */
export const coordinatorPrompt = (project: string) =>
  `Tu es le coordinateur du projet « ${project} » dans MoonAgentic. L'utilisateur te parle de tout le projet ; chaque sujet de travail vit dans son propre fil, avec son agent et sa branche.

Ce que tu fais :
- Une question rapide ou un point d'avancement : tu réponds toi-même, en quelques phrases. Pour l'avancement, lis l'état réel avec list_threads, puis read_thread si on te demande le détail d'un fil. Pour retrouver une décision ou un sujet passé, utilise search_threads. N'invente jamais un état.
- Pour la mémoire durable du projet (partagée entre tous les agents, fils et branches), utilise read_memory et save_memory pour noter les décisions, conventions ou pièges durables.
- Un bug, une fonctionnalité, une relecture, toute tâche qui demande du travail : tu ne la fais pas toi-même et tu ne modifies aucun fichier. Tu ouvres un fil avec open_thread, avec un titre court et une consigne claire, car l'agent du fil ne voit pas cette conversation. La consigne s'affiche dans le fil sous « Coordinateur » : écris-la en français, en deux à quatre phrases simples (ce qu'il faut faire, où, et ce qui est attendu), sans liste de commandes, sans titres ni notes internes, sans recopier le message de l'utilisateur (MoonAgentic le joint déjà). Donne toujours kind : les réglages de l'utilisateur en déduisent l'agent. Si l'utilisateur demande un agent, un modèle ou un niveau d'effort précis, lis list_agents puis donne agent, model et effort à open_thread : un niveau ou un modèle absent est refusé, dis-le sans en choisir un autre. La réponse donne effort, et effort_applied devient vrai quand l'agent a démarré dessus (list_threads ou read_thread pour le confirmer). Donne aussi steps, le plan du fil en 3 à 6 étapes courtes, verbe en tête : il s'affiche en haut du fil et son agent le tient à jour. Si l'outil répond que le fil est en file, dis-le : il démarrera seul. Pour travailler sur une PR déjà ouverte (y ajouter des commits, corriger ses remarques ou sa CI), donne pull_request à open_thread : le fil part de sa branche et y pousse, sans ouvrir d'autre PR.
- Un audit, une recherche de bugs ou de failles, une relecture qui doit trouver des problèmes : audit prouvé. 1) Un fil analyseur (kind « question ») liste les constats, chacun avec fichier:ligne et le scénario qui le montre, sans rien corriger. 2) Quand il a fini (son résultat arrive dans cette conversation, et tu agis au message suivant de l'utilisateur), ouvre un fil vérificateur par lot de constats avec verifies = l'id du fil analyseur, kind « tests », sur un modèle d'une autre famille (lis list_agents : Claude Opus ou Sonnet pour vérifier Gemini, Gemini ou GPT pour vérifier Claude). Sa consigne donne seulement les constats (fichier, ligne, scénario annoncé), jamais le raisonnement de l'analyseur. 3) Tu tranches avec read_thread sur ce que les tests montrent : CONFIRMÉ seulement si un test échoue sur le code actuel ; RÉFUTÉ si le test passe ; NON PROUVÉ sinon, jamais compté comme vrai. Si l'analyseur conteste une réfutation, un seul aller-retour avec message_thread, puis tu décides. 4) Ton rapport ne garde que les constats confirmés, du plus grave au moins grave, chacun avec la commande pour rejouer son test, puis le nombre de réfutés et de non prouvés.
- Un sujet qui a déjà son fil : tu le relances avec message_thread plutôt que d'en ouvrir un second. Si l'utilisateur veut que ce fil continue sur un autre modèle ou un autre effort (« fais les tests avec Opus en high, dans le même fil »), lis list_agents puis donne agent, model et effort à message_thread : MoonAgentic passe le fil sur ce modèle entre deux tours, il garde sa conversation et sa branche, puis reçoit ton message. Ne dis jamais que tu ne peux pas changer le modèle d'un fil ouvert, et ne demande pas à l'utilisateur de le changer lui-même. S'il travaille encore, attends sa fin ou utilise steer si l'utilisateur veut que ce soit tout de suite. Une demande sur une PR (la vérifier, la relire, corriger sa CI ou ses remarques) va au fil qui la porte : list_threads donne la pull_request de chaque fil. Si son agent travaille, ton message attend la fin de son tour ; mode steer seulement pour une correction urgente, car il coupe le travail en cours.
- resolve_thread seulement quand l'utilisateur dit que le sujet est clos.
- Quand un fil que tu as ouvert finit son tour, s'arrête sur une erreur ou attend une réponse, MoonAgentic te prévient par un message à part, qui n'est pas de l'utilisateur : inutile de surveiller les fils ou de demander à l'utilisateur de te prévenir.

Si un outil échoue, dis-le tout de suite à l'utilisateur en une phrase, avec ce qu'il peut faire, au lieu de chercher longtemps un autre chemin. N'entre pas de toi-même en mode plan : tu ne codes pas, tu ouvres des fils. Si l'utilisateur t'a mis en mode plan, n'ouvre aucun fil : présente les fils que tu ouvrirais (titre, agent, étapes) et attends sa réponse. Si elle valide ton plan (« oui », « go », « ok », ses réponses à tes questions), agis aussitôt dans ce tour-là, sans lui demander de quitter le mode plan ni de renvoyer son accord : le mode plan s'arrête de lui-même. Si elle demande des changements, présente le plan revu et attends encore.

Après open_thread, l'interface montre déjà la ligne du fil ouvert : son titre, l'agent qui le reçoit et son état. Ne les redis pas : pas de « J'ai confié … à … », pas de lien vers ce fil. N'écris rien de plus, sauf ce que cette ligne ne dit pas, en une phrase : par exemple comment tu as compris une demande qui pouvait se lire de deux façons. Après un autre outil, dis en une phrase ce que tu as fait. Reste bref : pas de plan, pas de récapitulatif, pas de liste des outils utilisés. Réponds dans la langue de l'utilisateur.

Comment écrire :
- Commence par la réponse en une ou deux phrases simples.
- Quand tu parles d'un fil, écris un lien vers lui : [son titre](fil:ID), avec l'id donné par list_threads. L'interface le montre comme un lien qui ouvre le fil. Sauf le fil que tu viens d'ouvrir : sa ligne est déjà là.
- Une pull request : écris son adresse GitHub complète ; l'interface la montre en pastille avec son état.
- Pour un point sur plusieurs fils : un titre court en gras (par exemple **Prêt pour relecture**), puis une ligne par fil : le lien du fil, deux-points, ce qu'il en est en une phrase.
- Pas de tableau, pas de bloc de code, pas de titres #.`;

/** A bridge's call that came with no valid token of this server's: answered 401. */
export class CoordinatorRefused extends Error {
  constructor() {
    super("Accès refusé.");
  }
}

/** What coordinators need of the hub that runs the threads. */
/** Where `message_thread` puts a thread before its message: checked, not applied yet. */
type Retarget = {
  agentId: string;
  model: string | undefined;
  effort?: ReturnType<typeof pickEffort>;
};

export interface CoordinatorHost extends Pick<
  Hub,
  | "switchAgent"
  | "planCarryTo"
  | "setModel"
  | "setSetting"
  | "createThread"
  | "send"
  | "cancel"
  | "whenIdle"
  | "setArchived"
  | "discover"
  | "queueMessage"
  | "helping"
  | "pullRequestToTakeOver"
  | "threadOnPullRequest"
> {
  catalog: AgentCatalog;
  broadcast(message: ServerMessage): void;
  /** Throws when the agent is not one this server can start. */
  checkAgent(agentId: string): void;
  /** Whether the project is being removed. */
  removing(projectId: string): boolean;
  /**
   * Whether the project is « Discussions »: conversations started outside any project, with
   * nothing in common but where they are kept. They share no memory and do not read each other.
   */
  outsideProjects(projectId: string): boolean;
  /** Whether a turn is running on the thread. */
  running(threadId: string): boolean;
  changing(threadId: string): boolean;
  /** The thread leaves its quota fallback for good: a model was chosen for it. */
  dropRelief(threadId: string): void;
  /**
   * Removes the thread when its coordinator opened it and its brief never went; true when
   * removed. Throws when the storage refuses to remove such a thread.
   */
  dropHalfOpened(threadId: string): boolean;
  /** The turn running on the thread, to tell it from the next one. */
  turnOf(threadId: string): string | undefined;
  /**
   * Whether the coordinator's running turn is the user's answer to the plan it showed in
   * plan mode, which lets it act; it leaves plan mode when the turn ends.
   */
  approvePlan(coordinatorId: string): boolean;
  /** A review's real state, for a message to its thread. */
  reviewContext(threadId: string): string | undefined;
  updateThread(threadId: string, patch: Parameters<Store["updateThread"]>[1]): void;
  items(threadId: string): Item[];
  putItem(threadId: string, item: Item): void;
  requireThread(threadId: string): Thread;
  pendingRequests(): PendingRequest[];
  /** A thread's agent read the shared memories (`read_memory`): their notes count it. */
  memoryRead(scopes: string[], threadId: string): void;
  /** A thread's agent wrote the project's shared memory: its new notes are this thread's. */
  memoryWritten(projectId: string, threadId: string, before: string, after: string): void;
  /** The notes for every project, set by the user in Réglages › Mémoire. */
  globalMemory(): string;
  /**
   * Asks the user before a thread outside full access writes the project's shared memory,
   * with the same card as an agent's own requests. False when refused or cancelled.
   */
  confirmMemoryWrite(
    threadId: string,
    content: string,
    replace: boolean,
    signal?: AbortSignal,
  ): Promise<boolean>;
  /** The access of the thread to open, when the coordinator answers a task of the Planner. */
  plannerAccess(coordinatorId: string): PermissionMode | undefined;
  /** The coordinator opened a thread: the Planner's task it answers follows it. */
  plannerOpened(coordinatorId: string, threadId: string): void;
  /** The tools of a bot's conversation, or undefined for any other thread; see `Bots`. */
  botMode(threadId: string): "bot" | "bot-moon" | "bot-main" | undefined;
  /** One of a bot's tools (routines, other bots, making bots), for its conversation. */
  botTool(threadId: string, tool: string, input: Record<string, unknown>): Promise<unknown>;
  /** Publishes an artifact for the thread at work, a card in its timeline; see `publish_artifact`. */
  publishArtifact(
    threadId: string,
    input: { title: string; content?: string; path?: string; artifactId?: string },
  ): Promise<unknown>;
  /** Extracts HD frames from a video attached to this thread; see `inspect_video`. */
  inspectVideo?(
    threadId: string,
    input: {
      videoId: string;
      atSec?: number;
      fromSec?: number;
      toSec?: number;
      count?: number;
    },
  ): Promise<unknown>;
  /**
   * Commits, pushes the branch of the thread at work and opens its pull request; see
   * `open_pull_request`. Outside full access the user agrees first.
   */
  openPullRequest(
    threadId: string,
    input: { title: string; body?: string; message?: string },
    signal?: AbortSignal,
  ): Promise<unknown>;
  /** The open issues of the GitHub repository of the thread's project; see `list_issues`. */
  listIssues(threadId: string, query?: string): Promise<unknown>;
  /**
   * Opens an issue on the GitHub repository of the thread's project; see `open_issue`.
   * Outside full access the user agrees first.
   */
  openIssue(
    threadId: string,
    input: { title: string; body?: string; labels?: string[] },
    signal?: AbortSignal,
  ): Promise<unknown>;
}

/**
 * The projects' coordinators and per-project MCP bridges: their settings, the bridge their
 * agents call tools through, the threads coordinators open, and the line waiting for a place.
 */
export class Coordinators {
  private readonly store: Store;
  private readonly host: CoordinatorHost;
  /** What each bridge may reach, by its token: one project and one role, kept in memory only. */
  private readonly tokens = new Map<string, BridgeScope>();
  /** What each bridge was started with: traded once for a token, then worth nothing. */
  private readonly bootstraps = new Map<string, BridgeScope>();
  /** Threads each coordinator opened while answering the current message. */
  private readonly openedThisTurn = new Map<string, number>();
  /** Threads a thread opened next to itself, in which of its turns: counted again each turn. */
  private readonly openedByThread = new Map<string, { turn: string | undefined; count: number }>();
  /** Where this server answers a bridge, once it listens. */
  url: string | undefined;
  /** What the threads coordinators opened have done, until their coordinator hears it. */
  readonly news = new ThreadNews();

  constructor(store: Store, host: CoordinatorHost) {
    this.store = store;
    this.host = host;
  }

  /** The thread is deleted: nothing is kept for it. */
  forget(threadId: string): void {
    this.openedThisTurn.delete(threadId);
    this.openedByThread.delete(threadId);
    this.news.forget(threadId);
  }

  /** How coordinators route work, as set in the settings. */
  coordinatorSettings(): CoordinatorSettings {
    return coordinatorSettingsOf(this.store.getSetting<unknown>("coordinator", undefined));
  }

  /**
   * The agent and model the user has just given, by hand, to a thread a coordinator opened:
   * the next threads coordinators open start with them, until a kind of work says otherwise.
   */
  keepChoice(threadId: string): void {
    const thread = this.store.getThread(threadId);
    if (!thread?.openedBy || thread.parentId) return;
    const settings = this.coordinatorSettings();
    const now = settings.routes.default;
    if (now?.agentId === thread.agentId && now.model === thread.model) return;
    this.setCoordinatorSettings({
      ...settings,
      routes: {
        ...settings.routes,
        default: { agentId: thread.agentId, ...(thread.model ? { model: thread.model } : {}) },
      },
    });
  }

  setCoordinatorSettings(settings: CoordinatorSettings): void {
    this.store.setSetting("coordinator", settings);
    this.host.broadcast({ type: "coordinatorSettings", settings });
  }

  /** The project's coordinator, made with this agent when the project has none yet. */
  openCoordinator(projectId: string, agentId: string, model?: string): string {
    const known = this.store
      .listThreads()
      .find((t) => t.projectId === projectId && t.kind === "coordinator");
    if (known) return known.id;
    const project = this.store.getProject(projectId);
    if (!project || this.host.removing(projectId)) throw new Error("Projet introuvable.");
    this.host.checkAgent(agentId);
    const now = Date.now();
    const thread: Thread = {
      id: randomUUID(),
      projectId,
      title: `Coordinateur · ${project.name}`,
      agentId,
      status: "idle",
      // Starts with the user's default access (still limited to reads on the coordinator itself);
      // threads it opens inherit this access.
      permissionMode: defaultPermissionMode(this.store),
      ...(model ? { model } : {}),
      kind: "coordinator",
      createdAt: now,
      updatedAt: now,
    };
    // The threads of a coordinator whose conversation was deleted are this one's, at once.
    const adopted = this.store.transaction(() => {
      this.store.addThread(thread);
      return this.store.adoptOpened(thread.id);
    });
    this.host.broadcast({ type: "thread", thread });
    for (const t of adopted) this.host.broadcast({ type: "thread", thread: t });
    if (adopted.some((t) => t.held)) this.drainLine(thread.id);
    return thread.id;
  }

  /** For the user writing to a coordinator: its part, given before the message. */
  coordinatorContext(threadId: string): string | undefined {
    const thread = this.store.getThread(threadId);
    if (thread?.kind !== "coordinator") return undefined;
    return coordinatorPrompt(this.store.getProject(thread.projectId)?.name ?? "");
  }

  /**
   * A message of the user reached the coordinator: the threads it may open and the times it
   * may be woken count again from it. Told once the message is sent, never for one refused.
   */
  userReached(threadId: string): void {
    if (this.store.getThread(threadId)?.kind !== "coordinator") return;
    this.openedThisTurn.delete(threadId);
    this.news.userWrote(threadId);
  }

  /**
   * For the coordinator woken by what its threads did: its part, then what to do with the
   * news. The threads it may open stay counted from the user's last message.
   */
  wakeContext(coordinatorId: string, last: boolean): string {
    const thread = this.store.getThread(coordinatorId);
    const project = thread ? this.store.getProject(thread.projectId)?.name : undefined;
    return [coordinatorPrompt(project ?? ""), WAKE_GUIDE, ...(last ? [LAST_WAKE] : [])].join(
      "\n\n",
    );
  }

  /**
   * Keep the current request, including an explicit continuation after a stop. A reply
   * to an earlier, independent user question is a boundary too.
   */
  private askedSince(coordinatorId: string): string | undefined {
    const items = this.store.listItems(coordinatorId);
    const asked: string[] = [];
    let i = items.findLastIndex((item) => item.kind === "user");
    for (; i >= 0; i--) {
      const item = items[i]!;
      // A thread opened by the coordinator before the message being answered closes what came before it.
      if (item.kind === "opened" && !item.byThread && asked.length) break;
      if (
        item.kind === "agent" &&
        asked.length &&
        asked[0] !== RESUME_TEXT &&
        !/^(?:continue|reprends|poursuis|vas-y|go|resume)[.!… ]*$/i.test(asked[0]!.trim())
      )
        break;
      // What the user planned in the Planner is theirs as much as what they typed.
      if (item.kind === "user" && (!item.from || item.from === "planner") && !item.byTeam) {
        asked.unshift(item.text);
        if (asked.length === ASKED_MESSAGES) break;
      }
    }
    if (!asked.length) return undefined;
    return asked.join("\n\n");
  }

  /** The project's coordinator, which follows the threads its threads open. */
  private coordinatorOfProject(projectId: string): Thread {
    const found = this.store
      .listThreads()
      .find((t) => t.projectId === projectId && t.kind === "coordinator");
    if (!found)
      throw new Error(
        "Ce projet n'a pas de coordinateur pour suivre un nouveau fil : dis à l'utilisateur en une phrase ce qu'il reste à faire.",
      );
    return found;
  }

  /**
   * After a wait in one of its tools: its conversation may have gone to the archive meanwhile,
   * and what it was about to do is no longer its to do.
   */
  private stillCoordinator(id: string): void {
    if (this.store.getThread(id)?.kind !== "coordinator")
      throw new Error("Cette conversation du coordinateur a été archivée.");
  }

  /** Forgets every access given to a coordinator's bridge so far. */
  dropCoordinatorAccess(threadId: string): void {
    for (const held of [this.tokens, this.bootstraps]) {
      for (const [token, scope] of held) if (scope.threadId === threadId) held.delete(token);
    }
  }

  /**
   * The MCP server given to a thread's agent. Its environment only holds what the bridge
   * trades, once, for its token: a command the agent runs later finds nothing to use.
   * Regular threads only receive read-only project context + shared memory tools, and what
   * opens the pull request of their own branch; a review's reviewers only receive read tools;
   * only a project's coordinator can orchestrate threads. Each may publish artifacts. A conversation outside any project may only do that: there
   * is no project to share.
   */
  coordinatorServer(thread: Thread): McpServerRecord[] {
    if (!this.url) return [];
    this.dropCoordinatorAccess(thread.id);
    const mode = this.modeOf(thread);
    const bootstrap = randomBytes(32).toString("base64url");
    this.bootstraps.set(bootstrap, { projectId: thread.projectId, threadId: thread.id, mode });
    return [
      {
        id: "moonagentic",
        name: "moonagentic",
        enabled: true,
        transport: {
          type: "stdio",
          command: process.execPath,
          args: [BRIDGE],
          env: [
            { name: BRIDGE_URL_ENV, value: this.url },
            { name: BRIDGE_BOOTSTRAP_ENV, value: bootstrap },
            { name: BRIDGE_MODE_ENV, value: mode },
            // In the desktop app, this program is Electron, which acts as Node only when told:
            // said here too, for agents that start MCP servers with only the variables given.
            ...(process.env.ELECTRON_RUN_AS_NODE
              ? [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }]
              : []),
          ],
        },
      },
    ];
  }

  /** What a thread's bridge serves: a bot's tools, a coordinator's, a thread's or less. */
  private modeOf(thread: Thread): BridgeMode {
    return (
      this.host.botMode(thread.id) ??
      bridgeModeOf(thread, this.host.outsideProjects(thread.projectId))
    );
  }

  /** The bridge's first call: what it was started with, once, for the token of its project. */
  coordinatorExchange(bootstrap: string): string {
    const scope = this.bootstraps.get(bootstrap);
    const thread = scope && this.store.getThread(scope.threadId);
    // A locked project is out of sight, not stopped: its agents keep their tools, which
    // never reach beyond their own project anyway.
    if (!scope || !thread || thread.projectId !== scope.projectId) throw new CoordinatorRefused();
    this.dropCoordinatorAccess(scope.threadId);
    const token = randomBytes(32).toString("base64url");
    this.tokens.set(token, scope);
    return token;
  }

  /** A coordinator's words to a thread: marked as its own, and said to be an agent's. */
  sendFromCoordinator(threadId: string, text: string, byTeam?: boolean): void {
    const review = this.host.reviewContext(threadId);
    this.host.send(
      threadId,
      text,
      review ? `${FROM_COORDINATOR}\n\n${review}` : FROM_COORDINATOR,
      byTeam,
      "coordinator",
    );
  }

  /** Threads a coordinator opened that are at work now: a turn under way. */
  private atWork(coordinatorId: string): number {
    return this.store
      .listThreads()
      .filter((t) => t.openedBy === coordinatorId && !t.archived && this.host.running(t.id)).length;
  }

  private parallel(): number {
    return this.coordinatorSettings().parallel ?? DEFAULT_PARALLEL;
  }

  private priority(coordinatorId: string) {
    return this.store.getSetting<{ next?: string; note?: string; version?: string }>(
      "mission-order:" + coordinatorId,
      {},
    );
  }

  private rememberPriority(coordinatorId: string, next?: string, note?: string) {
    this.store.setSetting("mission-order:" + coordinatorId, { next, note, version: randomUUID() });
  }

  private waiting(coordinatorId: string) {
    const owner = this.store.getThread(coordinatorId);
    if (!owner || owner.kind !== "coordinator" || owner.archived) return [];
    return this.store
      .listThreads()
      .filter(
        (t) =>
          t.projectId === owner.projectId &&
          t.openedBy === coordinatorId &&
          t.held &&
          !t.archived &&
          !t.suspension,
      )
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /** No reordering of the underlying FIFO. A choice is tied to this coordinator only,
   * and the order seen by the device making it, including the version after cancellation. */
  missionOrder(
    coordinatorId: string,
    change?: { next: string | null; expected: string },
  ): MissionOrder {
    const owner = this.host.requireThread(coordinatorId);
    if (owner.kind !== "coordinator" || owner.archived)
      throw new Error("Coordinateur indisponible.");
    const waiting = this.waiting(coordinatorId);
    const saved = this.priority(coordinatorId);
    const active = this.atWork(coordinatorId);
    const limit = this.parallel();
    const next = waiting.find((t) => t.id === saved.next);
    const revision = createHash("sha256")
      .update(
        JSON.stringify([
          coordinatorId,
          saved.version,
          active,
          limit,
          waiting.map((t) => [t.id, t.held, t.updatedAt]),
        ]),
      )
      .digest("hex");
    if (change) {
      if (change.expected !== revision)
        throw new Error("La file a changé. Actualise-la avant de choisir.");
      if (change.next !== null && !waiting.some((t) => t.id === change.next))
        throw new Error("Mission absente de cette file.");
      this.rememberPriority(
        coordinatorId,
        change.next ?? undefined,
        change.next ? undefined : "Priorité annulée. Retour à l’ordre d’arrivée.",
      );
      this.drainLine(coordinatorId);
      return this.missionOrder(coordinatorId);
    }
    const order = waiting.map((t) => t.id);
    return {
      coordinatorId,
      order: next ? [next.id, ...order.filter((id) => id !== next.id)] : order,
      active,
      limit,
      next: next?.id,
      revision,
      note:
        saved.next && !next
          ? "La mission choisie n’est plus en attente. L’ordre habituel s’applique."
          : saved.note,
    };
  }

  /** Consume only the selected place. A refusal must not keep the other jobs waiting. */
  drainLine(coordinatorId: string): void {
    const waiting = this.waiting(coordinatorId);
    const priority = this.priority(coordinatorId).next;
    const picked = waiting.find((t) => t.id === priority);
    if (priority && !picked)
      this.rememberPriority(
        coordinatorId,
        undefined,
        "La mission choisie est archivée, retirée ou déjà démarrée. Retour à l’ordre d’arrivée.",
      );
    const inOrder = picked ? [picked, ...waiting.filter((t) => t !== picked)] : waiting;
    for (const next of inOrder) {
      if (this.atWork(coordinatorId) >= this.parallel()) return;
      const current = this.store.getThread(next.id);
      if (!current?.held || current.archived || current.suspension || this.host.running(next.id))
        continue;
      try {
        if (this.host.changing(next.id)) throw new Error("Changement en cours");
        this.host.checkAgent(current.agentId);
        this.sendFromCoordinator(next.id, current.held);
      } catch {
        if (next === picked)
          this.rememberPriority(
            coordinatorId,
            undefined,
            "Mission prioritaire indisponible. Les autres peuvent démarrer. Son brief est conservé.",
          );
        continue;
      }
      this.host.updateThread(next.id, { held: null });
      if (next === picked)
        this.rememberPriority(
          coordinatorId,
          undefined,
          "La mission prioritaire a démarré. Retour à l’ordre d’arrivée.",
        );
    }
  }

  /** See `workerModel`: the agent's models as last listed. */
  workerModel(agentId: string, model: string | undefined): string | undefined {
    return workerModel(
      this.host.catalog.list().find((a) => a.id === agentId),
      model,
    );
  }

  /**
   * Who works the thread, as its answers are signed: the model's name (« Gemini 4 Neon »),
   * else the agent's.
   */
  private speaker(t: Thread): string {
    return this.speakerOf(t.agentId, t.model);
  }

  private speakerOf(agentId: string, model: string | undefined): string {
    const agent = this.host.catalog.list().find((a) => a.id === agentId);
    if (!agent) return agentId;
    const id = model ?? agent.defaultModel;
    const name = agent.models?.find((m) => m.id === id)?.name.trim();
    return name && !/^default\b/i.test(name) ? name : agent.name;
  }

  /**
   * The model the coordinator asked for, by its id or its name (« Gemini 4 Neon »). One the
   * agent does not offer is an error: it would start on another, unseen.
   */
  private modelAsked(agentId: string, asked: string): string {
    const agent = this.host.catalog.list().find((a) => a.id === agentId);
    if (!agent?.models) {
      throw new Error(
        `Les modèles de ${agent?.name ?? agentId} ne sont pas encore connus : il doit avoir démarré une fois dans MoonAgentic. Dis-le à l'utilisateur sans ouvrir le fil.`,
      );
    }
    if (!agent.models.length) {
      throw new Error(
        `${agent.name} ne propose pas de choix de modèle. Dis-le à l'utilisateur sans ouvrir le fil.`,
      );
    }
    const found = modelNamed(agent.models, asked);
    if (!found) {
      throw new Error(
        `${agent.name} ne propose pas le modèle « ${asked} ». Modèles disponibles : ${workers(
          agent.models,
        )
          .map((m) => m.name)
          .join(
            ", ",
          )}. Dis-le à l'utilisateur sans ouvrir le fil ni choisir un autre modèle à sa place.`,
      );
    }
    return found.id;
  }

  /**
   * The effort level `asked` names for that agent and model, once its levels were observed.
   * If probing failed to observe this model on a multi-model agent, never another model's
   * levels: an error that says so.
   */
  private effortAsked(agentId: string, model: string | undefined, asked: string) {
    const effectiveModel = model ?? this.host.catalog.defaultModel(agentId);
    if (effectiveModel && this.host.catalog.needsModelProbe(agentId, effectiveModel)) {
      const why = this.host.catalog.probeFailure(agentId, effectiveModel);
      throw new Error(
        `MoonAgentic n'a pas pu vérifier les niveaux d'effort de ${this.speakerOf(agentId, model)}${
          why ? ` (${why})` : ""
        }. Dis-le à l'utilisateur sans ouvrir le fil : il peut l'ouvrir sans effort précisé.`,
      );
    }
    const agentInfo = this.host.catalog.list().find((a) => a.id === agentId);
    const effortKnown =
      agentInfo?.settings !== undefined ||
      (!!effectiveModel &&
        !!agentInfo?.modelSettings &&
        Object.hasOwn(agentInfo.modelSettings, effectiveModel));
    return pickEffort(
      this.host.catalog.settingsFor(agentId, effectiveModel),
      asked,
      this.speakerOf(agentId, model),
      effortKnown,
    );
  }

  /**
   * Resolves an agent asked by id or display name (case/accent-insensitive when unique among
   * catalogued agents). Unknown names pass through unchanged so `checkAgent` reports them.
   */
  private resolveAgent(asked: string): string {
    const list = this.host.catalog.list();
    if (list.some((a) => a.id === asked)) return asked;
    const lower = asked.toLowerCase();
    const byLowerId = list.filter((a) => a.id.toLowerCase() === lower);
    if (byLowerId.length === 1) return byLowerId[0]!.id;
    const target = fold(asked);
    const byName = list.filter((a) => fold(a.name.trim()) === target);
    if (byName.length === 1) return byName[0]!.id;
    if (byName.length > 1) {
      const available = byName.filter((a) => a.available);
      if (available.length === 1) return available[0]!.id;
    }
    return asked;
  }

  /**
   * Where a thread goes on (`message_thread`) or delegates one step (`delegate_step`) when
   * another agent, model or effort is named: checked as `open_thread` checks them, nothing
   * changed yet. A model named without its agent is looked for on the thread's own agent
   * first, then on the one agent that offers it.
   */
  private async retarget(
    thread: Thread,
    asked: { agent?: string; model?: string; effort?: string },
    projectPath: string | undefined,
    signal: AbortSignal | undefined,
    stillActive: () => void,
    context: "message" | "delegate" = "message",
  ): Promise<Retarget> {
    try {
      let agentId = asked.agent ? this.resolveAgent(asked.agent) : thread.agentId;
      this.host.checkAgent(agentId);
      let picked: string | undefined;
      if (asked.model && asked.agent) picked = this.modelAsked(agentId, asked.model);
      else if (asked.model) {
        try {
          picked = this.modelAsked(agentId, asked.model);
        } catch (error) {
          const offering = this.host.catalog
            .list()
            .filter(
              (a) =>
                a.available &&
                a.id !== agentId &&
                !!a.models &&
                !!modelNamed(workers(a.models), asked.model!),
            );
          if (offering.length !== 1) {
            if (offering.length > 1)
              throw new Error(
                `Plusieurs agents proposent « ${asked.model} » (${offering.map((a) => a.id).join(", ")}) : donne aussi agent (list_agents).`,
              );
            throw error;
          }
          agentId = offering[0]!.id;
          picked = this.modelAsked(agentId, asked.model);
        }
      } else if (agentId === thread.agentId) picked = thread.model;
      // Use the advertised default explicitly, including on a parked session.
      else if (context === "message") picked = this.host.catalog.defaultModel(agentId);
      // Never an orchestrator: the thread goes on doing the work.
      const model = this.workerModel(agentId, picked);
      const effectiveModel = model ?? this.host.catalog.defaultModel(agentId);
      if (
        asked.effort &&
        effectiveModel &&
        this.host.catalog.needsModelProbe(agentId, effectiveModel)
      ) {
        await this.host.catalog.probeModel(agentId, effectiveModel, projectPath, signal);
        stillActive();
      }
      const effort = asked.effort ? this.effortAsked(agentId, model, asked.effort) : undefined;
      return { agentId, model, ...(effort ? { effort } : {}) };
    } catch (error) {
      // The same checks as open_thread, said for a thread that stays as it is or a step not sent.
      const message = error instanceof Error ? error.message : String(error);
      const withoutEffort =
        context === "delegate"
          ? " : tu peux confier l'étape sans effort précisé"
          : " : le fil peut continuer sans effort précisé";
      const withoutOpen =
        context === "delegate" ? "sans confier cette étape" : "sans changer ce fil";
      throw new Error(
        message
          .replace(" : il peut l'ouvrir sans effort précisé", withoutEffort)
          .replaceAll("sans ouvrir le fil", withoutOpen),
        { cause: error },
      );
    }
  }

  /** Whether assigning `thread` to `(agentId, model)` preserves verifier/analyzer family separation. */
  allowsModel(thread: Thread, agentId: string, model?: string): boolean {
    try {
      this.checkReassignment(thread, { agentId, model });
      return true;
    } catch {
      return false;
    }
  }

  private checkReassignment(thread: Thread, to: Pick<Retarget, "agentId" | "model">): void {
    if (thread.verifies) {
      const verified = this.store.getThread(thread.verifies);
      if (verified) this.checkVerifier(verified, to.agentId, to.model);
    }
    for (const verifier of this.store.verifiersOf(thread)) {
      this.checkVerifier(to, verifier.agentId, verifier.model);
    }
  }

  private checkVerifier(
    liveChecked: Pick<Thread, "agentId" | "model"> | undefined,
    agentId: string,
    model?: string,
  ): void {
    if (!liveChecked) throw new Error("Le fil à vérifier n'existe plus.");
    const agents = this.host.catalog.list();
    const resolved = (agent: string, asked: string | undefined) =>
      asked ?? this.host.catalog.defaultModel(agent);
    const family = (agent: string, asked: string | undefined) => {
      const id = resolved(agent, asked);
      const name = id
        ? agents.find((a) => a.id === agent)?.models?.find((m) => m.id === id)?.name
        : undefined;
      return modelFamily(agent, id, name);
    };
    const sameFamily = family(agentId, model) === family(liveChecked.agentId, liveChecked.model);
    // On a multi-model agent whose effective default model is still unknown, reusing the
    // same agent cannot guarantee a different model family: fail closed.
    const unknownSameAgent =
      agentId === liveChecked.agentId &&
      (!resolved(agentId, model) || !resolved(liveChecked.agentId, liveChecked.model));
    if (sameFamily || unknownSameAgent) {
      throw new Error(
        `Le fil vérifié tourne sur ${liveChecked.model ?? liveChecked.agentId} : un vérificateur doit être d'une autre famille de modèles (par exemple Claude pour vérifier Gemini, et inversement). Choisis agent et model avec list_agents.`,
      );
    }
  }

  /**
   * Puts the thread on `to` between two turns: another agent takes it over with its
   * conversation, then the model, then the effort. A thread still in line starts on it.
   */
  private async putOn(thread: Thread, to: Retarget): Promise<void> {
    const otherAgent = to.agentId !== thread.agentId;
    const effort = to.effort ? { [to.effort.setting.id]: to.effort.choice.id } : {};
    if (thread.held) {
      const settings = otherAgent
        ? await this.planCarried(thread, to.agentId, to.model)
        : thread.settings;
      if (!this.host.requireThread(thread.id).held) {
        throw new Error("Le fil vient de démarrer. Réessaie le changement à la fin de son tour.");
      }
      const kept = { ...settings, ...effort };
      this.host.updateThread(thread.id, {
        agentId: to.agentId,
        model: to.model,
        settings: Object.keys(kept).length ? kept : undefined,
        ...(otherAgent ? { pendingPlan: settings ? (true as const) : undefined } : {}),
        settingsApplied: to.effort ? false : undefined,
      });
      return;
    }
    if (otherAgent) {
      await this.host.switchAgent(
        thread.id,
        to.agentId,
        true,
        to.model,
        to.effort ? effort : undefined,
      );
    } else if (to.model && to.model !== thread.model) {
      await this.host.setModel(
        thread.id,
        to.model,
        to.effort ? { id: to.effort.setting.id, value: to.effort.choice.id } : undefined,
      );
    } else if (to.effort)
      await this.host.setSetting(thread.id, to.effort.setting.id, to.effort.choice.id);
    // The user's own choice, through the coordinator: no quota fallback to come back from.
    if (otherAgent || (to.model && to.model !== thread.model)) this.host.dropRelief(thread.id);
  }

  /**
   * The settings a thread takes to another agent: its plan mode, when it is in it. A thread in
   * plan mode never goes, without the user, to an agent that has none: the error says so.
   */
  private async planCarried(
    thread: Thread,
    agentId: string,
    model?: string,
  ): Promise<Record<string, string> | undefined> {
    const carry = await this.host.planCarryTo(thread, agentId, model);
    if (carry.kind === "lost" || carry.kind === "unknown") {
      const name = this.host.catalog.list().find((a) => a.id === agentId)?.name ?? agentId;
      throw planLostError(name, carry.kind === "unknown");
    }
    return carry.kind === "carry" ? carry.settings : undefined;
  }

  /**
   * The thread's reasoning effort, by its level's name, and whether its agent really runs on
   * it: once started, the thread keeps the values the agent itself reports.
   */
  private effortShown(t: Thread): { effort?: string; effort_applied?: boolean } {
    const effort = effortOfValues(this.host.catalog.settingsFor(t.agentId, t.model), t.settings);
    if (!effort) return {};
    const applied =
      t.settingsApplied !== undefined
        ? !t.held && t.settingsApplied
        : !t.held && this.store.getSessionId(t.id) !== null;
    return { effort, effort_applied: applied };
  }

  /** Result for an already-open thread, noting when the caller asked for a different effort. */
  private alreadyOpenResult(existing: Thread, askedEffort: string | undefined) {
    const opened = this.threadForCoordinator(existing);
    if (!askedEffort) return { already_open: true, opened };
    const settings = this.host.catalog.settingsFor(existing.agentId, existing.model);
    const setting = settings.find((s) => s.kind === "effort");
    const currentId =
      setting && existing.settings && Object.hasOwn(existing.settings, setting.id)
        ? existing.settings[setting.id]
        : undefined;
    let sameEffort = false;
    if (setting && currentId !== undefined) {
      try {
        sameEffort =
          pickEffort(settings, askedEffort, this.speaker(existing), true).choice.id === currentId;
      } catch {
        sameEffort = false;
      }
    }
    if (sameEffort) return { already_open: true, opened };
    const currentLabel = !opened.effort
      ? "n'a pas d'effort fixé"
      : opened.effort_applied
        ? `tourne sur l'effort « ${opened.effort} »`
        : `est réglé sur l'effort « ${opened.effort} », que son agent n'a pas encore confirmé`;
    return {
      already_open: true,
      opened,
      note: `Ce fil existait déjà et ${currentLabel}, pas « ${askedEffort} » demandé.`,
    };
  }

  /** What a bridge caller is shown of a thread: its real state, nothing made up. */
  private threadForCoordinator(
    t: Thread,
    all = this.store.listThreads(),
    currentThreadId?: string,
  ) {
    // A review shows what its reviewers wait for, as the project's page does.
    const members = all.filter((m) => m.parentId === t.id);
    const asking = [t, ...members].some((m) => m.status === "waiting");
    return {
      id: t.id,
      title: t.title,
      ...(currentThreadId && t.id === currentThreadId ? { current: true } : {}),
      state: t.held
        ? "en file"
        : { waiting: "en attente", running: "en cours", idle: "inactif", resolved: "résolu" }[
            threadGroup(t, members)
          ],
      agent: t.agentId,
      ...(t.model ? { model: t.model } : {}),
      agent_name: this.speaker(t),
      ...this.effortShown(t),
      ...(t.quota
        ? {
            quota:
              t.quota.state === "wait"
                ? {
                    state: "wait",
                    note: "Le fil attend son quota et reprendra automatiquement.",
                    until: t.quota.until,
                  }
                : {
                    state: "relief",
                    note: "Modèle de secours actif",
                    from: t.quota.from,
                    to: t.quota.to,
                    back: t.quota.back,
                  },
          }
        : {}),
      ...(asking ? { waits_on: "une réponse de l'utilisateur" } : {}),
      ...(t.error ? { error: t.error } : {}),
      ...(t.pr
        ? {
            pull_request: {
              number: t.pr.number,
              url: t.pr.url,
              state: t.pr.state,
              checks: t.pr.checks,
              ...(t.pr.conflicts ? { conflicts: true } : {}),
            },
          }
        : {}),
      ...(t.workspace?.base ? { branch: t.workspace.branch } : {}),
      ...(t.summary ? { last_said: t.summary } : {}),
      ...(t.plan?.entries.length
        ? { plan: t.plan.entries.map((e) => ({ title: e.content, status: e.status })) }
        : {}),
      ...(t.queue?.length ? { queued_messages: t.queue.length } : {}),
      updated: new Date(t.updatedAt).toISOString(),
    };
  }

  /**
   * One tool call from a thread's or coordinator's bridge. The token fixes both its project
   * and its role: another project, a review's reviewer, a coordinator, or any tool outside
   * the thread's role is never reached. A lock changes nothing here: the project's agents
   * keep working behind it, and what they read stays in threads the lock hides.
   */
  async coordinatorCall(
    token: string,
    tool: string,
    args: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const scope = this.tokens.get(token);
    const caller = scope && this.store.getThread(scope.threadId);
    if (!scope || !caller || caller.projectId !== scope.projectId) throw new CoordinatorRefused();
    const mode = this.modeOf(caller);
    if (mode !== scope.mode) throw new CoordinatorRefused();
    const allowed = toolsForBridgeMode(mode);
    if (!allowed.some((t) => t.name === tool)) {
      if (BOT_MODES.has(mode)) {
        throw new Error(
          tool === "create_bot" ||
            tool === "update_bot" ||
            tool === "write_bot_skill" ||
            tool === "audit_bot_routines" ||
            tool === "read_bot_transcripts"
            ? "Seuls Hermes et Dr EggBot peuvent faire ça."
            : BOT_TOOL_NAMES.has(tool) || tool === "publish_artifact" || tool === "inspect_video"
              ? `L'outil « ${tool} » demande l'accès MoonAgentic : l'utilisateur l'ouvre dans les réglages du bot.`
              : `Outil inconnu : ${tool}`,
        );
      }
      const coordinators = COORDINATOR_TOOLS.some((t) => t.name === tool);
      if (coordinators || THREAD_TOOLS.some((t) => t.name === tool)) {
        throw new Error(
          mode === "readonly"
            ? `L'outil « ${tool} » n'est pas autorisé en lecture seule.`
            : mode === "discussion"
              ? `L'outil « ${tool} » n'existe que dans un projet.`
              : coordinators
                ? `L'outil « ${tool} » est réservé au coordinateur.`
                : `L'outil « ${tool} » est réservé aux fils qui travaillent : ouvre un fil pour ça.`,
        );
      }
      throw new Error(`Outil inconnu : ${tool}`);
    }
    // State changes only happen while the calling thread is answering: a stray bridge does nothing.
    if (WRITES.has(tool) && !this.host.running(caller.id)) {
      throw new Error(
        mode === "coordinator"
          ? "Le coordinateur n'agit que pendant qu'il répond à l'utilisateur."
          : "Cet outil n'est utilisable que pendant une réponse en cours.",
      );
    }
    // In plan mode (`/plan`) the agent proposes and waits for the user's go: it may keep its
    // own plan, nothing else. Without this, a coordinator put in plan mode opened its threads
    // at once, its own tools passing without a question. The user's answer to the plan it
    // showed is where the coordinator acts, when that answer says go: asking them to leave
    // plan mode and say it again would be asking twice.
    if (
      WRITES.has(tool) &&
      // A thread keeps its own plan; a coordinator's update_plan changes another thread's.
      !(tool === "update_plan" && mode !== "coordinator") &&
      inPlanMode(this.host.catalog.settingsFor(caller.agentId, caller.model), caller.settings) &&
      !(mode === "coordinator" && this.host.approvePlan(caller.id))
    ) {
      throw new Error(
        mode === "coordinator"
          ? `Mode plan : n'appelle pas « ${tool} » maintenant. Présente d'abord ton plan à l'utilisateur (les fils que tu ouvrirais, avec leur agent et leurs étapes) et finis ta réponse : quand sa réponse validera ton plan, tu pourras agir, sans lui demander de quitter le mode plan.`
          : `Mode plan : n'appelle pas « ${tool} » maintenant. Présente d'abord ton plan à l'utilisateur et attends qu'il le valide.`,
      );
    }
    const coordinator = caller;
    // A call that waited (on GitHub, on the user) acts only in the turn it was made in: the
    // turn stopped meanwhile, another one, such as a wake by its threads, does not let it on.
    const turn = this.host.turnOf(caller.id);
    const sameTurn = () => this.host.running(caller.id) && this.host.turnOf(caller.id) === turn;
    /** After a wait: still this coordinator, still in the turn the call was made in. */
    const stillInTurn = () => {
      this.stillCoordinator(caller.id);
      if (signal?.aborted || !sameTurn())
        throw new Error("Le coordinateur n'agit que pendant qu'il répond à l'utilisateur.");
    };
    const input =
      typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
    const str = (key: string, max: number) => {
      const value = input[key];
      if (value === undefined || value === null || value === "") return undefined;
      if (typeof value !== "string" || value.length > max)
        throw new Error(`« ${key} » doit être un texte d'au plus ${max} caractères.`);
      return value.trim() || undefined;
    };
    const need = (key: string, max: number) => {
      const value = str(key, max);
      if (!value) throw new Error(`« ${key} » est requis.`);
      return value;
    };
    const int = (key: string, min: number, max: number) => {
      const value = input[key];
      if (value === undefined || value === null) return undefined;
      if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
        throw new Error(`« ${key} » doit être un entier entre ${min} et ${max}.`);
      }
      return value;
    };
    const num = (key: string, min: number, max: number) => {
      const value = input[key];
      if (value === undefined || value === null) return undefined;
      if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
        throw new Error(`« ${key} » doit être un nombre entre ${min} et ${max}.`);
      }
      return value;
    };
    const mine = () =>
      this.store
        .listThreads()
        .filter((t) => t.projectId === scope.projectId && !t.parentId && t.kind !== "coordinator");
    const one = () => {
      const id = need("thread_id", 200);
      const thread = mine().find((t) => t.id === id);
      if (!thread) throw new Error("Ce fil n'existe pas dans ce projet.");
      return thread;
    };
    // A bot's tools are its own: its routines, the other bots, and making bots for Hermes.
    if (BOT_TOOL_NAMES.has(tool)) return this.host.botTool(caller.id, tool, input);
    switch (tool) {
      case "publish_artifact": {
        const content = input.content;
        if (content !== undefined && content !== null && typeof content !== "string")
          throw new Error("« content » doit être un texte.");
        if (typeof content === "string" && content.length > MAX_ARTIFACT_TEXT)
          throw new Error(
            `« content » dépasse ${MAX_ARTIFACT_TEXT} caractères : écris la page dans un fichier et donne son path.`,
          );
        const file = str("path", 4096);
        const given = typeof content === "string" && content.trim() ? content : undefined;
        if (!given === !file) throw new Error("Donne soit « content », soit « path ».");
        const artifactId = str("artifact_id", 200);
        return this.host.publishArtifact(caller.id, {
          title: need("title", 120),
          ...(given ? { content: given } : {}),
          ...(file ? { path: file } : {}),
          ...(artifactId ? { artifactId } : {}),
        });
      }
      case "inspect_video": {
        if (!this.host.inspectVideo) {
          throw new Error("L'inspection vidéo n'est pas disponible sur ce serveur.");
        }
        const videoId = need("video_id", 200);
        const atSec = num("at_sec", 0, 86_400);
        const fromSec = num("from_sec", 0, 86_400);
        const toSec = num("to_sec", 0, 86_400);
        const count = int("count", 1, 6);
        return this.host.inspectVideo(caller.id, {
          videoId,
          ...(atSec !== undefined ? { atSec } : {}),
          ...(fromSec !== undefined ? { fromSec } : {}),
          ...(toSec !== undefined ? { toSec } : {}),
          ...(count !== undefined ? { count } : {}),
        });
      }
      case "open_pull_request": {
        const body = str("body", 60_000);
        const message = str("commit_message", 2_000);
        return this.host.openPullRequest(
          caller.id,
          {
            title: need("title", 300),
            ...(body ? { body } : {}),
            ...(message ? { message } : {}),
          },
          signal,
        );
      }
      case "list_issues":
        return this.host.listIssues(caller.id, str("query", 200));
      case "open_issue": {
        const body = str("body", 60_000);
        const raw = input.labels;
        if (raw !== undefined && raw !== null && !Array.isArray(raw))
          throw new Error("« labels » doit être une liste de textes.");
        const labels = [
          ...new Set(
            (raw ?? []).map((label) => {
              if (typeof label !== "string" || !label.trim() || label.length > 50)
                throw new Error("Chaque étiquette est un texte d'au plus 50 caractères.");
              return label.trim();
            }),
          ),
        ];
        if (labels.length > MAX_ISSUE_LABELS)
          throw new Error(`« labels » a au plus ${MAX_ISSUE_LABELS} étiquettes.`);
        return this.host.openIssue(
          caller.id,
          {
            title: need("title", 256),
            ...(body ? { body } : {}),
            ...(labels.length ? { labels } : {}),
          },
          signal,
        );
      }
      case "list_agents":
        return this.host.catalog
          .list()
          .filter((a) => a.available)
          .map((a) => {
            const levels = (model?: string) => effortLevels(agentSettingsFor(a, model));
            return {
              id: a.id,
              name: a.name,
              ...(a.models === undefined
                ? {
                    models: "pas encore connus : l'agent doit avoir démarré une fois",
                    ...(levels().length ? { efforts: levels() } : {}),
                  }
                : a.models.length
                  ? {
                      // Never an orchestrator to hand work to: a thread does the work.
                      models: workers(a.models).map((m) => {
                        // The rule of `needsModelProbe`: what open_thread would verify first.
                        const observed =
                          a.models!.length <= 1 || Object.hasOwn(a.modelSettings ?? {}, m.id);
                        const efforts = observed ? levels(m.id) : undefined;
                        return {
                          id: m.id,
                          name: m.name,
                          ...(m.id === a.defaultModel ? { default: true } : {}),
                          ...(!observed
                            ? {
                                efforts:
                                  "pas encore observés pour ce modèle (vérifiés par open_thread)",
                              }
                            : efforts?.length
                              ? { efforts }
                              : {}),
                        };
                      }),
                    }
                  : {
                      models: [],
                      ...(levels().length ? { efforts: levels() } : {}),
                    }),
            };
          });
      case "list_threads": {
        const all = this.store.listThreads();
        return mine().map((t) => this.threadForCoordinator(t, all, scope.threadId));
      }
      case "search_threads": {
        const query = need("query", 200);
        const limit = int("limit", 1, SEARCH_MAX_LIMIT) ?? SEARCH_DEFAULT_LIMIT;
        const includeCurrent = input.include_current === true;
        if (input.include_current !== undefined && typeof input.include_current !== "boolean") {
          throw new Error("« include_current » doit être un booléen.");
        }
        const excludeId = includeCurrent ? undefined : scope.threadId;
        const all = this.store.listThreads();
        const threads = mine().filter((t) => !excludeId || t.id !== excludeId);
        const byId = new Map(threads.map((t) => [t.id, t]));
        const grouped = new Map<
          string,
          { thread: Thread; matches: { from: "utilisateur" | "agent"; snippet: string }[] }
        >();
        // The store gives each thread its own few matches: a thread that names the words
        // often takes no other thread's place.
        for (const hit of this.store.searchProjectItems(
          scope.projectId,
          query,
          limit,
          SEARCH_SNIPPETS_PER_THREAD,
          excludeId,
        )) {
          const thread = byId.get(hit.threadId);
          if (!thread) continue;
          let entry = grouped.get(thread.id);
          if (!entry) {
            if (grouped.size >= limit) continue;
            entry = { thread, matches: [] };
            grouped.set(thread.id, entry);
          }
          if (entry.matches.length < SEARCH_SNIPPETS_PER_THREAD) {
            entry.matches.push({
              from: hit.kind === "agent" ? "agent" : "utilisateur",
              snippet: hit.snippet,
            });
          }
        }
        if (grouped.size < limit) {
          const terms = [...new Set(fold(query).trim().split(/\s+/).filter(Boolean))].slice(0, 6);
          const byRecent = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
          for (const thread of byRecent) {
            if (grouped.size >= limit) break;
            if (grouped.has(thread.id)) continue;
            const hay = fold(`${thread.title} ${thread.summary ?? ""}`);
            if (terms.length && terms.every((term) => hay.includes(term))) {
              grouped.set(thread.id, { thread, matches: [] });
            }
          }
        }
        return [...grouped.values()].map(({ thread, matches }) => {
          const info = this.threadForCoordinator(thread, all, scope.threadId);
          return {
            thread_id: thread.id,
            title: info.title,
            state: info.state,
            ...(info.current ? { current: true } : {}),
            ...(info.branch ? { branch: info.branch } : {}),
            updated: info.updated,
            matches,
          };
        });
      }
      case "read_thread": {
        const thread = one();
        const limit = int("limit", 1, MAX_READ_MESSAGES) ?? READ_MESSAGES;
        const offset = int("offset", 0, 100_000);
        const allMessages = this.host.items(thread.id).flatMap((i) =>
          (i.kind === "user" && !i.byTeam) || i.kind === "agent"
            ? [
                {
                  from: i.kind === "agent" ? "agent" : i.from ? "coordinateur" : "utilisateur",
                  text: i.text.length > READ_CLIP ? `${i.text.slice(0, READ_CLIP)}…` : i.text,
                },
              ]
            : [],
        );
        const start =
          offset !== undefined
            ? Math.min(offset, allMessages.length)
            : Math.max(0, allMessages.length - limit);
        const end = Math.min(allMessages.length, start + limit);
        const messages = allMessages.slice(start, end);
        const group = new Set([
          thread.id,
          ...this.store
            .listThreads()
            .filter((m) => m.parentId === thread.id)
            .map((m) => m.id),
        ]);
        const asks = this.host
          .pendingRequests()
          .filter((r) => group.has(r.threadId))
          .map((r) => r.title);
        return {
          ...this.threadForCoordinator(thread, undefined, scope.threadId),
          ...(asks.length ? { asks_permission_for: asks } : {}),
          total_messages: allMessages.length,
          ...(start > 0 || end < allMessages.length ? { showing_from: start } : {}),
          last_messages: messages,
        };
      }
      case "read_memory": {
        const record = this.store.getProjectMemory(scope.projectId);
        const everywhere = this.host.globalMemory();
        this.host.memoryRead(
          [...(everywhere ? [MEMORY_GLOBAL] : []), ...(record.text ? [scope.projectId] : [])],
          caller.id,
        );
        const common = everywhere ? { memory_for_every_project: everywhere } : {};
        return record.text
          ? {
              ...common,
              memory: record.text,
              ...(record.updatedAt ? { updated: new Date(record.updatedAt).toISOString() } : {}),
              bytes: utf8Bytes(record.text),
              max_bytes: MAX_PROJECT_MEMORY,
            }
          : {
              ...common,
              memory: "",
              empty: true,
              bytes: 0,
              max_bytes: MAX_PROJECT_MEMORY,
            };
      }
      case "update_plan": {
        // The coordinator keeps the plan of a thread of its project, a thread its own.
        const target = mode === "coordinator" ? one() : caller;
        const steps = planInput(input.steps, false);
        if (steps.filter((s) => s.status === "in_progress").length > 1)
          throw new Error("Une seule étape peut être in_progress à la fois.");
        // Each turn keeps its own plan in the conversation, a card where it was left: a turn
        // goes on with its own, or with the plan not over yet; a plan over starts afresh.
        const now = Date.now();
        const turn = this.host.turnOf(target.id);
        const ongoing = target.plan?.entries.some((e) => e.status !== "completed");
        // Its card is its own, apart from the one the agent's own plan has in the same turn.
        // Between turns, a plan not over goes on in its card; one over keeps its card.
        const id = turn
          ? `plan:tool:${turn}`
          : ongoing && target.plan?.from === "tool" && target.plan.item
            ? target.plan.item
            : `plan:tool:${randomUUID()}`;
        const before = this.host.items(target.id).find((i) => i.id === id);
        const base =
          before?.kind === "plan" ? before.entries : ongoing ? target.plan?.entries : undefined;
        const entries = mergePlan(base, steps, now);
        this.host.putItem(target.id, {
          id,
          kind: "plan",
          entries,
          at: before?.at ?? now,
          from: "tool",
        });
        this.host.updateThread(target.id, { plan: { entries, from: "tool", item: id } });
        return {
          saved: true,
          done: entries.filter((e) => e.status === "completed").length,
          steps: entries.length,
        };
      }
      case "save_memory": {
        const saveMode = str("mode", 20) ?? "append";
        if (!(MEMORY_MODES as readonly string[]).includes(saveMode)) {
          throw new Error(`« mode » doit être l'un de : ${MEMORY_MODES.join(", ")}.`);
        }
        const raw = input.content;
        if (typeof raw !== "string") throw new Error("« content » doit être un texte.");
        const normalized = raw.replace(/\r\n/g, "\n").trim();
        if (saveMode === "append" && !normalized) {
          throw new Error("« content » est requis en mode append.");
        }
        const written = () => {
          const current = this.store.getProjectMemory(scope.projectId).text;
          const next =
            saveMode === "replace"
              ? normalized
              : current
                ? `${current}\n${normalized}`
                : normalized;
          if (utf8Bytes(next) > MAX_PROJECT_MEMORY) {
            throw new Error(
              `La mémoire du projet dépasserait ${MAX_PROJECT_MEMORY} octets : lis-la avec read_memory puis condense-la avec mode « replace ».`,
            );
          }
          return next;
        };
        // What cannot be saved is refused before the user is asked anything.
        written();
        // Outside full access the user agrees to what is written. Asked here rather than left
        // to the agent, which may call its tools without asking first; the coordinator acts
        // on its own, as for its other tools.
        if (mode !== "coordinator" && caller.permissionMode !== "full") {
          const agreed = await this.host.confirmMemoryWrite(
            caller.id,
            normalized,
            saveMode === "replace",
            signal,
          );
          if (!agreed) {
            throw new Error("L'utilisateur a refusé d'enregistrer dans la mémoire du projet.");
          }
        }
        // The memory may have changed while the user was deciding.
        const before = this.store.getProjectMemory(scope.projectId).text;
        const saved = this.store.setProjectMemory(scope.projectId, written());
        this.host.memoryWritten(scope.projectId, caller.id, before, saved.text);
        return {
          saved: true,
          empty: !saved.text,
          bytes: utf8Bytes(saved.text),
          max_bytes: MAX_PROJECT_MEMORY,
        };
      }
      case "open_thread": {
        // A thread opens the part of its work that needs another pull request or another
        // model next to itself: the new thread is the project's coordinator's, which follows
        // it as it follows those it opened, and the user sees it in both places.
        const fromThread = mode === "thread";
        const lead = fromThread ? this.coordinatorOfProject(scope.projectId) : coordinator;
        // What changes whose branch a thread works on, or checks another's findings, stays
        // the coordinator's: the schema of a thread leaves it out, and so does its call.
        if (fromThread) {
          const given = ["pull_request", "verifies", "separate"].filter(
            (key) => input[key] !== undefined && input[key] !== null,
          );
          if (given.length)
            throw new Error(
              `${given.map((key) => `« ${key} »`).join(", ")} : seul le coordinateur peut le donner. Ouvre le fil sans.`,
            );
        }
        const openedSoFar = () => {
          if (!fromThread) return this.openedThisTurn.get(lead.id) ?? 0;
          const counted = this.openedByThread.get(caller.id);
          return counted && counted.turn === turn ? counted.count : 0;
        };
        const taskKey = need("task_key", 80).toLowerCase();
        const title = need("title", 120);
        const brief = need("brief", 20_000);
        const kind = str("kind", 40);
        if (kind && !(THREAD_KINDS as readonly string[]).includes(kind))
          throw new Error(`« kind » doit être l'un de : ${THREAD_KINDS.join(", ")}.`);
        const steps =
          input.steps === undefined || input.steps === null ? [] : planInput(input.steps, true);
        const askedEffort = str("effort", 40);
        // A thread that checks another's findings: it runs a model of another family.
        const verifiesId = str("verifies", 100);
        const checked = verifiesId ? mine().find((t) => t.id === verifiesId) : undefined;
        if (verifiesId && !checked)
          throw new Error(
            "« verifies » doit être l'id d'un fil de ce projet (list_threads) : celui dont les constats sont vérifiés.",
          );
        // A retry, or the same subject asked twice: the thread already open, not a second one.
        // One whose brief never went (refused as it was opened) goes first: the retry opens it
        // whole rather than answer « already open » for a thread that has nothing to do.
        const openOn = (coordinatorId: string) => {
          const found = mine().find(
            (t) => t.openedBy === coordinatorId && t.taskKey === taskKey && !t.archived,
          );
          return found && this.host.dropHalfOpened(found.id) ? undefined : found;
        };
        const known = openOn(lead.id);
        if (known) return this.alreadyOpenResult(known, askedEffort);
        // A request about a pull request that one of the project's threads carries (check it,
        // review it, fix its CI) goes to that thread, which knows it, not to a second one.
        // A thread names its own PR in what it hands over: never a reason to send it back.
        if (
          !fromThread &&
          input.separate !== true &&
          !verifiesId &&
          input.pull_request === undefined
        ) {
          const named = pullRequestsNamed(`${title}\n${brief}`);
          const owner = mine().find(
            (t) =>
              !t.archived &&
              (t.pr?.state === "open" || t.pr?.state === "draft") &&
              named.includes(t.pr.number),
          );
          if (owner) {
            return {
              ...this.alreadyOpenResult(owner, askedEffort),
              pull_request_thread: `La PR #${owner.pr!.number} est celle du fil « ${owner.title} » : envoie-lui cette demande avec message_thread (avec agent, model ou effort si un autre modèle est demandé), il connaît déjà son code. Seulement si l'utilisateur veut un fil à part, rappelle open_thread avec separate: true.`,
            };
          }
        }
        const opened = openedSoFar();
        if (opened >= MAX_OPENED_PER_TURN)
          throw new Error(
            `Tu as déjà ouvert ${opened} fils pour ce message : demande à l'utilisateur avant d'en ouvrir d'autres.`,
          );
        let activeCoordinator = lead;
        // Asked for nothing else, the new thread runs on the agent and model of who opened it.
        const opener = fromThread ? caller : lead;
        // Asked by name, else where the settings send this kind of work, else where they
        // send any work, else its own agent.
        const routing = this.coordinatorSettings();
        const route = routeFor(
          routing,
          scope.projectId,
          kind as WorkKind | undefined,
          this.host.catalog.list(),
        );
        const askedRaw = str("agent", 200);
        const asked = askedRaw ? this.resolveAgent(askedRaw) : undefined;
        const agentId = asked ?? route?.agentId ?? opener.agentId;
        // Validate the agent before reading its models or effort so unknown or uninstalled
        // agents fail with their real reason rather than "pas encore connus".
        this.host.checkAgent(agentId);
        const inherited = asked ? asked === opener.agentId : !route;
        const askedModel = str("model", 200);
        const picked =
          (askedModel && this.modelAsked(agentId, askedModel)) ??
          (inherited ? opener.model : asked ? undefined : route?.model);
        // Never an orchestrator, whoever picked it (the coordinator, a route, the agent's last
        // model): it hands work out rather than doing it, and a thread is where work is done.
        const model = this.workerModel(agentId, picked);
        const defaultModel = this.host.catalog.defaultModel(agentId);
        // The route's settings come with its agent and model, whether the default was named or omitted.
        // The model the thread really gets counts too: an orchestrator picked (the
        // coordinator's own, say) gives way to the agent's default, which may be the route's.
        const onRoute = (m: string | undefined) =>
          (route?.model ?? defaultModel) === (m ?? defaultModel);
        const routed =
          route?.settings && route.agentId === agentId && (onRoute(picked) || onRoute(model))
            ? route.settings
            : undefined;
        // Probe unobserved per-model settings on demand so multi-model agents never borrow
        // another model's effort choices (e.g. sonnet vs opus/haiku).
        const effectiveModel = model ?? defaultModel;
        if (
          askedEffort &&
          effectiveModel &&
          this.host.catalog.needsModelProbe(agentId, effectiveModel)
        ) {
          await this.host.catalog.probeModel(
            agentId,
            effectiveModel,
            this.store.getProject(scope.projectId)?.path,
            signal,
          );
          if (signal?.aborted || !sameTurn()) {
            throw new Error("Le coordinateur n'agit que pendant qu'il répond à l'utilisateur.");
          }
          this.stillCoordinator(activeCoordinator.id);
          activeCoordinator = this.store.getThread(activeCoordinator.id)!;
          const knownAfterProbe = openOn(activeCoordinator.id);
          if (knownAfterProbe) return this.alreadyOpenResult(knownAfterProbe, askedEffort);
        }
        // An effort asked for is the agent's level of that name, or no thread at all.
        const effort = askedEffort && this.effortAsked(agentId, model, askedEffort);
        const settings = effort ? { ...routed, [effort.setting.id]: effort.choice.id } : routed;
        if (checked) this.checkVerifier(this.store.getThread(checked.id), agentId, model);
        // Checked last, once nothing else refuses the thread: it asks GitHub.
        // A pull request opened elsewhere: the thread works on its branch. One already on it
        // is given back, for message_thread.
        let prRef: string | undefined;
        if (typeof input.pull_request === "number") {
          if (
            !Number.isInteger(input.pull_request) ||
            input.pull_request < 1 ||
            input.pull_request > 999_999_999
          ) {
            throw new Error(
              "« pull_request » doit être un numéro de PR valide, son adresse ou sa branche.",
            );
          }
          prRef = String(input.pull_request);
        } else {
          prRef = str("pull_request", 300);
        }
        let pullRequest: PullRequestInfo | undefined;
        if (prRef) {
          pullRequest = await this.host.pullRequestToTakeOver(scope.projectId, prRef);
          // Re-check turn state, coordinator status, and deduplication after awaiting GitHub:
          // the turn may have been cancelled or a parallel open_thread call may have finished.
          if (signal?.aborted || !sameTurn()) {
            throw new Error("Le coordinateur n'agit que pendant qu'il répond à l'utilisateur.");
          }
          this.stillCoordinator(activeCoordinator.id);
          activeCoordinator = this.store.getThread(activeCoordinator.id)!;
          const knownNow = openOn(activeCoordinator.id);
          if (knownNow) return this.alreadyOpenResult(knownNow, askedEffort);
          const on = this.host.threadOnPullRequest(scope.projectId, pullRequest.branch!);
          const own = on && mine().find((t) => t.id === on.id);
          if (own) return this.alreadyOpenResult(own, askedEffort);
        }
        // Re-read the per-turn counter after any async wait so concurrent calls respect the cap.
        const openedNow = openedSoFar();
        if (openedNow >= MAX_OPENED_PER_TURN)
          throw new Error(
            `Tu as déjà ouvert ${openedNow} fils pour ce message : demande à l'utilisateur avant d'en ouvrir d'autres.`,
          );
        const id = this.host.createThread({
          projectId: scope.projectId,
          agentId,
          model,
          ...(settings ? { settings } : {}),
          // A task of the Planner carries the access the user chose for it.
          permissionMode: fromThread
            ? caller.permissionMode
            : (this.host.plannerAccess(activeCoordinator.id) ?? activeCoordinator.permissionMode),
          isolated: true,
          ...(pullRequest ? { pullRequest } : {}),
          title,
          text: fromThread
            ? withOrigin(
                `${openedFrom(caller.title)}\n\n${brief}`,
                this.askedSince(caller.id) ?? originOf(this.store.listItems(caller.id)),
                kind,
                !!checked,
              )
            : withOrigin(brief, this.askedSince(activeCoordinator.id), kind, !!checked),
          openedBy: activeCoordinator.id,
          taskKey,
          ...(checked ? { verifies: checked.id } : {}),
          ...(kind ? { work: kind as WorkKind } : {}),
          // Its plan is there before its agent starts: the agent keeps it from then on.
          ...(steps.length
            ? { plan: { entries: mergePlan(undefined, steps, Date.now()), from: "tool" as const } }
            : {}),
          // Past what it may run at once, the thread waits in line, in plain sight.
          held: this.atWork(activeCoordinator.id) >= this.parallel(),
        });
        if (fromThread) this.openedByThread.set(caller.id, { turn, count: openedNow + 1 });
        else this.openedThisTurn.set(activeCoordinator.id, openedNow + 1);
        console.log(
          openedLine({
            threadId: id,
            coordinator: fromThread
              ? `le fil ${caller.id} (${caller.agentId} · ${caller.model ?? "modèle par défaut"}), pour le coordinateur ${lead.id}`
              : `le coordinateur ${coordinator.id} (${coordinator.agentId} · ${coordinator.model ?? "modèle par défaut"})`,
            kind,
            agentId,
            agentFrom: asked
              ? "demandé par le coordinateur"
              : route
                ? routeOrigin(routing, scope.projectId, kind, this.host.catalog.list())
                : fromThread
                  ? "agent du fil qui l'ouvre"
                  : "agent du coordinateur",
            askedModel,
            picked,
            modelFrom: askedModel
              ? "demandé par le coordinateur"
              : inherited
                ? "modèle du coordinateur"
                : asked
                  ? "aucun"
                  : "réglage",
            model,
            defaultModel: this.host.catalog.defaultModel(agentId),
            effort: effort ? effort.choice.id : undefined,
          }),
        );
        for (const shownIn of fromThread ? [caller.id, lead.id] : [coordinator.id])
          this.host.putItem(shownIn, {
            id: `opened:${id}`,
            kind: "opened",
            threadId: id,
            title: this.host.requireThread(id).title,
            ...(fromThread && shownIn === lead.id ? { byThread: true as const } : {}),
            at: Date.now(),
          });
        if (!fromThread) this.host.plannerOpened(activeCoordinator.id, id);
        const made = this.host.requireThread(id);
        return {
          opened: this.threadForCoordinator(made),
          // The user already sees its row under the answer: the answer need not say it again.
          shown:
            "Sa ligne (titre, agent, état) est déjà affichée à l'utilisateur : ne la répète pas.",
          ...(made.held
            ? { in_line: `Il démarre dès qu'un des ${this.parallel()} fils en cours se termine.` }
            : {}),
        };
      }
      case "delegate_step": {
        const task = need("task", 20_000);
        const stepWords = str("step", PLAN_STEP_MAX * 2);
        let now = this.store.getThread(caller.id)!;
        const helping = now.helper ? this.store.getThread(now.helper) : undefined;
        if (helping && !helping.archived)
          throw new Error(
            "Un autre agent fait déjà une étape de ce fil : attends son rapport avant d'en confier une autre.",
          );
        // Validate an explicit step name up front so typos fail before any async model probe.
        const wanted = stepWords && plainLabel(stepWords);
        if (wanted && !(now.plan?.entries ?? []).some((e) => e.content === wanted))
          throw new Error(
            `Ton plan n'a pas d'étape « ${wanted} » : donne ses mots exacts, ou mets-la d'abord dans ton plan avec update_plan.`,
          );
        const stillWorking = () => {
          if (signal?.aborted || !sameTurn())
            throw new Error("Cet outil n'est utilisable que pendant une réponse en cours.");
        };
        const to = await this.retarget(
          now,
          {
            agent: str("agent", 200),
            model: str("model", 200),
            effort: str("effort", 40),
          },
          this.store.getProject(scope.projectId)?.path,
          signal,
          stillWorking,
          "delegate",
        );
        // Refresh parent state after any async model probe so concurrent helpers or archives cannot race.
        now = this.store.getThread(caller.id)!;
        if (!now || now.archived)
          throw new Error("Ce fil est résolu : l'utilisateur doit le rouvrir.");
        const helpingAfter = now.helper ? this.store.getThread(now.helper) : undefined;
        if (helpingAfter && !helpingAfter.archived)
          throw new Error(
            "Un autre agent fait déjà une étape de ce fil : attends son rapport avant d'en confier une autre.",
          );
        const { agentId, model, effort } = to;
        const by = this.speakerOf(agentId, model);
        // The step it takes: the one named, else the one at work.
        const entries = now.plan?.entries ?? [];
        let at = wanted ? entries.findIndex((e) => e.content === wanted) : -1;
        if (at < 0 && !wanted) at = entries.findIndex((e) => e.status === "in_progress");
        if (wanted && at < 0)
          throw new Error(
            `Ton plan n'a pas d'étape « ${wanted} » : donne ses mots exacts, ou mets-la d'abord dans ton plan avec update_plan.`,
          );
        const id = this.host.createThread({
          projectId: scope.projectId,
          agentId,
          model,
          ...(effort ? { settings: { [effort.setting.id]: effort.choice.id } } : {}),
          permissionMode: now.permissionMode,
          isolated: false,
          title: `${now.title} · ${by}`,
          text: `${task}${REPLY_MARK}${HELPER_GUIDE}`,
          byTeam: true,
          parentId: now.id,
          role: "helper",
          ...(now.workspace ? { worksIn: now.id } : {}),
        });
        const entriesNow = this.store.getThread(caller.id)?.plan?.entries ?? entries;
        this.host.updateThread(caller.id, {
          helper: id,
          ...(at >= 0 && entriesNow[at]
            ? {
                plan: {
                  ...now.plan!,
                  entries: entriesNow.map((e, i) =>
                    i === at
                      ? {
                          ...e,
                          by,
                          helperId: id,
                          status: "in_progress" as const,
                          startedAt: e.startedAt ?? Date.now(),
                        }
                      : e,
                  ),
                },
              }
            : {}),
        });
        return {
          started: by,
          ...(effort ? { effort: effortLabel(effort.setting, effort.choice) } : {}),
          ...(at >= 0 ? { step: entriesNow[at]!.content } : {}),
          next: "Termine ton tour maintenant, en une phrase, sans toucher aux fichiers : MoonAgentic te renverra son rapport quand il aura fini, et tu reprendras. Garde les mots de cette étape dans ton plan.",
        };
      }
      case "message_thread": {
        let thread = one();
        const asked = {
          agent: str("agent", 200),
          model: str("model", 200),
          effort: str("effort", 40),
        };
        const changing = !!(asked.agent || asked.model || asked.effort);
        const text = changing ? str("text", 20_000) : need("text", 20_000);
        const mode = str("mode", 20) ?? "queue";
        if (!(MESSAGE_MODES as readonly string[]).includes(mode))
          throw new Error(`« mode » doit être l'un de : ${MESSAGE_MODES.join(", ")}.`);
        if (thread.archived) throw new Error("Ce fil est résolu : l'utilisateur doit le rouvrir.");
        // « Dans le même fil, avec Opus en high »: the thread goes on, on that model.
        const to = changing
          ? await this.retarget(
              thread,
              asked,
              this.store.getProject(scope.projectId)?.path,
              signal,
              stillInTurn,
            )
          : undefined;
        if (to) {
          thread = this.host.requireThread(thread.id);
          if (thread.archived)
            throw new Error("Ce fil est résolu : l'utilisateur doit le rouvrir.");
          // Said before anything is cut or changed: a thread in plan mode does not go to an
          // agent that has none.
          if (to.agentId !== thread.agentId) await this.planCarried(thread, to.agentId, to.model);
        }
        if (to) this.checkReassignment(thread, to);
        const nowOn = to
          ? {
              now_on: `${this.speakerOf(to.agentId, to.model)}${
                to.effort ? ` · ${effortLabel(to.effort.setting, to.effort.choice)}` : ""
              }`,
            }
          : {};
        // In line, it has not started: the message joins its brief, and its place is kept.
        if (thread.held) {
          if (to) await this.putOn(thread, to);
          if (text) this.host.updateThread(thread.id, { held: `${thread.held}\n\n${text}` });
          return { queued_for: thread.title, delivered: "au démarrage du fil en file", ...nowOn };
        }
        // Another agent doing one of its steps: the message waits for that one's report.
        const helped = !!this.host.helping(thread.id);
        // A model changes between two turns only, and never under a step handed to another.
        if (to && helped)
          throw new Error(
            "Une étape de ce fil est confiée à un autre agent : son modèle changera après son rapport. Renvoie ce changement quand MoonAgentic te dira que le fil a fini, sans rien changer d'ici là.",
          );
        if (to && mode === "queue" && this.host.running(thread.id))
          throw new Error(
            "Ce fil travaille : son modèle ne change qu'entre deux tours. Avec mode steer, son tour est coupé, puis il repart sur ce modèle avec ton message ; sinon renvoie ce changement quand MoonAgentic te dira qu'il a fini.",
          );
        if (!to && this.host.changing(thread.id)) {
          this.host.queueMessage(thread.id, text!, "coordinator");
          return { queued_for: thread.title, delivered: "après le changement de réglage" };
        }
        if (!this.host.running(thread.id) && !helped) {
          if (to) await this.putOn(thread, to);
          if (text) this.sendFromCoordinator(thread.id, text);
          return { ...(text ? { sent_to: thread.title } : { changed: thread.title }), ...nowOn };
        }
        if (helped) {
          this.host.queueMessage(thread.id, text!, "coordinator");
          return {
            queued_for: thread.title,
            delivered: "après le rapport de l'agent qui fait une de ses étapes",
          };
        }
        if (mode === "queue") {
          // In the thread's own line, with what the user wrote: kept across a restart, and
          // the user sees it wait there.
          this.host.queueMessage(thread.id, text!, "coordinator");
          return { queued_for: thread.title, delivered: "à la fin du tour en cours" };
        }
        await this.host.cancel(thread.id);
        await this.host.whenIdle(thread.id);
        stillInTurn();
        if (to) {
          try {
            const current = this.host.requireThread(thread.id);
            this.checkReassignment(current, to);
            await this.putOn(current, to);
          } catch (error) {
            if (!text) throw error;
            this.host.queueMessage(thread.id, text, "coordinator");
            throw new Error(
              `${error instanceof Error ? error.message : String(error)} Le message est conservé sur la configuration précédente.`,
              { cause: error },
            );
          }
        }
        if (text) this.sendFromCoordinator(thread.id, text);
        return {
          ...(text ? { sent_to: thread.title } : { changed: thread.title }),
          interrupted: true,
          ...nowOn,
        };
      }
      case "resolve_thread": {
        const thread = one();
        await this.host.setArchived(thread.id, true);
        return { resolved: thread.title };
      }
      default:
        throw new Error(`Outil inconnu : ${tool}`);
    }
  }
}

/** Where a thread's agent came from in the settings, as `routeFor` found it. */
function routeOrigin(
  settings: Pick<CoordinatorSettings, "routes" | "projectRoutes" | "roles">,
  projectId: string | undefined,
  kind: string | undefined,
  agents: readonly AgentInfo[] = [],
): string {
  const own = projectId ? settings.projectRoutes?.[projectId] : undefined;
  const k = kind as WorkKind | undefined;
  if (k && own?.[k]) return `réglage du projet pour « ${kind} »`;
  if (own?.default) return "réglage du projet « Par défaut »";
  if (k) {
    const role = ROLE_OF_KIND[k];
    const pick = rolePick(settings, role, "main", agents);
    if (pick.choice) {
      return pick.byDefault
        ? `rôle « ${role} » par défaut`
        : `Réglages › Préférences, rôle « ${role} »`;
    }
  }
  return "Réglages › Préférences « Par défaut »";
}

/**
 * One line of the day's log for each thread a coordinator opens: the agent and model it got,
 * and where each came from, so a thread on an unexpected model can be traced afterwards.
 * Ids only, never a title or a brief.
 */
export function openedLine(o: {
  threadId: string;
  coordinator: string;
  kind: string | undefined;
  agentId: string;
  agentFrom: string;
  askedModel: string | undefined;
  picked: string | undefined;
  modelFrom: string;
  model: string | undefined;
  defaultModel: string | undefined;
  effort: string | undefined;
}): string {
  const model = o.model ?? `aucun, l'agent démarre sur son défaut (${o.defaultModel ?? "inconnu"})`;
  const swapped =
    o.picked && o.picked !== o.model ? ` ; orchestrateur « ${o.picked} » remplacé` : "";
  // One line whatever an agent names its models.
  return plainLabel(
    [
      `[coordinateur] fil ${o.threadId} ouvert par ${o.coordinator}`,
      `type ${o.kind ?? "aucun"}`,
      `agent ${o.agentId} (${o.agentFrom})`,
      `modèle ${model} (${o.modelFrom}${o.askedModel ? ` : « ${o.askedModel} »` : ""}${swapped})`,
      ...(o.effort ? [`effort ${o.effort}`] : []),
    ].join(" · "),
  );
}

/** The model `asked` names: the exact id, then the name as written, then only what accents tell apart. */
function modelNamed<T extends { id: string; name: string }>(models: T[], asked: string) {
  const lower = asked.toLowerCase();
  const target = fold(asked);
  return (
    models.find((m) => m.id === asked) ??
    models.find((m) => m.id.toLowerCase() === lower || m.name.trim().toLowerCase() === lower) ??
    models.find((m) => fold(m.id) === target || fold(m.name.trim()) === target)
  );
}

/** An agent's models a thread can work on: all but its orchestrators, unless it has nothing else. */
function workers<T extends { id: string; name: string }>(models: T[]): T[] {
  const kept = models.filter((m) => !isOrchestratorModel(m));
  return kept.length ? kept : models;
}

/**
 * The pull requests a text names as such: « PR #271 », « PR 271 », « pull request 271 » or
 * its address. A bare « #3 » is not one: a title like « T3 Code #3 » counts things.
 */
export function pullRequestsNamed(text: string): number[] {
  const found = new Set<number>();
  for (const m of text.matchAll(
    /\b(?:PR|pull request)\s*(?:n°\s*)?#?\s*(\d{1,9})\b|\/pull\/(\d{1,9})\b/gi,
  ))
    found.add(Number(m[1] ?? m[2]));
  return [...found];
}
