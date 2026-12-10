// What a project's coordinator or thread can do in MoonAgentic, as the MCP tools its agent
// is given. Kept apart from the server so the small bridge the agent starts loads nothing else.

/** One field of a tool's input, as JSON Schema says it. */
export interface ToolField {
  type: string;
  description?: string;
  enum?: string[];
  maxItems?: number;
  items?: ToolField | { type: "object"; properties: Record<string, ToolField>; required: string[] };
  /** The fields of an object field. */
  properties?: Record<string, ToolField>;
  required?: string[];
}

export interface CoordinatorTool {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, ToolField>;
    required?: string[];
  };
}

/**
 * What kind of thread the MCP bridge serves, enforced on both bridge and server sides. A
 * conversation outside any project (`discussion`) shares nothing: it may only publish. A bot's
 * conversation has its routines (`bot`), and with MoonAgentic among its accesses the other bots
 * (`bot-moon`); the main one, Hermes, also makes bots (`bot-main`).
 */
export type BridgeMode =
  "coordinator" | "thread" | "readonly" | "discussion" | "bot" | "bot-moon" | "bot-main";

export const BRIDGE_MODES: readonly BridgeMode[] = [
  "coordinator",
  "thread",
  "readonly",
  "discussion",
  "bot",
  "bot-moon",
  "bot-main",
];

/** The most characters of a page an agent gives as text to `publish_artifact`. */
export const MAX_ARTIFACT_TEXT = 3_000_000;

/**
 * Publishes a page, an image or a PDF for the user to look at on any of their devices, as a
 * card in the thread: what a mockup, a design or a walkthrough of code is shown with.
 */
export const PUBLISH_ARTIFACT_TOOL: CoordinatorTool = {
  name: "publish_artifact",
  description:
    "Publie un artefact que l'utilisateur ouvre d'un geste sur son téléphone, son iPad ou son ordinateur : une maquette, un design, une présentation de code, un rapport, un schéma. Il s'affiche comme une carte dans ce fil et dans « Artefacts ». Donne soit content (le texte complet d'une page HTML autonome ou d'un SVG), soit path (une page HTML, une image ou un PDF que tu as écrit dans ton dossier ; ce qui est à côté, styles, scripts et images, est chargé aussi). La page s'ouvre dans un bac à sable : JavaScript marche, mais rien ne sort sur le réseau (pas de fetch ni de formulaire) ; seuls cdnjs.cloudflare.com, cdn.jsdelivr.net, unpkg.com, cdn.tailwindcss.com, code.jquery.com et Google Fonts peuvent être chargés, si l'utilisateur les autorise. Le localStorage n'existe pas : garde l'état en mémoire. Pense au téléphone (390 px de large) et au thème sombre. Rappelé avec l'artifact_id rendu, il publie une nouvelle version du même artefact au lieu d'en créer un autre.",
  inputSchema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "Nom court de l'artefact, 2 à 5 mots (par exemple « Maquette de l'accueil »).",
      },
      content: {
        type: "string",
        description:
          "Le texte complet d'une page HTML autonome (styles et scripts dedans) ou d'un SVG. Sans path.",
      },
      path: {
        type: "string",
        description:
          "Chemin d'une page HTML, d'une image ou d'un PDF que tu as écrit, relatif à ton dossier de travail ou absolu. Sans content.",
      },
      artifact_id: {
        type: "string",
        description:
          "L'identifiant rendu par une publication précédente, pour en publier une nouvelle version.",
      },
    },
    required: ["title"],
  },
};

/**
 * Extracts high-definition frames at exact timestamps from a video attached to this thread,
 * so any agent (Claude Code, Codex, Antigravity) can inspect fine UI text or fleeting glitches.
 */
export const INSPECT_VIDEO_TOOL: CoordinatorTool = {
  name: "inspect_video",
  description:
    "Extrait en haute définition (jusqu'à 6 images) un instant ou un intervalle précis d'une vidéo jointe dans ce fil, pour lire un texte fin, voir un glitch d'UI ou analyser une animation image par image. Donne video_id (indiqué dans le message) et soit at_sec (une seconde précise), soit from_sec et to_sec (avec count de 1 à 6). Lecture seule.",
  inputSchema: {
    type: "object",
    properties: {
      video_id: {
        type: "string",
        description:
          "Identifiant de la vidéo jointe dans ce fil (video_id indiqué dans le message).",
      },
      at_sec: {
        type: "number",
        description: "Instant précis en secondes à extraire en HD (ex. 4.3). Sans from_sec/to_sec.",
      },
      from_sec: {
        type: "number",
        description: "Début de l'intervalle en secondes (ex. 3.5).",
      },
      to_sec: {
        type: "number",
        description: "Fin de l'intervalle en secondes (ex. 5.0).",
      },
      count: {
        type: "integer",
        description: "Nombre d'images à extraire sur l'intervalle (1 à 6, par défaut 4).",
      },
    },
    required: ["video_id"],
  },
};

