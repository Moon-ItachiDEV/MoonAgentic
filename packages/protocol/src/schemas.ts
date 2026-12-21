// Runtime Zod validation schemas for client-to-server messages.
// Kept in a dedicated entry point (`@moonagentic/protocol/schemas`) so the web client
// never bundles Zod or the server validation tree into its initial JavaScript payload.
import { z } from "zod";
import {
  CLOCK,
  MAX_MUTED_PROJECTS,
  NOTICE_CHANNELS,
  NOTICE_KINDS,
  type NotificationSettings,
  zoneOk,
} from "./notification-settings.ts";
import {
  PLANNER_ACCESSES,
  PLANNER_PRIORITIES,
  PLANNER_REPEATS,
  PLANNER_TEXT_MAX,
} from "./planner.ts";
import { MAX_FALLBACK_MODELS } from "./quota.ts";
import { ROLE_SLOTS, ROLES } from "./roles.ts";
import {
  BOT_ACCESSES,
  BOT_COLORS,
  BOT_NAME_MAX,
  BOT_PERSONALITY_MAX,
  BOT_SHAPES,
  ENV_NAME,
  HEADER_NAME,
  MASCOT_COLORS,
  MASCOT_SHAPES,
  MAX_FILE_RESULTS,
  MAX_IMAGES_PER_MESSAGE,
  MAX_MAX_TURNS,
  MAX_MEMORY_NOTE,
  MAX_MESSAGE_CHARS,
  MAX_PAGE_ITEMS,
  MAX_PARALLEL,
  MAX_QUEUED_MESSAGES,
  MAX_RESTORE_FILES,
  MAX_PROJECT_ICON,
  MAX_PROJECT_MEMORY,
  MAX_SETUP_FILE,
  MAX_SEARCH_CHARS,
  PERMISSION_MODES,
  PROJECT_COLORS,
  ROLE_COLORS,
  ROLE_JOBS,
  ROLE_PHASES,
  ROUTE_KINDS,
  SKILL_AGENTS,
  SKILL_REF,
  SKILL_REPO,
  SKILL_USAGES,
  utf8Bytes,
} from "./index.ts";

// Zod builds faster checks with `new Function` when it can, and tries it as soon as a
// schema is made. The web app's content security policy forbids that, so it is turned off
// before any schema exists; messages here are small enough not to need it.
z.config({ jitless: true });

const clockSchema = z.string().regex(CLOCK);
const channelSchema = z.enum(NOTICE_CHANNELS);
/** Where each kind of notice goes, the quiet hours and the summary of the day. */
export const notificationSettingsSchema = z.object({
  hideContent: z.boolean().optional(),
  channels: z.object({
    waiting: channelSchema,
    prReady: channelSchema,
    failed: channelSchema,
    finished: channelSchema,
    bots: channelSchema,
    update: channelSchema,
  } satisfies Record<(typeof NOTICE_KINDS)[number], typeof channelSchema>),
  quiet: z.object({ on: z.boolean(), from: clockSchema, to: clockSchema }),
  digest: z.object({ on: z.boolean(), at: clockSchema }),
  timeZone: z.string().min(1).max(64).refine(zoneOk),
}) satisfies z.ZodType<NotificationSettings>;

const id = z.string().min(1).max(200);
/**
 * Names an action of the user's that a screen sends again when it cannot tell whether the
 * server got it, a connection having died under it: the server does it once.
 */
const sendId = z.string().regex(/^[\w-]{1,64}$/);
/** An instant a task may be planned for (ms): a whole number within a sane span. */
const plannerAt = z.number().int().min(0).max(8_640_000_000_000);
/** How many bytes a text takes in UTF-8. */
const setupText = z
  .string()
  .max(MAX_SETUP_FILE)
  .refine((t) => utf8Bytes(t) <= MAX_SETUP_FILE, "Texte trop long.");
/** A project's shared memory notes, within {@link MAX_PROJECT_MEMORY} bytes once in UTF-8. */
const memoryText = z
  .string()
  .max(MAX_PROJECT_MEMORY)
  .refine((t) => utf8Bytes(t) <= MAX_PROJECT_MEMORY, "Mémoire trop longue (16 Ko max).");
/** A command's or a skill's name: lower case, digits, `-` and `_`, as a file name too. */
const setupName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "Un nom en minuscules, chiffres, - ou _.");
/** A description: one line. */
const skillName = z.string().regex(/^[A-Za-z0-9][\w.-]{0,99}$/);
/** One line, as typed in a terminal. */
const skillCommand = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((c) => !/[\r\n\0]/.test(c), "Une seule ligne.");
const setupLine = z
  .string()
  .trim()
  .max(500)
  .regex(/^[^\r\n]*$/, "Une seule ligne.");
/** An item's number in its timeline, or a count of changes. */
const seq = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/** The most characters the text of a message to an agent may hold. */
const messageText = z.string().max(MAX_MESSAGE_CHARS);
/** The images joined to a message, already sent to `POST /api/attachments`. */
const attachments = z.array(id).max(MAX_IMAGES_PER_MESSAGE).optional();
const saysSomething = (m: { text: string; attachments?: string[] | undefined }) =>
  m.text.trim().length > 0 || (m.attachments?.length ?? 0) > 0;
/** Names an MCP secret may take: an environment variable, or an HTTP header (RFC 9110 token). */

const secrets = (name: RegExp, sameName: (a: string, b: string) => boolean) =>
  z
    .array(z.object({ name: z.string().max(200).regex(name), value: z.string().max(10_000) }))
    .max(50)
    .refine((list) => list.every((s, i) => list.findIndex((o) => sameName(o.name, s.name)) === i));

export const McpServerInput = z.object({
  name: z.string().trim().min(1).max(120),
  transport: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("stdio"),
      command: z.string().trim().min(1).max(4096),
      args: z.array(z.string().max(4096)).max(100),
      env: secrets(ENV_NAME, (a, b) => a === b),
    }),
    z.object({
      type: z.literal("http"),
      url: z.url({ protocol: /^https?$/ }).max(4096),
      headers: secrets(HEADER_NAME, (a, b) => a.toLowerCase() === b.toLowerCase()),
    }),
  ]),
  /** The projects whose threads get it: every project when left out. */
  projectIds: z.array(id).max(500).optional(),
  /** Given to a review's reviewers too. */
  allRoles: z.boolean().optional(),
  /** The agents whose threads get it: every agent when left out. */
  agentIds: z.array(id).max(100).optional(),
});
export type McpServerInput = z.infer<typeof McpServerInput>;

const restoreSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("turn"), itemId: id }),
  z.object({ kind: z.literal("copy"), at: z.number().int().positive().safe() }),
]);
const restoreStamp = z.string().regex(/^[0-9a-f]{64}$/);
export type RestoreSource = z.infer<typeof restoreSource>;
const readingTarget = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("message"),
      itemId: id,
      section: z.number().int().min(0).max(10000).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("file"),
      path: z.string().min(1).max(4096),
      line: z.number().int().min(1).max(5000),
    })
    .strict(),
  z
    .object({ kind: z.literal("artifact"), artifactId: id, version: z.number().int().min(1) })
    .strict(),
]);
export type ReadingTarget = z.infer<typeof readingTarget>;