/** The kinds of work a thread can be opened for; the agent and model follow from it later. */
export const THREAD_KINDS = [
  "question",
  "bug",
  "fonctionnalite",
  "relecture",
  "tests",
  "redaction",
] as const;

/** How a message reaches a thread whose agent is at work: after its turn, or in place of it. */
export const MESSAGE_MODES = ["queue", "steer"] as const;

/** How `save_memory` updates the project's shared memory notes. */
export const MEMORY_MODES = ["append", "replace"] as const;

/** Read-only context tools scoped to one project: safe for every thread of that project. */
export const PROJECT_READ_TOOLS: CoordinatorTool[] = [
  {
    name: "list_threads",
    description:
      "Liste les fils de ce projet avec leur état réel (en attente, en cours, inactif, résolu), leur résumé, leur branche et leur pull request.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "search_threads",
    description:
      "Cherche des mots-clés dans les titres et messages des autres fils de ce projet pour retrouver une décision, un bug ou un contexte passé.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Mots-clés à rechercher dans les fils du projet.",
        },
        limit: {
          type: "integer",
          description: "Nombre maximal de fils à renvoyer (1 à 20, par défaut 10).",
        },
        include_current: {
          type: "boolean",
          description: "Inclure aussi le fil actuel dans la recherche (faux par défaut).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "read_thread",
    description:
      "Lit un fil de ce projet : son état, son erreur éventuelle, ce qu'il attend de l'utilisateur et ses messages (les derniers par défaut, ou à partir d'un offset).",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "L'identifiant du fil." },
        offset: {
          type: "integer",
          description:
            "Position (à partir de 0) du premier message à lire depuis le début du fil. Omis : renvoie les derniers messages.",
        },
        limit: {
          type: "integer",
          description: "Nombre maximal de messages à lire (1 à 20, par défaut 8).",
        },
      },
      required: ["thread_id"],
    },
  },
  {
    name: "read_memory",
    description:
      "Lit la mémoire partagée de ce projet (notes durables communes à tous les agents, fils et branches du projet dans MoonAgentic).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_issues",
    description:
      "Liste les issues ouvertes du dépôt GitHub de ce projet (les 100 dernières), avec la connexion GitHub de MoonAgentic : numéro, titre, étiquettes, adresse. Avec query, seulement celles dont le titre contient tous ces mots. À lire avant open_issue pour ne pas ouvrir une issue qui existe déjà sous un autre titre. Lecture seule.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Mots à trouver dans le titre, facultatif.",
        },
      },
    },
  },
];

/**
 * Opens an issue on the project's GitHub repository with MoonAgentic's own GitHub sign-in:
 * what a recurring review writes down when it finds something critical.
 */
export const OPEN_ISSUE_TOOL: CoordinatorTool = {
  name: "open_issue",
  description:
    "Ouvre une issue sur le dépôt GitHub de ce projet, sans gh, avec la connexion GitHub de MoonAgentic : pour un problème que tu as trouvé et qui doit être suivi (un bug critique pendant une veille, un test qui échoue après une release), ou quand l'utilisateur demande une issue. Lis d'abord list_issues : si le problème y est déjà, n'en ouvre pas d'autre. Une issue ouverte avec le même titre est rendue au lieu d'en créer une seconde. Rend l'adresse de l'issue : écris-la en entier dans ta réponse.",
  inputSchema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "Titre de l'issue, une ligne courte qui dit le problème.",
      },
      body: {
        type: "string",
        description:
          "Description en Markdown : ce qui ne va pas, comment le reproduire, ce que tu as vu (fichier, ligne, sortie d'un test), pourquoi c'est critique.",
      },
      labels: {
        type: "array",
        items: { type: "string" },
        maxItems: 10,
        description: 'Étiquettes, facultatives, comme ["bug", "critique"].',
      },
    },
    required: ["title"],
  },
};

/** Updates the project's durable shared memory notes (visible to every agent and worktree). */
export const MEMORY_WRITE_TOOL: CoordinatorTool = {
  name: "save_memory",
  description:
    "Enregistre des notes durables dans la mémoire partagée de ce projet (visible par tous les agents, fils et branches). À réserver aux faits durables : décisions d'architecture, conventions, pièges connus, commandes validées. Jamais de secrets ni d'état temporaire d'une tâche.",
  inputSchema: {
    type: "object",
    properties: {
      content: {
        type: "string",
        description:
          "Notes concises en Markdown à ajouter (append) ou enregistrer comme mémoire complète (replace).",
      },
      mode: {
        type: "string",
        description:
          "append (par défaut) : ajoute à la suite de la mémoire existante. replace : remplace toute la mémoire (pour la condenser ou la nettoyer).",
        enum: [...MEMORY_MODES],
      },
    },
    required: ["content"],
  },
};

/** The states of a step of a thread's plan, as agents name them (ACP). */
export const PLAN_STATUSES = ["pending", "in_progress", "completed"] as const;
/** At most this many steps in a thread's plan. */
export const MAX_PLAN_STEPS = 12;

const planSteps: ToolField = {
  type: "array",
  maxItems: MAX_PLAN_STEPS,
  description:
    "Toutes les étapes, dans l'ordre, à chaque appel : la liste remplace la précédente. Une seule in_progress à la fois.",
  items: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "L'étape en quelques mots, en français, verbe en tête (Corriger le menu).",
      },
      status: {
        type: "string",
        description: "pending : pas commencée ; in_progress : en cours ; completed : faite.",
        enum: [...PLAN_STATUSES],
      },
    },
    required: ["title", "status"],
  },
};

/** A thread's agent keeps the plan shown at the top of its thread. */
export const UPDATE_PLAN_TOOL: CoordinatorTool = {
  name: "update_plan",
  description:
    "Tient le plan de ton travail, affiché en haut du fil sur l'écran de l'utilisateur. Donne-le dès le début (3 à 7 étapes courtes), puis rappelle-le avec la liste entière chaque fois qu'une étape commence ou se termine. Il ne remplace pas ta réponse.",
  inputSchema: {
    type: "object",
    properties: { steps: planSteps },
    required: ["steps"],
  },
};

/** The coordinator keeps the plan of one of the threads it opened. */
const UPDATE_THREAD_PLAN_TOOL: CoordinatorTool = {
  name: "update_plan",
  description:
    "Change le plan affiché en haut d'un fil du projet, quand l'utilisateur change ce qu'il attend de ce fil. L'agent du fil le tient à jour pendant son travail.",
  inputSchema: {
    type: "object",
    properties: {
      thread_id: { type: "string", description: "L'identifiant du fil." },
      steps: planSteps,
    },
    required: ["thread_id", "steps"],
  },
};

/**
 * Commits what the thread's agent changed, pushes the thread's branch and opens its pull
 * request, as « Envoyer » does in the Code panel: with MoonAgentic's own GitHub sign-in, so
 * the agent needs neither `gh` nor git credentials of its own.
 */
export const OPEN_PULL_REQUEST_TOOL: CoordinatorTool = {
  name: "open_pull_request",
  description:
    "Enregistre ton travail dans une pull request, sans gh ni identifiants git : commite ce qui n'est pas encore commité dans ton dossier de travail, pousse la branche de ce fil et ouvre sa pull request sur GitHub avec la connexion GitHub de MoonAgentic. À utiliser dès que l'utilisateur demande une PR, de committer ou de pousser, au lieu de le renvoyer vers le panneau Code ou de chercher gh. Si la pull request de la branche existe déjà, il y pousse seulement les nouveaux commits et rend son adresse. Rend l'adresse de la pull request : écris-la en entier dans ta réponse.",
  inputSchema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "Titre de la pull request, une ligne courte qui dit ce qui change.",
      },
      body: {
        type: "string",
        description:
          "Description de la pull request en Markdown : ce qui change, pourquoi, et ce qui a été vérifié.",
      },
      commit_message: {
        type: "string",
        description:
          "Message du commit pour ce qui n'est pas encore commité. Par défaut, le titre de la pull request.",
      },
    },
    required: ["title"],
  },
};

const LIST_AGENTS_TOOL: CoordinatorTool = {
  name: "list_agents",
  description:
    "Les agents prêts, leurs modèles et les niveaux d'effort de chaque modèle, pour donner à open_thread ou à message_thread l'agent, le modèle et l'effort que l'utilisateur demande. Lecture seule.",
  inputSchema: { type: "object", properties: {} },
};