export const ClientMessage = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("journey"),
      nonce: z.string().regex(/^[0-9a-f]{32}$/),
      operation: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("listen") }).strict(),
        z
          .object({
            kind: z.literal("pair"),
            code: z.string().regex(/^[0-9A-F]{12}$/),
            action: sendId,
          })
          .strict(),
        z.object({ kind: z.literal("resume") }).strict(),
        z.object({ kind: z.literal("stop") }).strict(),
        z
          .object({
            kind: z.literal("received"),
            generation: z.number().int().min(1).max(64),
            target: z.enum(["user", "answer"]),
          })
          .strict(),
        z
          .object({
            kind: z.literal("shown"),
            generation: z.number().int().min(1).max(64),
            target: z.enum(["user", "answer"]),
            renderMs: z.number().int().min(0).max(600000).optional(),
          })
          .strict(),
      ]),
    })
    .strict(),
  z
    .object({
      type: z.literal("reading.share"),
      requestId: id,
      threadId: id,
      target: readingTarget,
    })
    .strict(),
  z.object({ type: z.literal("reading.list"), requestId: id }),
  z.object({ type: z.literal("reading.resume"), requestId: id, id }),
  /** Asks for a `pong`: a connection that gets none back is dead, whatever the browser says. */
  z.object({ type: z.literal("ping") }),
  z.object({
    type: z.literal("project.create"),
    requestId: id,
    name: z.string().trim().min(1).max(120),
    path: z.string().min(1).max(4096),
  }),
  z
    .object({
      type: z.literal("thread.create"),
      requestId: id,
      projectId: id,
      agentId: id,
      permissionMode: z.enum(PERMISSION_MODES),
      model: id.optional(),
      settings: z
        .record(id, id)
        .refine((r) => Object.keys(r).length <= 20)
        .optional(),
      /** Gives the thread its own branch and worktree, when the project is a git repository. */
      isolated: z.boolean().optional(),
      /**
       * Works on the branch of this open pull request instead of a new one, its commits pushed
       * to it: its number (243, #243), its address or its branch.
       */
      pullRequest: z.string().trim().min(1).max(300).optional(),
      text: messageText,
      attachments,
    })
    .refine(saysSomething),
  /**
   * Opens the project's coordinator, made with this agent the first time. Answers
   * `created` with its thread.
   */
  z.object({
    type: z.literal("coordinator.open"),
    requestId: id,
    projectId: id,
    agentId: id,
    model: id.optional(),
  }),
  /**
   * Sends a kind of work to an agent and model; without an agent, back to the coordinator's own
   * (or, for one project, back to the general route).
   */
  z.object({
    type: z.literal("coordinator.setRoute"),
    kind: z.enum(ROUTE_KINDS),
    agentId: id.optional(),
    model: id.optional(),
    settings: z
      .record(id, id)
      .refine((r) => Object.keys(r).length <= 20)
      .optional(),
    /** Only for this project's coordinator. */
    projectId: id.optional(),
  }),
  /**
   * A role's model or its backup (Réglages › Préférences): an agent and model, `none` for
   * « Aucun », or neither to follow the default again.
   */
  z.object({
    type: z.literal("coordinator.setRole"),
    role: z.enum(ROLES),
    slot: z.enum(ROLE_SLOTS),
    agentId: id.optional(),
    model: id.optional(),
    none: z.literal(true).optional(),
  }),
  /** What a conversation outside any project starts with; without an agent, the usual one. */
  z.object({
    type: z.literal("discussions.setModel"),
    agentId: id.optional(),
    model: id.optional(),
    settings: z
      .record(id, id)
      .refine((r) => Object.keys(r).length <= 20)
      .optional(),
  }),
  /**
   * Stops the project's coordinator, its turn and its agent: the next message starts a new one,
   * which resumes its conversation. Answers `done`.
   */
  z.object({ type: z.literal("coordinator.restart"), requestId: id, projectId: id }),
  /**
   * Puts the project's coordinator conversation in the archive, where it stays readable as a
   * thread of its own; the coordinator goes on with an empty one, and the threads it opened
   * report to it. Answers `done`.
   */
  z.object({ type: z.literal("coordinator.archive"), requestId: id, projectId: id }),
  /** How many threads a coordinator runs at once. */
  z.object({
    type: z.literal("coordinator.setParallel"),
    parallel: z.number().int().min(1).max(MAX_PARALLEL),
  }),
  /** How many turns the whole server runs at once. */
  z.object({
    type: z.literal("server.setMaxTurns"),
    maxTurns: z.number().int().min(1).max(MAX_MAX_TURNS),
  }),
  z.object({ type: z.literal("workspace.review"), threadId: id }),
  /**
   * Puts one file of the review back as it was where the branch started: its changes are
   * dropped, committed ones too. For a rename, `from` comes back as well.
   */
  z.object({
    type: z.literal("workspace.rejectFile"),
    requestId: id,
    threadId: id,
    path: z.string().min(1).max(4096),
    from: z.string().min(1).max(4096).optional(),
  }),
  /** Asks what merging the branch the thread started from would do now; see `forecast`. */
  z.object({ type: z.literal("workspace.forecast"), requestId: id, threadId: id }),
  /** Merges the branch the thread started from into its own, only when nothing conflicts. */
  z.object({ type: z.literal("workspace.sync"), requestId: id, threadId: id }),
  /** Lists the files of the thread's own folder; see `worktreeFiles`. */
  z.object({ type: z.literal("workspace.files"), requestId: id, threadId: id }),
  /** Reads one file of the thread's own folder, by its path in the list; see `worktreeFile`. */
  z.object({
    type: z.literal("workspace.readFile"),
    requestId: id,
    threadId: id,
    path: z.string().min(1).max(4096),
  }),
  z.object({
    type: z.literal("workspace.ship"),
    requestId: id,
    threadId: id,
    message: z.string().trim().min(1).max(10_000),
    pr: z.boolean(),
    /** The files to commit, as the review lists them; every change when left out. */
    files: z.array(z.string().min(1).max(4096)).min(1).max(5000).optional(),
  }),
  /**
   * Shows the thread. With `since`, the mark of what the screen already holds, the server
   * answers with what changed only, when it still knows.
   */
  z.object({
    type: z.literal("thread.open"),
    threadId: id,
    since: z.object({ epoch: id, rev: seq, first: seq }).optional(),
  }),
  /**
   * Asks for the items just before the one numbered `before`, back to `reach` if given.
   * `apart` is for a use that is not shown (an export): the screen keeps what it holds, and
   * the page may be bigger, `size` items.
   */
  z.object({
    type: z.literal("thread.page"),
    requestId: id,
    threadId: id,
    before: seq,
    reach: id.optional(),
    /** Non-contiguous search result, or the next section before the live tail. */
    excerpt: z.union([z.object({ focus: id }), z.object({ after: seq })]).optional(),
    size: z.number().int().min(1).max(MAX_PAGE_ITEMS).optional(),
    apart: z.literal(true).optional(),
  }),
  /** The window no longer shows the thread: what its agent says next is unread. */
  z
    .object({
      type: z.literal("thread.variant"),
      requestId: id,
      threadId: id,
      itemId: id,
      title: z.string().trim().min(1).max(100),
      base: z.enum(["checkpoint", "head", "blank"]),
    })
    .strict(),
  z.object({ type: z.literal("thread.leave"), threadId: id }),
  z.object({ type: z.literal("thread.setUnread"), threadId: id, unread: z.boolean() }),
  /** Marks every thread of the project as read. */
  z.object({ type: z.literal("project.markRead"), projectId: id }),
  z
    .object({
      type: z.literal("thread.send"),
      expected: z.string().max(12000).optional(),
      requestId: id.optional(),
      threadId: id,
      text: messageText,
      attachments,
      sendId: sendId.optional(),
    })
    .refine(saysSomething),
  z.object({ type: z.literal("thread.cancel"), threadId: id, sendId: sendId.optional() }),
  /**
   * Takes a thread up again after its agent stopped: what waits goes first, else the agent
   * is asked to go on where it was. A new agent session starts with the thread's model.
   */
  z.object({ type: z.literal("thread.resume"), threadId: id, sendId: sendId.optional() }),
  /**
   * « Attendre »: a thread on a fallback model goes back to its own and waits for its quota,
   * to start again by itself once it is reset. Its turn on the fallback, if any, is stopped.
   */
  z.object({ type: z.literal("thread.quotaWait"), threadId: id }),
  /** The thread no longer starts again by itself when its quota is reset. */
  z.object({ type: z.literal("thread.quotaCancel"), threadId: id }),
  /**
   * Keeps a message for after the turn under way. Sent at once instead when the thread
   * is free and nothing waits before it.
   */
  z.object({
    type: z.literal("thread.queue"),
    expected: z.string().max(12000).optional(),
    requestId: id,
    threadId: id,
    text: messageText.trim().min(1),
  }),
  /** Changes a message that waits; an empty text takes it out. */
  z.object({
    type: z.literal("thread.queueEdit"),
    expected: z.string().max(12000).optional(),
    position: z
      .number()
      .int()
      .min(0)
      .max(MAX_QUEUED_MESSAGES - 1)
      .optional(),
    requestId: id,
    threadId: id,
    id,
    text: messageText,
  }),
  /**
   * Sends a message that waits now, the first one unless `id` names another: after a stop or
   * an error nothing goes by itself. With a turn under way, the turn is stopped first.
   */
  z.object({
    type: z.literal("thread.queueSend"),
    expected: z.string().max(12000).optional(),
    requestId: id,
    threadId: id,
    id: id.optional(),
  }),
  /** Turns « Corriger tout seul » on or off for the thread's pull request; see `PrWatch`. */
  z.object({
    type: z.literal("thread.watchPr"),
    requestId: id,
    threadId: id,
    on: z.boolean(),
  }),
  /** Puts the files back as they were before this message and forgets what came after. */
  z.object({
    type: z.literal("thread.restorePreview"),
    requestId: id,
    threadId: id,
    source: restoreSource.optional(),
  }),
  z.object({
    type: z.literal("thread.restoreFiles"),
    requestId: id,
    threadId: id,
    source: restoreSource,
    expected: restoreStamp,
    paths: z.array(z.string().min(1).max(4096)).min(1).max(MAX_RESTORE_FILES),
  }),
  z.object({
    type: z.literal("thread.restore"),
    requestId: id,
    threadId: id,
    itemId: id,
    expected: restoreStamp.optional(),
  }),
  /** Asks for an item whole: a tool's large result, when its line is opened. */
  z.object({
    type: z.literal("item.revisions"),
    requestId: id,
    projectId: id,
    refs: z
      .array(z.object({ threadId: id, itemId: id }))
      .min(1)
      .max(40),
  }),
  z.object({ type: z.literal("item.get"), requestId: id, threadId: id, itemId: id }),
  /** Hands the thread to another agent, which gets the conversation so far. */
  z.object({ type: z.literal("thread.switchAgent"), threadId: id, agentId: id }),
  z
    .object({
      type: z.literal("project.quotaPreview"),
      requestId: id,
      projectId: id,
      threadId: id.optional(),
      unknown: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("thread.handoff"),
      requestId: id,
      threadId: id,
      agentId: id,
      expected: z.string().max(16000),
      targetName: id,
      model: id.optional(),
      settings: z
        .record(id, id)
        .refine((r) => Object.keys(r).length <= 20)
        .optional(),
      planning: z.boolean(),
      confirmHistory: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("thread.missionOrder"),
      requestId: id,
      threadId: id,
      change: z.object({ next: id.nullable(), expected: id }).strict().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("thread.missionJournal"),
      reportId: id.optional(),
      requestId: id,
      threadId: id,
      before: z.number().int().positive().safe().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("thread.missionCriteria"),
      requestId: id,
      threadId: id,
      change: z
        .object({
          expected: id,
          action: z.discriminatedUnion("type", [
            z.object({ type: z.literal("add"), text: z.string().trim().min(1).max(500) }).strict(),
            z.object({ type: z.literal("remove"), criterion: id }).strict(),
            z
              .object({
                type: z.literal("verdict"),
                criterion: id,
                kind: z.enum(["artifact", "answer"]),
                id,
                version: id,
                decision: z.enum(["review", "accepted", "refused"]),
              })
              .strict(),
          ]),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("thread.missionFiles"),
      requestId: id,
      threadId: id,
      other: id,
      change: z
        .array(
          z
            .object({
              id,
              expected: id,
              paths: z.array(z.string().trim().min(1).max(400)).max(80),
              readOnly: z.boolean(),
              note: z.string().trim().max(400),
            })
            .strict(),
        )
        .length(2)
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("thread.missionBudget"),
      requestId: id,
      threadId: id,
      change: z
        .object({
          expected: id,
          rule: z
            .object({
              descendants: z.boolean(),
              include: z.array(id).max(500),
              exclude: z.array(id).max(500),
              limit: z.number().positive().finite().max(1e15),
              unit: z.string().regex(/^(?:tokens|[A-Z]{3})$/),
            })
            .strict()
            .nullable(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("project.controlActivity"),
      requestId: id,
      projectId: id,
      action: z
        .object({
          confirm: z.literal(true),
          mode: z.enum(["stop", "resume"]),
          rows: z
            .array(z.object({ id, revision: id }).strict())
            .min(1)
            .max(100),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("project.delivery"),
      requestId: id,
      projectId: id,
      query: z.discriminatedUnion("view", [
        z.object({ view: z.literal("map") }).strict(),
        z
          .object({ view: z.literal("checks"), number: z.number().int().positive().max(999999999) })
          .strict(),
        z
          .object({
            view: z.literal("release"),
            includes: z
              .string()
              .regex(/^[a-f0-9]{40,64}$/)
              .optional(),
            number: z.number().int().positive().max(999999999),
            tag: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/),
          })
          .strict(),
        z
          .object({ view: z.literal("issue"), number: z.number().int().positive().max(999999999) })
          .strict(),
      ]),
    })
    .strict(),
  z
    .object({
      type: z.literal("thread.reviewProof"),
      requestId: id,
      threadId: id,
      head: z.string().regex(/^[a-f0-9]{40,64}$/),
      version: z.number().int().nonnegative(),
      choice: z.discriminatedUnion("kind", [
        z
          .object({
            kind: z.literal("record"),
            point: z.number().int().min(0).max(999),
            decision: z.enum(["keep", "dismiss"]),
            reason: z.string().trim().min(12).max(2000),
            test: z.string().trim().max(512).optional(),
            log: z
              .url({ protocol: /^https$/ })
              .max(2048)
              .optional(),
          })
          .strict(),
        z
          .object({
            kind: z.literal("replay"),
            points: z.array(z.number().int().min(0).max(999)).min(1).max(120),
          })
          .strict(),
      ]),
    })
    .strict(),
  z
    .object({
      type: z.literal("skills.previewUpdate"),
      requestId: id,
      name: skillName,
      projectId: id.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("project.profile"),
      requestId: id,
      projectId: id,
      profile: z.string().min(2).max(32000),
      choices: z.partialRecord(
        z.enum(ROUTE_KINDS),
        z.object({ agentId: id, model: id.optional() }).strict().nullable(),
      ),
      expected: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("mcp.applyScope"),
      requestId: id,
      id,
      projectIds: z.array(id).max(500).nullable(),
      exceptProjectIds: z.array(id).max(500).optional(),
      allRoles: z.boolean(),
      agentIds: z.array(id).max(100).nullable(),
      expected: z.string().min(1).max(150000),
    })
    .strict(),
  z
    .object({
      type: z.literal("first.check"),
      requestId: id,
      step: z.enum(["folder", "agent", "session", "access"]),
      agentId: id.optional(),
      projectId: id.optional(),
      confirmSession: z.boolean().optional(),
    })
    .strict(),
  z.object({ type: z.literal("thread.compareAccess"), threadId: id, requestId: id }),
  z.object({
    type: z.literal("thread.setPermissionMode"),
    threadId: id,
    permissionMode: z.enum(PERMISSION_MODES),
    revision: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  }),
  z.object({ type: z.literal("thread.setModel"), threadId: id, model: id }),
  z.object({ type: z.literal("thread.setSetting"), threadId: id, settingId: id, value: id }),
  z.object({ type: z.literal("thread.setPinned"), threadId: id, pinned: z.boolean() }),
  /** Gives the thread the user's own name, from its « … » menu. */
  z.object({
    type: z.literal("thread.rename"),
    threadId: id,
    title: z.string().trim().min(1).max(200),
  }),
  /** Takes a conversation started outside any project into a project. */
  z.object({ type: z.literal("thread.move"), threadId: id, projectId: id }),
  /**
   * Has a pull request of the project's GitHub repository read by several agents at once,
   * each on its own thread, and their findings put together. `pr` is its number or address.
   */
  z.object({
    type: z.literal("review.start"),
    requestId: id,
    projectId: id,
    pr: z.string().trim().min(1).max(300),
    reviewers: z
      .array(z.object({ agentId: id, model: id.optional() }))
      .min(1)
      .max(3),
    /** Settles the points still disputed after the reviewers weighed each other's. */
    judge: z.object({ agentId: id, model: id.optional() }).optional(),
    /** What each maker's menu holds, `null` for nobody: kept for the next review. */
    slots: z
      .array(z.object({ agentId: id, model: id.optional() }).nullable())
      .max(3)
      .optional(),
    /** Every command of the reviewers and the judge waits for the user's yes. */
    supervised: z.boolean().optional(),
  }),
  /** Stops every reviewer still reading. */
  z.object({ type: z.literal("review.stop"), threadId: id }),
  /** Starts a review that failed before its reviewers started over, in the same thread. */
  z.object({ type: z.literal("review.restart"), requestId: id, threadId: id }),
  /** Starts a reviewer that failed or was stopped again, in its own thread. */
  z.object({
    type: z.literal("review.retry"),
    requestId: id,
    threadId: id,
    index: z.number().int().min(0).max(2),
  }),
  /** Publishes a finished PR review (commit status + summary comment) to GitHub. */
  z.object({ type: z.literal("review.publish"), requestId: id, threadId: id }),
  z.object({
    type: z.literal("thread.setArchived"),
    requestId: id.optional(),
    threadId: id,
    archived: z.boolean(),
    sendId: sendId.optional(),
  }),
  z.object({ type: z.literal("thread.delete"), requestId: id, threadId: id }),
  z.object({ type: z.literal("project.remove"), requestId: id, projectId: id }),
  /** Gives the project another name in MoonAgentic; its folder keeps its own. */
  z.object({
    type: z.literal("project.rename"),
    projectId: id,
    name: z.string().trim().min(1).max(120),
  }),
  z.object({ type: z.literal("project.setPinned"), projectId: id, pinned: z.boolean() }),
  z.object({ type: z.literal("project.setArchived"), projectId: id, archived: z.boolean() }),
  /** Puts the projects in this order in the menu, shared across every device. */
  z.object({ type: z.literal("project.reorder"), order: z.array(id).max(500) }),
  /** Changes the defaults of every device: those not given stay. */
  z.object({
    type: z.literal("defaults.set"),
    permissionMode: z.enum(PERMISSION_MODES).optional(),
    isolated: z.boolean().optional(),
  }),
  /** One role's mascot in reviews, for every device; null puts back its own. */
  z.object({
    type: z.literal("roleMascots.set"),
    job: z.enum(ROLE_JOBS),
    look: z.object({ phase: z.enum(ROLE_PHASES), color: z.enum(ROLE_COLORS) }).nullable(),
  }),
  /** Its icon and tint in MoonAgentic; null puts back the folder, or the usual tint. */
  z.object({
    type: z.literal("project.setLook"),
    projectId: id,
    icon: z
      .string()
      .trim()
      .min(1)
      .max(MAX_PROJECT_ICON)
      // One glyph or a few letters: no spaces, no control characters.
      .regex(/^[^\s\p{Cc}]+$/u)
      .nullable(),
    color: z.enum(PROJECT_COLORS).nullable(),
  }),
  /**
   * What the project's threads do when a model's quota runs out. Each part left out stays as
   * it is.
   */
  z.object({
    type: z.literal("project.setQuotaRules"),
    projectId: id,
    resume: z.boolean().optional(),
    fallback: z
      .object({
        on: z.boolean(),
        back: z.boolean(),
        models: z
          .array(z.object({ agentId: id, model: id }))
          .max(MAX_FALLBACK_MODELS)
          .refine(
            (list) => new Set(list.map((m) => `${m.agentId}\u0000${m.model}`)).size === list.length,
            "Modèle en double.",
          ),
      })
      .optional(),
  }),
  /** « Supprimer après la fusion »: whether a thread's branch goes once its PR is merged. */
  z.object({ type: z.literal("project.setDeleteMerged"), projectId: id, on: z.boolean() }),
  /** « Mettre à jour depuis GitHub »: whether the project's folder follows GitHub by itself. */
  z.object({ type: z.literal("project.setAutoPull"), projectId: id, on: z.boolean() }),
  /** « Relire automatiquement les PR »: runs `/revue` on open PRs and publishes MoonAgentic Review on GitHub. */
  z.object({ type: z.literal("project.setAutoReview"), projectId: id, on: z.boolean() }),
  /** The installed skills: answered with skills. */
  z.object({ type: z.literal("skills.list"), requestId: id }),
  /**
   * Reads the skills of a GitHub repository: `owner/name`, its address (a folder of it too),
   * a skills.sh page or an `npx skills add` line. Answered with skillsFound.
   */
  z.object({ type: z.literal("skills.find"), requestId: id, source: z.string().min(1).max(500) }),
  /** Installs skills found with skills.find, for every project or one, in these agents' folders. */
  z.object({
    type: z.literal("skills.install"),
    requestId: id,
    repo: z.string().regex(SKILL_REPO),
    ref: z.string().regex(SKILL_REF).optional(),
    paths: z.array(z.string().max(500)).min(1).max(50),
    projectId: id.optional(),
    agents: z.array(z.enum(SKILL_AGENTS)).min(1),
  }),
  /** Gives an installed skill to these agents only: copies it in or takes it out of their folders. */
  z.object({
    type: z.literal("skills.setAgents"),
    requestId: id,
    name: skillName,
    projectId: id.optional(),
    agents: z.array(z.enum(SKILL_AGENTS)).min(1),
  }),
  /** Moves an installed skill to every project (`to` left out) or to one project. */
  z.object({
    type: z.literal("skills.move"),
    requestId: id,
    name: skillName,
    projectId: id.optional(),
    to: id.optional(),
  }),
  /** Installs a skill from GitHub again, from where it came. */
  z.object({
    type: z.literal("skills.update"),
    expected: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    requestId: id,
    name: skillName,
    projectId: id.optional(),
  }),
  /**
   * Looks on GitHub for a newer version of the skills installed from there (one of them when
   * named): answered with skills, each holding what was found in `latest`.
   */
  z.object({
    type: z.literal("skills.checkUpdates"),
    requestId: id,
    name: skillName.optional(),
    projectId: id.optional(),
  }),
  /** Removes an installed skill from every agent's folder. */
  z.object({
    type: z.literal("skills.remove"),
    requestId: id,
    name: skillName,
    projectId: id.optional(),
  }),
  /** Says where a command that installs skills would run, before it runs: skillCommand. */
  z.object({
    type: z.literal("skills.preview"),
    requestId: id,
    command: skillCommand,
    projectId: id.optional(),
  }),
  /**
   * Runs a command that installs skills, as shown by skills.preview, in the project's folder
   * or the home folder. Its output comes as skillRun; answered with done once started.
   */
  z.object({
    type: z.literal("skills.run"),
    requestId: id,
    runId: id,
    command: skillCommand,
    projectId: id.optional(),
    /** The user said they trust a command that is not a known installer: see SkillCommandCheck. */
    confirmed: z.boolean().optional(),
  }),
  /** Types a line into a running command, for a question it asks. */
  z.object({
    type: z.literal("skills.runInput"),
    runId: id,
    text: z.string().max(2000),
    /** Closes the command's input after the answer: it goes on with its defaults. */
    end: z.boolean().optional(),
  }),
  /** Stops a running command. */
  z.object({ type: z.literal("skills.runStop"), runId: id }),
  /** Puts away an ended command, shown in the settings until then. */
  z.object({ type: z.literal("skills.runDismiss"), runId: id }),
  /** Files an installed skill under another usage: answered with skills. */
  z.object({
    type: z.literal("skills.setUsage"),
    requestId: id,
    name: skillName,
    projectId: id.optional(),
    usage: z.enum(SKILL_USAGES),
  }),
  /** Puts the project on hold, or lets it go on; see {@link Project.paused}. */
  z.object({ type: z.literal("project.setPaused"), projectId: id, paused: z.boolean() }),
  /** What the project gives its agents, read from its folder: answered with projectSetup. */
  z.object({ type: z.literal("project.setup"), requestId: id, projectId: id }),
  /** Writes `AGENTS.md` at the project's root. */
  z.object({
    type: z.literal("project.saveRules"),
    expected: setupText.optional(),
    requestId: id,
    projectId: id,
    text: setupText,
  }),
  /** Saves the project's shared memory notes, kept in MoonAgentic across agents and worktrees. */
  z.object({
    type: z.literal("project.saveMemory"),
    requestId: id,
    projectId: id,
    text: memoryText,
  }),
  /** Réglages › Mémoire: answered with `memory`, as the next four. */
  z.object({ type: z.literal("memory.list"), requestId: id }),
  /** Adds a note to MoonAgentic's shared memory: `global` (every project) or a project. */
  z.object({
    type: z.literal("memory.remember"),
    requestId: id,
    scope: id,
    text: z.string().trim().min(1).max(MAX_MEMORY_NOTE),
  }),
  /** Forgets one note, where it is kept. */
  z.object({
    type: z.literal("memory.forget"),
    requestId: id,
    entryId: z.string().min(1).max(400),
  }),
  /** Moves a note of MoonAgentic's shared memory to another scope. */
  z.object({
    type: z.literal("memory.move"),
    requestId: id,
    entryId: z.string().min(1).max(400),
    scope: id,
  }),
  /** Has Claude Code read `AGENTS.md` too: `CLAUDE.md` imports it, made if need be. */
  z.object({ type: z.literal("project.linkClaude"), requestId: id, projectId: id }),
  /** Writes a `/` command, `.moonagentic/commands/<name>.md`; `previous`: its old name. */
  z.object({
    type: z.literal("project.saveCommand"),
    requestId: id,
    projectId: id,
    name: setupName,
    previous: setupName.optional(),
    description: setupLine,
    template: setupText.refine((t) => t.trim().length > 0),
  }),
  z.object({
    type: z.literal("project.removeCommand"),
    requestId: id,
    projectId: id,
    name: setupName,
  }),
  /**
   * Writes a skill: the one at `path` when given (one of the project's), else a new one in
   * `.claude/skills/<name>/SKILL.md` and `.agents/skills/<name>/SKILL.md`.
   */
  z.object({
    type: z.literal("project.saveSkill"),
    requestId: id,
    projectId: id,
    path: z.string().max(300).optional(),
    // As agents name them; a new one also needs a lower-case name, its folder's.
    name: z.string().regex(/^[A-Za-z0-9][\w.:-]{0,63}$/, "Un nom sans espace."),
    description: setupLine.refine((d) => d.length > 0, "Décris-la en une ligne."),
    body: setupText,
  }),
  /** Removes a project skill's `SKILL.md`; its folder goes too when nothing else is in it. */
  z.object({
    type: z.literal("project.removeSkill"),
    requestId: id,
    projectId: id,
    path: z.string().max(300),
  }),
  /** Sets the code projects are locked with, or changes it: then the current one is needed. */
  z.object({
    type: z.literal("lock.setPin"),
    requestId: id,
    pin: z.string().regex(/^\d{6}$/),
    current: z.string().max(20).optional(),
  }),
  /** Locks a project, for every device, until the code is given. */
  z.object({ type: z.literal("lock.project"), requestId: id, projectId: id }),
  z.object({
    type: z.literal("lock.unlock"),
    requestId: id,
    projectId: id,
    pin: z.string().max(20),
  }),
  /**
   * Checks the lock code and changes nothing: what a device asks before it shows its own
   * screen again, once locked as a whole.
   */
  z.object({ type: z.literal("lock.check"), requestId: id, pin: z.string().max(20) }),
  /** Clears the lock code and unlocks every project (computer only). */
  z.object({ type: z.literal("lock.reset"), requestId: id }),
  /** Asks for Web Push's key, and whether this browser is reached already; see `pushState`. */
  z.object({
    type: z.literal("push.state"),
    requestId: id,
    endpoint: z.string().max(2048).optional(),
  }),
  /** This browser wants notifications while MoonAgentic is closed, except for those projects. */
  z.object({
    type: z.literal("push.subscribe"),
    requestId: id,
    endpoint: z.string().url().max(2048),
    p256dh: z.string().min(1).max(200),
    auth: z.string().min(1).max(100),
    muted: z.array(id).max(MAX_MUTED_PROJECTS),
  }),
  z.object({
    type: z.literal("push.unsubscribe"),
    requestId: id,
    endpoint: z.string().max(2048),
  }),
  /** Makes a bot, from a template or not; answered with `created` and the bot's id. */
  z.object({
    type: z.literal("bot.create"),
    requestId: id,
    name: z.string().trim().min(1).max(BOT_NAME_MAX),
    shape: z.enum(BOT_SHAPES),
    color: z.enum(BOT_COLORS),
    template: id.optional(),
  }),
  /** Changes a bot; what is not given stays. Hermes keeps his name and his look. */
  z.object({
    type: z.literal("bot.update"),
    requestId: id,
    botId: id,
    name: z.string().trim().min(1).max(BOT_NAME_MAX).optional(),
    shape: z.enum(BOT_SHAPES).optional(),
    color: z.enum(BOT_COLORS).optional(),
    personality: z.string().max(BOT_PERSONALITY_MAX).optional(),
    accesses: z.array(z.enum(BOT_ACCESSES)).max(BOT_ACCESSES.length).optional(),
    permission: z.enum(["ask", "full"]).optional(),
    pinned: z.boolean().optional(),
    hidden: z.boolean().optional(),
    /** Its section of the list; null takes it out of one. */
    section: z.string().trim().min(1).max(40).nullable().optional(),
    notify: z.boolean().optional(),
    unread: z.boolean().optional(),
    /** A model as Hermes lists it (`provider:model`): its conversation's and its routines'. */
    model: z.string().trim().min(1).max(300).optional(),
  }),
  /** Deletes a bot, its Hermes profile with its memory and routines; its folder stays. */
  z.object({ type: z.literal("bot.delete"), requestId: id, botId: id }),
  /** Makes the bot again where its Hermes profile could not be made. */
  z.object({ type: z.literal("bot.retry"), requestId: id, botId: id }),
  /** Asks for a bot's routines; answered with `botRoutines`. */
  z.object({ type: z.literal("bot.routines"), requestId: id, botId: id }),
  /** Turns a routine on or off. */
  z.object({
    type: z.literal("bot.routineActive"),
    expected: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    requestId: id,
    botId: id,
    routineId: id,
    active: z.boolean(),
  }),
  /** Deletes a routine. */
  z.object({ type: z.literal("bot.routineDelete"), requestId: id, botId: id, routineId: id }),
  /** Runs a routine now, at Hermes's next tick. */
  z.object({ type: z.literal("bot.routineRun"), requestId: id, botId: id, routineId: id }),
  /** Asks what a bot wrote in its folder; answered with `botFiles`. */
  z.object({ type: z.literal("bot.files"), requestId: id, botId: id }),
  /** Asks what a bot runs on; answered with `botSettings`. */
  z.object({ type: z.literal("bot.settings"), requestId: id, botId: id }),
  /** Asks for the templates to make a bot from; answered with `botTemplates`. */
  z.object({ type: z.literal("bot.templates"), requestId: id }),
  /** Keeps a bot as a template of the user's (« Partager comme modèle »). */
  z.object({ type: z.literal("bot.share"), requestId: id, botId: id }),
  /** Removes one of the user's templates. */
  z.object({ type: z.literal("bot.templateDelete"), requestId: id, templateId: id }),
  /** The bots' page opened: Hermes himself is made the first time; answered with `done`. */
  z.object({ type: z.literal("bots.open"), requestId: id }),
  /** Reads a file of a bot's folder, by its path in its library; answered with `botFile`. */
  z.object({
    type: z.literal("bot.readFile"),
    requestId: id,
    botId: id,
    path: z.string().min(1).max(4096),
  }),
  /** Asks for Hermes's state; answered with `hermes`. */
  z.object({ type: z.literal("hermes.get") }),
  /** Gives Hermes an access, or a new one in place of the old one. */
  z.object({ type: z.literal("hermes.connect"), requestId: id }),
  /** Takes Hermes's access away: its next call is refused. */
  z.object({ type: z.literal("hermes.cut"), requestId: id }),
  /**
   * Changes what Hermes may do and what is told on Discord; those not given stay. `webhook`
   * is a Discord webhook address, or null to stop the notices.
   */
  z.object({
    type: z.literal("hermes.set"),
    requestId: id,
    allow: z
      .object({
        coordinators: z.boolean(),
        threads: z.boolean(),
        requests: z.boolean(),
      })
      .partial()
      .optional(),
    notify: z
      .object({ done: z.boolean(), waiting: z.boolean(), prReady: z.boolean() })
      .partial()
      .optional(),
    webhook: z.string().max(500).nullable().optional(),
  }),
  /** Sends a test message to the Discord webhook. */
  z.object({ type: z.literal("hermes.test"), requestId: id }),
  /** Looks at Hermes's gateway now, and starts it if it stopped. */
  z.object({ type: z.literal("hermes.gateway"), requestId: id }),
  /** Writes Hermes's `mcp_servers` entry again and restarts its gateway. */
  z.object({ type: z.literal("hermes.install"), requestId: id }),
  /** Sets Hermes's default model, a model as Hermes lists it (`provider:model`). */
  z.object({
    type: z.literal("hermes.setModel"),
    requestId: id,
    model: z.string().trim().min(1).max(300),
  }),
  /** Looks for a newer version of MoonAgentic now. */
  z.object({ type: z.literal("app.check") }),
  /** Installs the version downloaded: once no thread is at work, or at once. */
  z.object({
    type: z.literal("app.install"),
    when: z.enum(["idle", "now"]),
    version: z.string().min(1).max(100).optional(),
    notBefore: z.number().int().positive().optional(),
  }),
  /** Takes back an install that waits for the threads to finish. */
  z.object({ type: z.literal("app.cancel") }),
  /** Changes how the app looks for versions and runs; those not given stay. */
  z.object({
    type: z.literal("app.settings"),
    checks: z.boolean().optional(),
    notify: z.boolean().optional(),
    openAtLogin: z.boolean().optional(),
    preventSleep: z.boolean().optional(),
    retrySave: z.literal(true).optional(),
    sleepPolicy: z.enum(["always", "work", "ac", "work-ac"]).optional(),
  }),
  /**
   * Lists the artifacts agents published and those of the threads' own branches, of one
   * project when given; see `artifacts`.
   */
  z.object({ type: z.literal("artifacts.list"), requestId: id, projectId: id.optional() }),
  /**
   * Asks for an address to show one artifact; see `artifactLink`. A published one is named by
   * its id, and shown at its latest version unless one is asked for.
   */
  z.object({
    type: z.literal("artifacts.open"),
    requestId: id,
    threadId: id,
    path: z.string().min(1).max(4096),
    artifactId: id.optional(),
    version: z.number().int().min(1).optional(),
  }),
  /**
   * Deletes artifacts from the list, answered with the list as it is then (of one project
   * when given). A published one goes with every version; a file of a thread's branch stays
   * in that branch, left out of the list until it is written again.
   */
  z.object({
    type: z.literal("artifacts.delete"),
    requestId: id,
    projectId: id.optional(),
    items: z
      .array(
        z.object({
          threadId: id,
          path: z.string().min(1).max(4096),
          artifactId: id.optional(),
        }),
      )
      .min(1)
      .max(300),
  }),
  /** Whether pages may load the few known libraries and fonts from the internet. */
  z.object({ type: z.literal("artifacts.setLibraries"), on: z.boolean() }),
  /** Where each kind of notice goes, the quiet hours and the summary of the day. */
  z.object({
    type: z.literal("notifications.set"),
    settings: notificationSettingsSchema,
    changeId: z
      .string()
      .regex(/^(?:[\da-f]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i)
      .optional(),
  }),
  /**
   * Asks for an address to see a file an answer of this thread names, as the agent wrote it
   * (a path of the computer, `file:///…`, or relative to the thread's folder); see `fileLink`.
   */
  z.object({
    type: z.literal("file.open"),
    requestId: id,
    threadId: id,
    ref: z.string().min(1).max(4096),
  }),
  /** Lists the project repository's `moon/*` branches; see `projectBranches`. */
  z.object({ type: z.literal("project.branches"), requestId: id, projectId: id }),
  /**
   * Deletes these `moon/*` branches, each only if it is still merged and no thread uses it
   * when the server looks again; see `branchesDeleted`.
   */
  z.object({
    type: z.literal("project.deleteBranches"),
    requestId: id,
    projectId: id,
    branches: z.array(z.string().min(1).max(300)).min(1).max(500),
  }),
  /**
   * Looks for project files to mention with `@`, in the thread's folder when given. `limit`
   * asks for more than the few a menu shows: with no query, the project's files from the
   * shallowest, for its tree.
   */
  z.object({
    type: z.literal("files.search"),
    requestId: id,
    projectId: id,
    threadId: id.optional(),
    query: z.string().max(500),
    limit: z.number().int().min(1).max(MAX_FILE_RESULTS).optional(),
  }),
  z
    .object({
      type: z.literal("composer.context"),
      requestId: id,
      projectId: id,
      threadId: id.optional(),
      words: z.array(z.string().max(512).regex(/^[@$]/)).max(100),
    })
    .strict(),
  /** Lists the skills and project commands of the thread's folder, or the project's. */
  z.object({
    type: z.literal("composer.catalog"),
    requestId: id,
    projectId: id,
    threadId: id.optional(),
  }),
  /** Counts the messages written each day over the last `days` days, for the home page. */
  z.object({
    type: z.literal("activity"),
    requestId: id,
    /** The device's `Date#getTimezoneOffset()`, in minutes, so days end at its midnight. */
    tzOffset: z.number().int().min(-900).max(900),
    days: z.number().int().min(1).max(400),
  }),
  /** What the agents' turns used each day over the last `days` days (Réglages › Utilisation). */
  z.object({
    type: z.literal("usage"),
    requestId: id,
    /** The device's `Date#getTimezoneOffset()`, in minutes, so days end at its midnight. */
    tzOffset: z.number().int().min(-900).max(900),
    /** Optional IANA time zone so DST transitions keep historical turns on their true local day. */
    timeZone: z.string().min(1).max(100).optional(),
    days: z.number().int().min(1).max(400),
  }),
  /** Finds messages containing the text, in every thread. */
  z.object({
    type: z.literal("search"),
    requestId: id,
    query: z
      .string()
      .trim()
      .min(2)
      .max(MAX_SEARCH_CHARS * 2)
      .refine((s) => [...s].length <= MAX_SEARCH_CHARS, "La recherche est trop longue."),
    /** Only in this conversation: a bot's, which the search everywhere leaves out. */
    threadId: id.optional(),
  }),
  /** Stars or unstars one model, so two devices editing favorites never overwrite each other. */
  z.object({
    type: z.literal("favorites.toggle"),
    agentId: id,
    model: id,
    starred: z.boolean(),
  }),
  /** Puts the favorites in this order: the wheel of the composer shows them so. */
  z.object({
    type: z.literal("favorites.reorder"),
    order: z.array(z.object({ agentId: id, model: id }).strict()).max(500),
  }),
  /** Gives the agent its moon, or none (`null`): it then keeps its logo or letters. */
  z.object({
    type: z.literal("agent.setMascot"),
    agentId: id,
    mascot: z
      .object({ shape: z.enum(MASCOT_SHAPES), color: z.enum(MASCOT_COLORS) })
      .strict()
      .nullable(),
  }),
  z.object({ type: z.literal("mcp.add"), requestId: id, server: McpServerInput }),
  z.object({ type: z.literal("mcp.setEnabled"), id, enabled: z.boolean() }),
  /** Says who gets the server: which projects (`null` for all of them), and which roles. */
  z.object({
    type: z.literal("mcp.setScope"),
    id,
    projectIds: z.array(id).max(500).nullable(),
    /** With `projectIds` at `null`: the projects left out of all of them. */
    exceptProjectIds: z.array(id).max(500).optional(),
    allRoles: z.boolean(),
  }),
  z.object({ type: z.literal("mcp.remove"), id }),
  /** Says which agents get the server: `null` for every agent. */
  z.object({
    type: z.literal("mcp.setAgents"),
    id,
    agentIds: z.array(id).max(100).nullable(),
  }),
  /** Starts the server briefly to list its tools; answered with `mcpTools`. */
  z.object({ type: z.literal("mcp.tools"), requestId: id, id }),
  /**
   * Starts the agent briefly to learn which models it offers, and whether it is ready.
   * Without a project, it starts in the user's home folder.
   */
  z.object({ type: z.literal("agent.discover"), agentId: id, projectId: id.optional() }),
  z.object({
    type: z.literal("agent.addCustom"),
    requestId: id,
    agent: z.object({
      name: z.string().trim().min(1).max(60),
      command: z.string().trim().min(1).max(4096),
      args: z.array(z.string().max(4096)).max(50),
    }),
  }),
  z.object({ type: z.literal("agent.removeCustom"), agentId: id }),
  /** Reads each agent's subscription quotas again now, or only this agent's. */
  z.object({ type: z.literal("quotas.refresh"), requestId: id, agentId: id.optional() }),
  /** Asks what `git` and `gh` know of GitHub on the machine running MoonAgentic. */
  z.object({ type: z.literal("github.status"), requestId: id }),
  /** Lists the repositories the signed-in account can reach, last pushed first. */
  z.object({ type: z.literal("github.repos"), requestId: id }),
  /**
   * Starts « Se connecter à GitHub »: the reply holds a code to type on github.com, and a
   * `githubLogin` message follows once the user said yes there, or no, or let it expire.
   */
  z.object({ type: z.literal("github.login"), requestId: id }),
  /** Stops a sign-in still waiting for the user on GitHub. */
  z.object({ type: z.literal("github.loginCancel"), requestId: id }),
  /** Forgets MoonAgentic's own GitHub sign-in; `gh`'s, if any, is left alone. */
  z.object({ type: z.literal("github.logout"), requestId: id }),
  /** Where new projects go, and the git folders already on the machine. */
  z.object({ type: z.literal("local.clones"), requestId: id }),
  /** Asks GitHub for the pull request of a thread's branch, with its checks. */
  z.object({ type: z.literal("workspace.pr"), requestId: id, threadId: id }),
  /**
   * Merges the pull request of a thread's branch, if its last commit is still `head`: what
   * the user saw is what gets merged.
   */
  z.object({
    type: z.literal("workspace.mergePr"),
    /** User saw that no checks ran before confirming this merge. */
    allowUntested: z.literal(true).optional(),
    requestId: id,
    threadId: id,
    number: z.number().int().positive(),
    head: z.string().regex(/^[0-9a-f]{40,64}$/),
  }),
  /** The open review remarks of the pull request of a thread's branch, as GitHub has them. */
  z.object({ type: z.literal("workspace.prRemarks"), requestId: id, threadId: id }),
  /**
   * Sends the thread's agent the review remarks picked among those, by GitHub's ids: the
   * server reads them again from GitHub rather than take their words from the client.
   */
  z.object({
    type: z.literal("workspace.sendRemarks"),
    requestId: id,
    threadId: id,
    ids: z.array(z.string().min(1).max(200)).min(1).max(100),
  }),
  /**
   * « Réglé »: a remark of the thread's pull request is done with. A conversation is resolved
   * on GitHub; a review, which GitHub cannot resolve, is kept settled in MoonAgentic. Answered
   * with prRemarks, read again.
   */
  z.object({
    type: z.literal("workspace.settleRemark"),
    requestId: id,
    threadId: id,
    id: z.string().min(1).max(200),
  }),
  /** Asks GitHub for the state of the pull request at this address, to draw its link. */
  z.object({
    type: z.literal("github.pr"),
    requestId: id,
    url: z.string().max(500),
  }),
  /**
   * Clones a GitHub repository into a new folder, `parent/name`, and makes it a project.
   * `repo` is `owner/name` or its address on github.com.
   */
  /**
   * The project « Discussions »: a folder of its own where a conversation goes when no project
   * exists yet, so the home page's composer can be used at once. Made the first time.
   */
  z.object({ type: z.literal("project.discussions"), requestId: id }),
  z.object({
    type: z.literal("project.clone"),
    requestId: id,
    repo: z.string().trim().min(3).max(500),
    parent: z.string().trim().min(1).max(4096),
    name: z.string().trim().min(1).max(120).optional(),
  }),
  /** Plans a task: at an hour, after another task, or kept without a date. */
  z.object({
    type: z.literal("planner.add"),
    requestId: id,
    text: z.string().trim().min(1).max(PLANNER_TEXT_MAX),
    projectId: id,
    at: plannerAt.optional(),
    repeat: z.enum(PLANNER_REPEATS).optional(),
    after: id.optional(),
    priority: z.enum(PLANNER_PRIORITIES).optional(),
    agentId: id.optional(),
    model: z.string().trim().min(1).max(300).optional(),
    access: z.enum(PLANNER_ACCESSES),
  }),
  /** A procedure only references earlier stages of the same request. */
  z.object({
    type: z.literal("planner.procedure"),
    requestId: id,
    projectId: id,
    at: plannerAt,
    stages: z
      .array(
        z
          .object({
            text: z.string().trim().min(1).max(PLANNER_TEXT_MAX),
            after: z.number().int().min(0).optional(),
            pause: z.boolean(),
            agentId: id.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(30),
  }),
  /** Changes a task that has not left yet; `null` takes a value out. */
  z.object({
    type: z.literal("planner.update"),
    expected: z.string().max(4096).optional(),
    requestId: id,
    id,
    text: z.string().trim().min(1).max(PLANNER_TEXT_MAX).optional(),
    at: plannerAt.nullable().optional(),
    repeat: z.enum(PLANNER_REPEATS).nullable().optional(),
    after: id.nullable().optional(),
    priority: z.enum(PLANNER_PRIORITIES).optional(),
    paused: z.boolean().optional(),
  }),
  /** Starts a task now (« Lancer maintenant », « Relancer »). */
  z.object({ type: z.literal("planner.run"), requestId: id, id }),
  /** Takes a task out of the Planner; the thread it opened stays. */
  z.object({ type: z.literal("planner.delete"), requestId: id, id }),
  /**
   * Answers a permission request. `followUp` is what the user says with a refusal: the
   * server sends it as their next message once the turn that asked is over, since no
   * message can go to an agent still at work.
   */
  z.object({
    type: z.literal("permission.respond"),
    threadId: id,
    itemId: id,
    optionId: id,
    followUp: z.string().trim().min(1).max(4000).optional(),
    sendId: sendId.optional(),
  }),
  /** Answers a question the agent holds its turn on: one answer per question, in order. */
  z.object({
    type: z.literal("question.respond"),
    threadId: id,
    itemId: id,
    answers: z
      .array(
        z.object({
          picks: z.array(z.string().max(500)).max(12),
          text: z.string().max(4000).optional(),
        }),
      )
      .min(1)
      .max(8),
    sendId: sendId.optional(),
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;