const OPEN_THREAD_TOOL: CoordinatorTool = {
  name: "open_thread",
  description:
    "Ouvre un nouveau fil du projet, sur sa propre branche, et y envoie la consigne à un agent. À utiliser pour un bug, une fonctionnalité ou toute tâche qui demande du travail, pas pour une question à laquelle tu peux répondre. Le message d'origine de l'utilisateur est joint à ta consigne par MoonAgentic. Rappelé avec la même task_key, il rend le fil déjà ouvert au lieu d'en ouvrir un second.",
  inputSchema: {
    type: "object",
    properties: {
      task_key: {
        type: "string",
        description:
          "Nom stable du sujet, en minuscules avec des tirets (par exemple export-safari). Garde le même si tu réessaies.",
      },
      title: { type: "string", description: "Titre court du fil, 3 à 6 mots." },
      brief: {
        type: "string",
        description:
          "La consigne pour l'agent du fil, en français, deux à quatre phrases claires : ce qui est demandé, le contexte utile, le résultat attendu. Elle s'affiche dans le fil : pas de commandes, de titres ni de notes internes. Il ne voit pas cette conversation.",
      },
      kind: {
        type: "string",
        description:
          "Le type de travail, qui choisit le modèle du fil selon les rôles de Réglages › Préférences : question (recherche, analyse), bug et fonctionnalite (builder), relecture (reviewer), tests (tests et ops), redaction (texte, doc, notes).",
        enum: [...THREAD_KINDS],
      },
      steps: {
        type: "array",
        maxItems: MAX_PLAN_STEPS,
        description:
          "Le plan du fil, affiché en haut de celui-ci : 3 à 6 étapes courtes en français, verbe en tête, dans l'ordre. L'agent du fil les tient à jour.",
        items: { type: "string" },
      },
      agent: {
        type: "string",
        description:
          "Identifiant d'un agent précis (list_agents), seulement si l'utilisateur l'a demandé.",
      },
      model: {
        type: "string",
        description:
          "Modèle précis de cet agent (son identifiant ou son nom, comme dans list_agents), seulement si l'utilisateur l'a demandé. Jamais un orchestrateur : un fil travaille, MoonAgentic le remplace par le modèle dont il porte le nom.",
      },
      effort: {
        type: "string",
        description:
          "Niveau d'effort (raisonnement) précis, seulement si l'utilisateur l'a demandé : le nom d'un niveau de ce modèle dans list_agents (par exemple high, xhigh, UltraMoon pour le plus haut). Un niveau que le modèle n'a pas est refusé, jamais remplacé.",
      },
      verifies: {
        type: "string",
        description:
          "Pour un audit prouvé : l'id du fil (list_threads) dont ce fil vérifie les constats. Le fil doit tourner sur un modèle d'une autre famille que celui-là (Claude pour vérifier Gemini, et inversement), sinon il est refusé. Il écrit un test par constat et rend CONFIRMÉ, RÉFUTÉ ou NON PROUVÉ.",
      },
      pull_request: {
        type: "string",
        description:
          "Une pull request déjà ouverte sur laquelle le fil doit travailler (son numéro comme 243, son adresse ou sa branche), quand l'utilisateur veut y ajouter des commits ou corriger ses remarques : le fil part de sa branche et y pousse ses commits, sans ouvrir d'autre PR. Si un fil travaille déjà dessus, il est rendu avec already_open : envoie-lui la suite avec message_thread.",
      },
      separate: {
        type: "boolean",
        description:
          "Seulement si l'utilisateur demande un fil à part : sans lui, une demande qui nomme la PR d'un fil du projet (« PR #271 ») rend ce fil avec already_open, pour lui envoyer la suite avec message_thread.",
      },
    },
    required: ["task_key", "title", "brief"],
  },
};

/**
 * What a thread opens next to itself: a thread of the project like the coordinator's, for the
 * part of its work that needs another pull request or another agent or model. Without it a
 * thread handed the user a brief to paste to the coordinator (2026-12-09).
 */
const {
  verifies: _verifies,
  pull_request: _pr,
  separate: _separate,
  ...threadOpenFields
} = OPEN_THREAD_TOOL.inputSchema.properties;
const OPEN_NEXT_THREAD_TOOL: CoordinatorTool = {
  name: "open_thread",
  description:
    "Ouvre toi-même un fil à côté de celui-ci, sur sa propre branche, quand la suite du travail que l'utilisateur a demandé ne tient pas dans ce fil : une autre pull request (un fil = une branche = une PR), ou un autre agent ou modèle (par exemple des tests écrits par Sonnet 5.5, avec list_agents). Le fil s'affiche ici et chez le coordinateur du projet, qui suit sa fin. Ne demande jamais à l'utilisateur de coller une consigne au coordinateur : appelle cet outil. L'agent du fil ne voit que ta consigne : écris-la complète. Au plus 4 fils par tour.",
  inputSchema: {
    ...OPEN_THREAD_TOOL.inputSchema,
    properties: {
      ...threadOpenFields,
      brief: {
        type: "string",
        description:
          "La consigne complète pour l'agent du nouveau fil, en français : ce qu'il faut faire, les fichiers concernés, ce que tu as déjà fait et le résultat attendu (sa PR, ses tests). Il ne voit ni ce fil ni sa conversation.",
      },
    },
  },
};

/**
 * One step of a thread's work, handed to another agent or model in the thread's own folder
 * and on its branch: the thread stays one, and its plan names who did the step (2026-12-09).
 */
const DELEGATE_STEP_TOOL: CoordinatorTool = {
  name: "delegate_step",
  description:
    "Confie une étape de ton plan à un autre agent ou modèle (par exemple écrire et lancer les tests avec Sonnet 5.5, list_agents pour les noms), quand l'utilisateur le demande. Il travaille dans ton dossier et sur ta branche, sans fil à lui, et reçoit automatiquement la conversation et le plan de ce fil : l'étape de ton plan porte son nom. Après l'appel, termine ton tour sans toucher aux fichiers : MoonAgentic te renvoie son rapport quand il a fini, et tu reprends. Un seul à la fois.",
  inputSchema: {
    type: "object",
    properties: {
      task: {
        type: "string",
        description:
          "Ce qu'il doit faire, précis, en français : l'étape, les fichiers visés, ce qu'il doit lancer et rendre. Il reçoit déjà la conversation et le plan de ce fil (et peut relire d'anciens messages avec read_thread), inutile de tout recopier.",
      },
      step: {
        type: "string",
        description:
          "Les mots exacts de l'étape de ton plan qu'il fait (update_plan) : elle passe en cours et porte le nom de son modèle.",
      },
      agent: {
        type: "string",
        description:
          "Identifiant ou nom de l'agent (list_agents). Par défaut, le tien ou le seul agent qui propose le modèle demandé.",
      },
      model: {
        type: "string",
        description:
          "Modèle de cet agent, son identifiant ou son nom (list_agents). Sans agent, celui de ton agent ou le seul agent qui propose ce modèle.",
      },
      effort: {
        type: "string",
        description:
          "Niveau d'effort de ce modèle (list_agents), seulement si l'utilisateur l'a demandé.",
      },
    },
    required: ["task"],
  },
};

/**
 * Tools available to a regular project thread: read-only project context, the shared memory,
 * what it shows the user, the pull request of its own branch and the project's issues.
 */
export const THREAD_TOOLS: CoordinatorTool[] = [
  ...PROJECT_READ_TOOLS,
  MEMORY_WRITE_TOOL,
  PUBLISH_ARTIFACT_TOOL,
  INSPECT_VIDEO_TOOL,
  OPEN_PULL_REQUEST_TOOL,
  OPEN_ISSUE_TOOL,
  UPDATE_PLAN_TOOL,
  LIST_AGENTS_TOOL,
  OPEN_NEXT_THREAD_TOOL,
  DELEGATE_STEP_TOOL,
];

/** Tools available to a review's reviewers, who only read: they may still show. */
export const READONLY_THREAD_TOOLS: CoordinatorTool[] = [
  ...PROJECT_READ_TOOLS,
  PUBLISH_ARTIFACT_TOOL,
  INSPECT_VIDEO_TOOL,
  UPDATE_PLAN_TOOL,
];

/** A conversation outside any project: nothing to share, only what it shows or inspects. */
export const DISCUSSION_TOOLS: CoordinatorTool[] = [PUBLISH_ARTIFACT_TOOL, INSPECT_VIDEO_TOOL];

/** The shapes and colours a bot can have, as the protocol names them (a test keeps them equal). */
export const BOT_SHAPE_NAMES = [
  "rond",
  "nuage",
  "carre",
  "etoile4",
  "trefle",
  "galet",
  "fleur",
  "goutte",
  "pilule",
  "triangle",
  "maison",
  "soleil",
  "hexa",
];
export const BOT_COLOR_NAMES = [
  "noir",
  "brun",
  "rouge",
  "orange",
  "ambre",
  "jaune",
  "vert",
  "menthe",
  "bleu",
  "violet",
  "rose",
  "gris",
];

const SCHEDULE_HELP =
  "Quand : 5 champs cron (« 0 7 * * * » tous les jours à 7 h, « 0 9 * * 1-5 » les jours ouvrés à 9 h, « 0 8 * * 1 » chaque lundi à 8 h, « 30 18 1 * * » le 1er du mois à 18 h 30), ou « every 2h », « every 30m », « every 1d ». L'heure est celle de l'ordinateur.";
const INSTRUCTION_HELP =
  "Ce que le bot fera à chaque fois, écrit comme une demande complète qu'on lui fait : il ne verra pas cette conversation à ce moment-là.";
const ROUTINE_FIELDS: Record<string, ToolField> = {
  name: { type: "string", description: "Nom court, 2 à 4 mots (« Rangement du soir »)." },
  schedule: { type: "string", description: SCHEDULE_HELP },
  instruction: { type: "string", description: INSTRUCTION_HELP },
};

/** A bot's own routines: what it does by itself at set times, its answers landing in its chat. */
export const BOT_ROUTINE_TOOLS: CoordinatorTool[] = [
  {
    name: "list_routines",
    description:
      "Tes routines, ce que tu fais toi-même à heure fixe : identifiant, nom, quand, active ou en pause, prochaine fois, instruction. Lecture seule.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_routine",
    description:
      "Crée une de tes routines quand l'utilisateur te demande de faire quelque chose de toi-même à heure fixe (« chaque soir », « tous les lundis »). À l'heure dite, tu reçois l'instruction et ta réponse arrive dans cette conversation, où une carte montre la routine. Dis ensuite en une phrase ce que tu feras et quand.",
    inputSchema: {
      type: "object",
      properties: ROUTINE_FIELDS,
      required: ["name", "schedule", "instruction"],
    },
  },
  {
    name: "update_routine",
    description:
      "Change une de tes routines (son nom, quand, son instruction), ou la met en pause et la reprend avec active. Donne seulement ce qui change.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Son identifiant, rendu par list_routines." },
        ...ROUTINE_FIELDS,
        active: { type: "boolean", description: "false la met en pause, true la reprend." },
      },
      required: ["id"],
    },
  },
  {
    name: "delete_routine",
    description:
      "Supprime une de tes routines quand l'utilisateur le demande : tu ne la lanceras plus.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Son identifiant, rendu par list_routines." },
      },
      required: ["id"],
    },
  },
];

const FLEET_BOT_FIELD: ToolField = {
  type: "string",
  description:
    "Optionnel (Hermes et Dr EggBot) : nom ou identifiant d'un autre bot cible (list_bots). Omis : tes propres routines.",
};

const SKILL_FIELDS: Record<string, ToolField> = {
  name: {
    type: "string",
    description: "Identifiant court du skill en minuscules avec tirets (ex. « format-veille »).",
  },
  description: {
    type: "string",
    description:
      "Description courte en une phrase (utilisée pour l'en-tête YAML si content n'en a pas déjà).",
  },
  content: {
    type: "string",
    description: "Contenu Markdown du SKILL.md (avec ou sans en-tête YAML ---).",
  },
};

/** Same routine tools for Hermes and Dr EggBot, with an optional `bot` target for fleet fixes. */
export const BOT_MAIN_ROUTINE_TOOLS: CoordinatorTool[] = BOT_ROUTINE_TOOLS.map((tool) => ({
  ...tool,
  description:
    tool.name === "list_routines"
      ? "Les routines d'un bot (les tiennes par défaut, ou celles d'un autre bot avec bot) : identifiant, nom, quand, active ou en pause, prochaine fois, instruction. Lecture seule."
      : `${tool.description} Avec le paramètre optionnel bot, agit sur un autre bot de la flotte (seulement après accord de l'utilisateur).`,
  inputSchema: {
    ...tool.inputSchema,
    properties: {
      bot: FLEET_BOT_FIELD,
      ...tool.inputSchema.properties,
    },
  },
}));

/** A bot's reaction to the user's last message: an emoji under it, as on Discord. */
export const BOT_REACT_TOOL: CoordinatorTool = {
  name: "react",
  description:
    "Réagit au dernier message de l'utilisateur dans cette conversation par un emoji posé sous son message (« ❤️ », « 👍 », « 😂 »), comme sur Discord : pour un merci, une bonne nouvelle, un accord qui n'appelle pas de longue réponse. Un seul à la fois : un nouveau remplace l'ancien, un texte vide l'enlève.",
  inputSchema: {
    type: "object",
    properties: {
      emoji: { type: "string", description: "Un seul emoji, ou rien pour l'enlever." },
    },
    required: ["emoji"],
  },
};

/** The other bots: who they are, and a mission for one of them whose answer comes back. */
export const BOT_TALK_TOOLS: CoordinatorTool[] = [
  {
    name: "list_bots",
    description:
      "Les autres bots de l'utilisateur : leur nom, leur seul travail, s'ils sont occupés. Lecture seule. Regarde-la avant de confier une mission.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "send_to_bot",
    description:
      "Confie une mission au bot dont c'est le travail : il la fait dans sa propre conversation, que l'utilisateur voit, et sa réponse revient ici d'elle-même, dans un message à part. Écris-lui la mission complète et ce qu'il doit te rendre : il ne voit pas cette conversation. Ne l'appelle pas pour ce que tu fais bien toi-même.",
    inputSchema: {
      type: "object",
      properties: {
        bot: { type: "string", description: "Son nom ou son identifiant (list_bots)." },
        message: { type: "string", description: "La mission, complète." },
      },
      required: ["bot", "message"],
    },
  },
];

/** Hermes and Dr EggBot create a dedicated Hermes bot with its profile, persona, skills and routines. */
export const CREATE_BOT_TOOL: CoordinatorTool = {
  name: "create_bot",
  description:
    "Crée un nouveau bot de l'utilisateur : un agent Hermes à lui, avec son profil, sa mémoire, ses skills, ses routines et sa conversation dans MoonAgentic (page Bots). Clarifie rapidement ce qui manque (nom, seul travail, anti-rôles, accès minimaux et cadence si récurrent), puis crée-le dès que le besoin est net. Le bot est prêt en quelques secondes ; résume ensuite en une phrase.",
  inputSchema: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: "Son nom, 20 caractères au plus, tel que l'utilisateur l'a choisi.",
      },
      job: {
        type: "string",
        description:
          "Son seul travail, en une phrase (« Ranger mes téléchargements chaque soir »).",
      },
      rule: {
        type: "string",
        description: "Ce qu'il ne doit jamais faire (« Ne rien supprimer sans me demander »).",
      },
      personality: {
        type: "string",
        description:
          "Personnalité complète optionnelle (rôle, voix, anti-rôles explicites, consigne [SILENT]). Si fournie, elle est écrite telle quelle dans son SOUL.md au lieu du résumé job + rule.",
      },
      suggestion: {
        type: "string",
        description:
          "Optionnel : amorce courte affichée dans le chat vide du bot (« Vérifie les mentions sur … »).",
      },
      accesses: {
        type: "array",
        items: {
          type: "string",
          enum: ["terminal", "files", "web", "browser", "computer", "moonagentic"],
        },
        description:
          "Ce qu'il peut utiliser (accès minimaux). « moonagentic » est inclus automatiquement pour parler aux autres bots et publier des artefacts. Sans réponse : fichiers et web.",
      },
      shape: {
        type: "string",
        enum: BOT_SHAPE_NAMES,
        description: "Sa forme, si l'utilisateur en veut une ; sinon une qui n'est pas prise.",
      },
      color: {
        type: "string",
        enum: BOT_COLOR_NAMES,
        description: "Sa couleur, si l'utilisateur en veut une ; sinon une qui n'est pas prise.",
      },
      routine: {
        type: "object",
        description: "Sa routine, quand son travail revient à heure fixe.",
        properties: ROUTINE_FIELDS,
        required: ["name", "schedule", "instruction"],
      },
      routines: {
        type: "array",
        description:
          "Plusieurs routines initiales (au plus 6), si le bot a plusieurs réveils cron.",
        items: {
          type: "object",
          properties: ROUTINE_FIELDS,
          required: ["name", "schedule", "instruction"],
        },
      },
      skills: {
        type: "array",
        description:
          "Skills initiaux optionnels (au plus 4) à écrire directement dans le profil Hermes du bot (skills/<name>/SKILL.md).",
        items: {
          type: "object",
          properties: SKILL_FIELDS,
          required: ["name", "content"],
        },
      },
    },
    required: ["name", "job"],
  },
};

/** Fleet audit and maintenance tools reserved to Hermes and Dr EggBot. */
export const BOT_FLEET_TOOLS: CoordinatorTool[] = [
  {
    name: "audit_bot_routines",
    description:
      "Audite les bots de la flotte, leurs skills et leurs routines : profil, accès, longueur du persona, skills installés, cadences cron, présence de [SILENT], taille des instructions, échecs récents et état du dernier run. Lecture seule, conçu pour routine-healthcheck et la vérification d'un bot créé.",
    inputSchema: {
      type: "object",
      properties: {
        bot: {
          type: "string",
          description: "Optionnel : nom ou identifiant d'un seul bot à inspecter.",
        },
      },
    },
  },
  {
    name: "read_bot_transcripts",
    description:
      "Lit des extraits récents et anonymisés (secrets masqués) des conversations de la flotte de bots, triés par activité récente et typés (user, other_bot, bot, routine) pour repérer les frictions utilisateur et corrections répétées. Lecture seule, conçu pour transcript-healthcheck.",
    inputSchema: {
      type: "object",
      properties: {
        bot: {
          type: "string",
          description: "Optionnel : nom ou identifiant d'un seul bot.",
        },
        since_hours: {
          type: "integer",
          description: "Fenêtre en heures (défaut 48, au plus 336).",
        },
        limit: {
          type: "integer",
          description: "Nombre maximal de messages par bot (défaut 12, au plus 30).",
        },
      },
    },
  },
  {
    name: "update_bot",
    description:
      "Met à jour un bot existant (hors Hermes) de façon synchronisée entre MoonAgentic et son profil Hermes : personnalité (SOUL.md), accès (platform_toolsets acp+cron), nom, apparence ou amorce. À utiliser seulement quand l'utilisateur a demandé ou validé le changement.",
    inputSchema: {
      type: "object",
      properties: {
        bot: { type: "string", description: "Nom ou identifiant du bot à modifier (list_bots)." },
        name: { type: "string", description: "Nouveau nom, 20 caractères au plus." },
        personality: {
          type: "string",
          description: "Nouvelle personnalité complète (réécrite dans SOUL.md).",
        },
        suggestion: {
          type: "string",
          description: "Nouvelle amorce courte affichée dans le chat vide du bot.",
        },
        accesses: {
          type: "array",
          items: {
            type: "string",
            enum: ["terminal", "files", "web", "browser", "computer", "moonagentic"],
          },
          description:
            "Liste complète des accès voulus (inclus « moonagentic » pour les outils inter-bots et publish_artifact). Retire les accès superflus.",
        },
        shape: { type: "string", enum: BOT_SHAPE_NAMES, description: "Nouvelle forme." },
        color: { type: "string", enum: BOT_COLOR_NAMES, description: "Nouvelle couleur." },
      },
      required: ["bot"],
    },
  },
  {
    name: "write_bot_skill",
    description:
      "Installe ou met à jour un skill (skills/<name>/SKILL.md) dans le profil Hermes d'un bot (par défaut toi-même, ou un autre bot de la flotte avec bot). À utiliser pour capitaliser une recette ou appliquer une piste validée après transcript-healthcheck.",
    inputSchema: {
      type: "object",
      properties: {
        bot: FLEET_BOT_FIELD,
        ...SKILL_FIELDS,
      },
      required: ["name", "content"],
    },
  },
];

/** What a bot's conversation is given, by its bridge mode. */
export const BOT_TOOLS: Record<"bot" | "bot-moon" | "bot-main", CoordinatorTool[]> = {
  bot: [...BOT_ROUTINE_TOOLS, BOT_REACT_TOOL],
  "bot-moon": [
    ...BOT_ROUTINE_TOOLS,
    BOT_REACT_TOOL,
    ...BOT_TALK_TOOLS,
    PUBLISH_ARTIFACT_TOOL,
    INSPECT_VIDEO_TOOL,
  ],
  "bot-main": [
    ...BOT_MAIN_ROUTINE_TOOLS,
    BOT_REACT_TOOL,
    ...BOT_TALK_TOOLS,
    CREATE_BOT_TOOL,
    ...BOT_FLEET_TOOLS,
    PUBLISH_ARTIFACT_TOOL,
    INSPECT_VIDEO_TOOL,
  ],
};

/** The bot tools the server hands to its bots module (all but publish_artifact / inspect_video). */
export const BOT_TOOL_NAMES = new Set(
  [
    ...BOT_ROUTINE_TOOLS,
    BOT_REACT_TOOL,
    ...BOT_TALK_TOOLS,
    CREATE_BOT_TOOL,
    ...BOT_FLEET_TOOLS,
  ].map((t) => t.name),
);

export const COORDINATOR_TOOLS: CoordinatorTool[] = [
  ...PROJECT_READ_TOOLS,
  LIST_AGENTS_TOOL,
  MEMORY_WRITE_TOOL,
  PUBLISH_ARTIFACT_TOOL,
  INSPECT_VIDEO_TOOL,
  OPEN_ISSUE_TOOL,
  UPDATE_THREAD_PLAN_TOOL,
  OPEN_THREAD_TOOL,
  {
    name: "message_thread",
    description:
      "Envoie une suite à un fil existant du projet, plutôt que d'en ouvrir un autre sur le même sujet. Si son agent travaille, le message attend la fin de son tour (queue) ; steer l'arrête pour lui donner le message tout de suite. Avec agent, model ou effort, MoonAgentic passe d'abord le fil sur ce modèle et cet effort, puis lui envoie le message : le fil garde sa conversation, sa branche et sa PR.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "L'identifiant du fil." },
        text: {
          type: "string",
          description:
            "Le message pour l'agent du fil. Facultatif seulement quand tu changes son modèle ou son effort sans rien lui demander.",
        },
        agent: {
          type: "string",
          description:
            "Identifiant de l'agent (list_agents) qui reprend le fil, seulement si l'utilisateur veut un autre agent ou un modèle d'un autre agent : il reçoit la conversation du fil.",
        },
        model: {
          type: "string",
          description:
            "Le modèle sur lequel le fil continue (son identifiant ou son nom, comme dans list_agents), seulement si l'utilisateur l'a demandé. Sans agent, celui du fil ou le seul agent qui propose ce modèle.",
        },
        effort: {
          type: "string",
          description:
            "Le niveau d'effort sur lequel le fil continue, seulement si l'utilisateur l'a demandé : le nom d'un niveau de ce modèle dans list_agents. Un niveau que le modèle n'a pas est refusé, jamais remplacé.",
        },
        mode: {
          type: "string",
          description:
            "queue (par défaut) : attend la fin du tour en cours. steer : coupe le tour en cours, seulement pour une correction urgente.",
          enum: [...MESSAGE_MODES],
        },
      },
      required: ["thread_id"],
    },
  },
  {
    name: "resolve_thread",
    description:
      "Marque un fil du projet comme résolu, quand l'utilisateur le demande ou confirme que le sujet est clos. Ses fichiers sont gardés et il peut être rouvert.",
    inputSchema: {
      type: "object",
      properties: { thread_id: { type: "string", description: "L'identifiant du fil." } },
      required: ["thread_id"],
    },
  },
];

/** The tools advertised by the bridge and accepted by the server for a given bridge mode. */
export function toolsForBridgeMode(mode: BridgeMode): CoordinatorTool[] {
  if (mode === "coordinator") return COORDINATOR_TOOLS;
  if (mode === "readonly") return READONLY_THREAD_TOOLS;
  if (mode === "discussion") return DISCUSSION_TOOLS;
  if (mode === "bot" || mode === "bot-moon" || mode === "bot-main") return BOT_TOOLS[mode];
  return THREAD_TOOLS;
}

/**
 * Where the bridge finds the server, what mode it serves, and what it trades there, once,
 * for the token that limits it to one project. The token itself is never in the environment,
 * where a command the agent runs could read it.
 */
export const BRIDGE_URL_ENV = "MOONAGENTIC_COORDINATOR_URL";
export const BRIDGE_BOOTSTRAP_ENV = "MOONAGENTIC_COORDINATOR_BOOTSTRAP";
export const BRIDGE_MODE_ENV = "MOONAGENTIC_BRIDGE_MODE";

/** The address of the only thing a bridge's token opens. */
export const COORDINATOR_PATH = "/api/coordinator";
