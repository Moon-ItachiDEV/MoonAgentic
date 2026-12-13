// Permission requests, auto-approval rules, elicitation forms, and user confirmations for Hub.
import { randomUUID } from "node:crypto";
import type * as acp from "@agentclientprotocol/sdk";
import {
  type AccessComparison,
  type Item,
  type PendingQuestion,
  type PendingRequest,
  type PermissionMode,
  type QuestionAnswer,
  type ServerMessage,
  type Thread,
} from "@moonagentic/protocol";
import type { ActivityLog } from "../activity-log.ts";
import type { AgentCatalog } from "../catalog.ts";
import { plainLabel } from "../labels.ts";
import {
  editInsideFolder,
  grantKeys,
  readOnlyCall,
  THREAD_GRANT_OPTION,
} from "../permission-rules.ts";
import { formContent, formQuestions, type FormQuestions } from "../questions.ts";
import type { Store } from "../store.ts";
import {
  COORDINATOR_ALLOWED,
  OWN_THREAD_TOOL,
  OWN_TOOL,
  REVIEWER_ALLOWED,
  type ToolItem,
} from "./helpers.ts";

export interface PendingPermission {
  threadId: string;
  resolve: (r: acp.RequestPermissionResponse) => void;
  /** « Autoriser pour ce fil »: what it remembers, and the agent's own option it answers. */
  grant?: { key: string; optionId: string };
  /** The agent's own request, weighed again when the thread's access changes. */
  asked?: { request: acp.RequestPermissionRequest; folder?: string };
  /** A MoonAgentic confirmation (`confirmWithUser`) that passes on its own in full access. */
  allowInFull?: true;
}

export interface HubPermissionsHost {
  readonly store: Store;
  readonly catalog: AgentCatalog;
  readonly activity: () => ActivityLog;
  readonly turns: Map<string, Promise<void>>;
  readonly cancelled: Set<string>;
  readonly followUps: Map<string, string>;
  readonly toolNames: Map<string, Map<string, string>>;
  readonly coordinatorUrl: () => string | undefined;
  requireThread(threadId: string): Thread;
  isDiscussions(projectId: string): boolean;
  itemOf(threadId: string, itemId: string): Item | undefined;
  putItem(threadId: string, item: Item, hold?: boolean): void;
  updateThread(threadId: string, patch: Parameters<Store["updateThread"]>[1]): void;
  wrote(write: () => void): boolean;
  broadcast(message: ServerMessage): void;
  admit(): void;
  noticeWaiting(threadId: string): void;
  approvePlan(coordinatorId: string): boolean;
  cardTurn(threadId: string): string;
  upsertTool(threadId: string, update: acp.ToolCall | acp.ToolCallUpdate): void;
  noteToolName(threadId: string, update: acp.ToolCall | acp.ToolCallUpdate): void;
}

export class HubPermissions {
  private readonly host: HubPermissionsHost;
  readonly pendingPermissions = new Map<string, PendingPermission>();
  /** What « Autoriser pour ce fil » allowed, by thread: similar calls then pass without asking. */
  readonly threadGrants = new Map<string, Set<string>>();
  /**
   * Questions an agent holds its turn on, by item: each also waits in `pendingPermissions`,
   * so whatever cancels a permission request (a stop, the agent ending) cancels it too.
   */
  private readonly pendingForms = new Map<
    string,
    { form: FormQuestions; answer: (r: acp.CreateElicitationResponse) => void }
  >();

  constructor(host: HubPermissionsHost) {
    this.host = host;
  }

  hasWaiting(threadId: string): boolean {
    return [...this.pendingPermissions.values()].some((p) => p.threadId === threadId);
  }

  clearGrants(threadId: string): void {
    this.threadGrants.delete(threadId);
  }

  settleAll(): void {
    for (const threadId of new Set([...this.pendingPermissions.values()].map((p) => p.threadId))) {
      this.settlePermissions(threadId);
    }
  }

  /** Every permission request still waiting for the user, oldest first. */
  pendingRequests(): PendingRequest[] {
    return [...this.pendingPermissions].flatMap(([itemId, pending]): PendingRequest[] => {
      const item = this.host.itemOf(pending.threadId, itemId);
      if (item?.kind !== "permission" || item.outcome !== null) return [];
      return [
        {
          threadId: pending.threadId,
          itemId,
          title: item.title,
          options: item.options,
          at: item.at,
        },
      ];
    });
  }

  /** Every question an agent holds its turn on, oldest first. */
  pendingQuestions(): PendingQuestion[] {
    return [...this.pendingForms.keys()].flatMap((itemId): PendingQuestion[] => {
      const threadId = this.pendingPermissions.get(itemId)?.threadId;
      const item = threadId ? this.host.itemOf(threadId, itemId) : undefined;
      if (!threadId || item?.kind !== "tool" || item.form !== "open" || !item.questions) return [];
      return [{ threadId, itemId, questions: item.questions, at: item.at }];
    });
  }

  broadcastRequests(): void {
    this.host.broadcast({ type: "requests", requests: this.pendingRequests() });
    this.host.broadcast({ type: "questions", questions: this.pendingQuestions() });
  }

  /** Explain the same checks as a real agent call without submitting a tool,
   * consuming plan approval, installing grants or resolving pending requests. */
  compareAccess(threadId: string): AccessComparison[] {
    const thread = this.host.requireThread(threadId);
    const helper = thread.helper ? this.host.store.getThread(thread.helper) : undefined;
    const people =
      helper && !helper.archived && helper.projectId === thread.projectId
        ? [thread, helper]
        : [thread];
    return people.map((person) => {
      const planning = this.host.catalog.planning(person);
      const actions: AccessComparison["actions"] = [];
      const compare = (
        title: string,
        rule: string,
        request?: acp.RequestPermissionRequest,
        folder?: string,
        allowFull = false,
      ) => {
        const evaluate = (permissionMode: PermissionMode) => {
          if (allowFull) return !planning && permissionMode === "full" ? "automatic" : "ask";
          if (!request || request.toolCall.kind === "switch_mode") return "unknown";
          return this.passesOnItsOwn({ ...person, permissionMode }, request, folder)
            ? "automatic"
            : "ask";
        };
        actions.push({
          title,
          rule,
          result: {
            supervised: evaluate("supervised"),
            edits: evaluate("edits"),
            full: evaluate("full"),
          },
        });
      };
      for (const [title, kind, rawInput, rule] of [
        ["Lire README.md", "read", { path: "README.md" }, "Lecture simple, sous réserve du rôle."],
        [
          "Modifier README.md",
          "edit",
          { path: "README.md" },
          "Écriture dans le dossier du fil. Les éditions automatiques vérifient les chemins réels.",
        ],
        [
          "Modifier un fichier hors projet",
          "edit",
          { path: "../notes.md" },
          "Le profil Éditions auto se limite au dossier de travail.",
        ],
        [
          "Consulter le journal Git",
          "execute",
          { command: "git log" },
          "Commande de lecture reconnue, limitée pour le coordinateur.",
        ],
        [
          "Exécuter les tests du projet",
          "execute",
          { command: "pnpm test" },
          "Une commande peut écrire et ne relève pas des éditions automatiques.",
        ],
      ] as const) {
        const request: acp.RequestPermissionRequest = {
          sessionId: "comparison",
          toolCall: { toolCallId: randomUUID(), title, kind, rawInput },
          options: [{ name: "Autoriser", kind: "allow_once", optionId: "allow" }],
        };
        const restriction = this.readOnlyDenied(person, request);
        const keys = grantKeys(request.toolCall);
        const granted =
          !!keys?.length && keys.every((k) => this.threadGrants.get(person.id)?.has(k));
        compare(
          title,
          planning
            ? "En mode plan, seules les lectures compatibles avec le rôle passent directement."
            : restriction
              ? "Le rôle de cette mission limite les opérations automatiques."
              : granted
                ? "Un accord pour ce fil couvre déjà cet exemple."
                : rule,
          request,
        );
      }
      for (const [id, pending] of this.pendingPermissions) {
        if (pending.threadId !== person.id) continue;
        const item = this.host.itemOf(person.id, id);
        if (item?.kind !== "permission" || item.outcome !== null) continue;
        compare(
          `En attente · ${item.title}`,
          "La modification du profil réévalue immédiatement cette demande.",
          pending.asked?.request,
          pending.asked?.folder,
          !!pending.allowInFull,
        );
      }
      compare(
        "Outils des connecteurs",
        "Le serveur et l’agent contrôlent chaque appel. Leur disponibilité ne vaut pas autorisation.",
      );
      return {
        threadId: person.id,
        agentId: person.agentId,
        current: person.permissionMode,
        planning,
        actions,
      };
    });
  }
  setPermissionMode(threadId: string, permissionMode: PermissionMode): void {
    const thread = this.host.requireThread(threadId);
    this.host.updateThread(threadId, { permissionMode });
    const targets = [threadId];
    const helper = thread.helper ? this.host.store.getThread(thread.helper) : undefined;
    if (helper && !helper.archived) {
      this.host.updateThread(helper.id, { permissionMode });
      targets.push(helper.id);
    }
    // What already waits is weighed again: a request the new access lets through is answered
    // now, as it would have been had it been asked after the change, instead of being shown
    // to the user again.
    this.answerWhatNowPasses(targets);
  }

  /** Answers the open requests of these threads that their access now lets through. */
  private answerWhatNowPasses(threadIds: string[]): void {
    for (const [itemId, pending] of this.pendingPermissions) {
      if (!threadIds.includes(pending.threadId)) continue;
      const thread = this.host.store.getThread(pending.threadId);
      if (!thread) continue;
      if (pending.allowInFull) {
        const planning = this.host.catalog.planning(thread);
        if (!planning && thread.permissionMode === "full") {
          this.respondToPermission(pending.threadId, itemId, "allow", undefined, true);
        }
        continue;
      }
      if (!pending.asked) continue;
      const optionId = this.passesOnItsOwn(thread, pending.asked.request, pending.asked.folder);
      // An agent's option spelled like « Autoriser pour ce fil » must not grant anything.
      if (optionId && optionId !== THREAD_GRANT_OPTION) {
        this.respondToPermission(pending.threadId, itemId, optionId, undefined, true);
      }
    }
  }

  /**
   * Answers a permission request. `followUp`, the user's own words with a refusal, goes
   * to the agent as their next message as soon as the turn that asked is over.
   */
  respondToPermission(
    threadId: string,
    itemId: string,
    optionId: string,
    followUp?: string,
    /** Answered by MoonAgentic, the thread's new access letting it through: not by the user. */
    auto = false,
  ): void {
    const pending = this.pendingPermissions.get(itemId);
    const item = this.host.itemOf(threadId, itemId);
    if (!pending || pending.threadId !== threadId || item?.kind !== "permission") {
      throw new Error("Cette demande n'attend plus de réponse.");
    }
    if (!item.options.some((o) => o.optionId === optionId)) throw new Error("Choix inconnu.");
    this.pendingPermissions.delete(itemId);
    this.host.activity().permission(
      this.host.store.getThread(threadId),
      item,
      item.options.find((o) => o.optionId === optionId),
      auto,
    );
    if (optionId === THREAD_GRANT_OPTION && pending.grant) {
      const grants = this.threadGrants.get(threadId) ?? new Set<string>();
      grants.add(pending.grant.key);
      this.threadGrants.set(threadId, grants);
    }
    if (followUp?.trim() && this.host.turns.has(threadId)) {
      this.host.followUps.set(threadId, followUp.trim());
    }
    // The answer is given: the agent gets it even when the database refuses to write it,
    // which is then kept to be written later. A turn never waits on a lost answer.
    this.host.putItem(threadId, { ...item, outcome: optionId }, true);
    this.broadcastRequests();
    this.host.wrote(() => this.leaveWaiting(threadId));
    const answer =
      optionId === THREAD_GRANT_OPTION && pending.grant ? pending.grant.optionId : optionId;
    pending.resolve({ outcome: { outcome: "selected", optionId: answer } });
  }

  /** Answers a question the agent holds its turn on; the turn goes on with it. */
  respondToQuestion(threadId: string, itemId: string, answers: QuestionAnswer[]): void {
    const pending = this.pendingPermissions.get(itemId);
    const asked = this.pendingForms.get(itemId);
    const item = this.host.itemOf(threadId, itemId);
    if (!pending || !asked || pending.threadId !== threadId || item?.kind !== "tool") {
      throw new Error("Cette question n'attend plus de réponse.");
    }
    const content = formContent(asked.form, answers);
    if (asked.form.fields.some((f) => !(f.key in content) && !(f.custom && f.custom in content))) {
      throw new Error("Réponds à chaque question.");
    }
    this.pendingPermissions.delete(itemId);
    this.pendingForms.delete(itemId);
    // As for a permission: the answer goes to the agent whatever the database does with it.
    this.host.putItem(
      threadId,
      {
        ...item,
        form: "answered",
        status: "completed",
        answers: asked.form.fields.map((f) =>
          [content[f.key] ?? [], f.custom ? (content[f.custom] ?? []) : []].flat().join(", "),
        ),
      },
      true,
    );
    this.broadcastRequests();
    this.host.wrote(() => this.leaveWaiting(threadId));
    asked.answer({ action: "accept", content });
  }

  requestPermission(
    threadId: string,
    request: acp.RequestPermissionRequest,
    signal: AbortSignal,
    folder?: string,
  ): Promise<acp.RequestPermissionResponse> {
    const thread = this.host.requireThread(threadId);
    // « Arrêter » already pressed or request already aborted: answer cancelled immediately.
    if (this.host.cancelled.has(threadId) || signal.aborted) {
      return Promise.resolve({ outcome: { outcome: "cancelled" } });
    }
    if (request.toolCall.title) this.host.upsertTool(threadId, request.toolCall);
    this.host.noteToolName(threadId, request.toolCall);
    const passes = this.passesOnItsOwn(thread, request, folder);
    if (passes) return Promise.resolve({ outcome: { outcome: "selected", optionId: passes } });
    // A grant for this thread must never be translated into an agent-wide rule.
    const allow = request.options.find((o) => o.kind === "allow_once");
    const readOnlyDenied = this.readOnlyDenied(thread, request);
    const keys = grantKeys(
      request.toolCall,
      this.host.toolNames.get(threadId)?.get(request.toolCall.toolCallId),
    );
    // Only offer « Autoriser pour ce fil » for a single non-read-only action so a chained
    // command (`npm test && rm -rf dist`) cannot silently grant multiple programs at once.
    // Approving a plan is never granted once for the whole thread: each plan is read.
    // An agent whose own option already carries the id of « Autoriser pour ce fil » does not
    // get it: pressing that option of its (a refusal, maybe) must answer the agent, never grant.
    const grant =
      allow &&
      keys?.length === 1 &&
      !readOnlyDenied &&
      request.toolCall.kind !== "switch_mode" &&
      !request.options.some((o) => o.optionId === THREAD_GRANT_OPTION)
        ? { key: keys[0]!, optionId: allow.optionId }
        : undefined;
    const id = `permission:${randomUUID()}`;
    this.host.putItem(
      threadId,
      {
        id,
        kind: "permission",
        // What the user decides by reads as it is written: no character in it reorders or hides.
        title: plainLabel(request.toolCall.title ?? "") || "L'agent demande une autorisation",
        options: [
          ...(grant
            ? [
                {
                  optionId: THREAD_GRANT_OPTION,
                  scope: "thread" as const,
                  name: "Autoriser pour ce fil",
                  kind: "allow_always" as const,
                },
              ]
            : []),
          ...request.options.map((o) => ({
            optionId: o.optionId,
            name: plainLabel(o.name),
            kind: o.kind,
          })),
        ],
        outcome: null,
        at: Date.now(),
      },
      true,
    );
    // Asked from the agent's connection, which keeps an error to itself: a refused write
    // must not leave the question unasked. Between two turns, it is asked all the same, but
    // the thread is not said to wait: no turn would end that.
    if (this.host.turns.has(threadId)) {
      this.host.wrote(() => this.host.updateThread(threadId, { status: "waiting" }));
    }
    // Waiting for the user takes no place: the next turn in line may start.
    this.host.admit();
    return new Promise((resolve) => {
      const onAbort = () => {
        this.settlePermission(id);
        this.host.wrote(() => this.leaveWaiting(threadId));
      };
      const done = (response: acp.RequestPermissionResponse) => {
        signal.removeEventListener("abort", onAbort);
        resolve(response);
      };
      this.pendingPermissions.set(id, {
        threadId,
        resolve: done,
        ...(grant ? { grant } : {}),
        asked: { request, ...(folder !== undefined ? { folder } : {}) },
      });
      this.broadcastRequests();
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * A coordinator only reads and routes; a review's reviewer may also run read-only shell
   * checks (Codex reads files via execute). For them, what is not in their list waits on the
   * user, and so does a reviewer's command that does more than read, even in « Accès complet ».
   */
  private readOnlyDenied(thread: Thread, request: acp.RequestPermissionRequest): boolean {
    const reviewer = thread.role === "reviewer";
    const allowed =
      thread.kind === "coordinator" ? COORDINATOR_ALLOWED : reviewer ? REVIEWER_ALLOWED : undefined;
    if (!allowed) return false;
    const kind = request.toolCall.kind ?? "";
    if (!allowed.has(kind)) return true;
    return reviewer && kind === "execute" && !readOnlyCall(request.toolCall);
  }

  /**
   * The agent's own option that answers this request without asking the user, given the
   * thread's access as it is now; `undefined` when the user decides.
   */
  private passesOnItsOwn(
    thread: Thread,
    request: acp.RequestPermissionRequest,
    folder?: string,
  ): string | undefined {
    const threadId = thread.id;
    const planning = this.host.catalog.planning(thread);
    // Leaving plan mode is approving its plan: the user put the agent there to read the plan
    // first, so it waits for them even in « Accès complet ». Unless the user just said go to
    // the plan their coordinator showed: asking them again would be asking twice.
    if (planning && request.toolCall.kind === "switch_mode") {
      if (thread.kind !== "coordinator" || !this.host.approvePlan(threadId)) return undefined;
      return (
        request.options.find((o) => o.kind === "allow_once") ??
        request.options.find((o) => o.kind === "allow_always")
      )?.optionId;
    }
    const readOnlyDenied = this.readOnlyDenied(thread, request);
    // MoonAgentic's own tools are already limited by the server: asking the user before each
    // one would make them useless. The server itself asks before a thread outside full access
    // writes the shared memory (`confirmMemoryWrite`) or sends its branch to GitHub
    // (`openPullRequestForAgent`), whether its agent asked first or not: the agent's own
    // request for it is let through here, so the user is asked once.
    // An agent that does not name the tool is taken at its title, for a call of no known kind:
    // never a change of files nor a command.
    const named = this.host.toolNames.get(threadId)?.get(request.toolCall.toolCallId);
    const ownPattern = thread.kind === "coordinator" ? OWN_TOOL : OWN_THREAD_TOOL;
    const own =
      !!this.host.coordinatorUrl() &&
      (named !== undefined
        ? ownPattern.test(named)
        : ownPattern.test(request.toolCall.title ?? "") &&
          (!request.toolCall.kind || request.toolCall.kind === "other"));
    const allow =
      request.options.find((o) => o.kind === "allow_once") ??
      request.options.find((o) => o.kind === "allow_always");
    // In « Demande d'abord », a call that only reads passes (a review reads thirty files),
    // and so does one like a call the user allowed « pour ce fil ». In « Éditions auto »,
    // edits whose every target stays inside the thread's folder pass too (never commands,
    // never `.git`, never outside a project). A coordinator runs no command, even one that
    // reads, unless the user gave it « Accès complet »: then a command that only reads
    // (`git grep`, `git log`) passes, and every other one still waits.
    const keys = grantKeys(request.toolCall, named);
    const reads =
      readOnlyCall(request.toolCall) &&
      (!readOnlyDenied || (thread.kind === "coordinator" && thread.permissionMode === "full"));
    const grants = this.threadGrants.get(threadId);
    const granted = !readOnlyDenied && !!keys?.length && keys.every((k) => grants?.has(k));
    const autoEdit =
      thread.permissionMode === "edits" &&
      !readOnlyDenied &&
      !this.host.isDiscussions(thread.projectId) &&
      editInsideFolder(
        request.toolCall,
        folder ?? thread.workspace?.path ?? this.host.store.getProject(thread.projectId)?.path,
      );
    // While in plan mode, only read-only calls and MoonAgentic's own server-guarded tools pass
    // automatically: mutating edits, commands and prior thread grants wait for user approval
    // even in « Accès complet » or « Éditions auto ».
    const passes = planning
      ? own || reads
      : (thread.permissionMode === "full" && !readOnlyDenied) ||
        autoEdit ||
        own ||
        reads ||
        granted;
    return passes ? allow?.optionId : undefined;
  }

  /**
   * A question the agent asks with a form and holds its turn on (Claude Code's own questions).
   * It waits above the composer like a permission request; a form that is not made of
   * choices, or asked where nobody answers (a review's reviewer), is declined at once.
   */
  requestForm(
    threadId: string,
    request: acp.CreateElicitationRequest,
    signal: AbortSignal,
  ): Promise<acp.CreateElicitationResponse> {
    const thread = this.host.requireThread(threadId);
    const asked = request as { mode?: unknown; requestedSchema?: unknown; toolCallId?: unknown };
    const form =
      asked.mode === "form" ? formQuestions(request.message, asked.requestedSchema) : undefined;
    if (!form || thread.parentId || signal.aborted) return Promise.resolve({ action: "decline" });
    // « Arrêter » already pressed: a question that crossed it is cancelled, as a permission is.
    if (this.host.cancelled.has(threadId)) return Promise.resolve({ action: "cancel" });
    // The question is the tool call's own card when the agent names it, else a card of its own.
    const call =
      typeof asked.toolCallId === "string"
        ? `tool:${this.host.cardTurn(threadId)}:${asked.toolCallId}`
        : undefined;
    const existing = call ? (this.host.itemOf(threadId, call) as ToolItem | undefined) : undefined;
    const id = existing?.kind === "tool" && call ? call : `tool:ask:${randomUUID()}`;
    this.host.putItem(
      threadId,
      {
        id,
        kind: "tool",
        title: existing?.title ?? "Question",
        toolKind: existing?.toolKind ?? "other",
        status: "pending",
        content: existing?.content ?? [],
        questions: form.questions,
        form: "open",
        at: existing?.at ?? Date.now(),
      },
      true,
    );
    if (this.host.turns.has(threadId)) {
      this.host.wrote(() => this.host.updateThread(threadId, { status: "waiting" }));
    }
    // Waiting for the user takes no place: the next turn in line may start.
    this.host.admit();
    this.host.noticeWaiting(threadId);
    return new Promise((resolve) => {
      const onAbort = () => {
        this.settlePermission(id);
        this.host.wrote(() => this.leaveWaiting(threadId));
      };
      const answer = (response: acp.CreateElicitationResponse) => {
        signal.removeEventListener("abort", onAbort);
        resolve(response);
      };
      this.pendingForms.set(id, { form, answer });
      // Cancelled as a permission request is: by a stop, or by the agent ending.
      this.pendingPermissions.set(id, { threadId, resolve: () => answer({ action: "cancel" }) });
      this.broadcastRequests();
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * Asks the user to allow what one of MoonAgentic's own tools is about to do, with the same
   * card and list of requests as an agent's own. False when refused or cancelled.
   */
  confirmWithUser(
    threadId: string,
    title: string,
    signal?: AbortSignal,
    onAsk?: (itemId: string) => void,
  ): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    const id = `permission:${randomUUID()}`;
    this.host.putItem(threadId, {
      id,
      kind: "permission",
      title,
      options: [
        { optionId: "allow", name: "Autoriser", kind: "allow_once" },
        { optionId: "reject", name: "Refuser", kind: "reject_once" },
      ],
      outcome: null,
      at: Date.now(),
    });
    this.host.wrote(() => this.host.updateThread(threadId, { status: "waiting" }));
    this.host.admit();
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        this.settlePermission(id);
        this.host.wrote(() => this.leaveWaiting(threadId));
      };
      const done = (response: acp.RequestPermissionResponse) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(response.outcome.outcome === "selected" && response.outcome.optionId === "allow");
      };
      this.pendingPermissions.set(id, { threadId, resolve: done, allowInFull: true });
      onAsk?.(id);
      this.broadcastRequests();
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * A thread that says it waits on the user with nothing left to answer is back at work, or
   * idle once no turn of it runs.
   */
  leaveWaiting(threadId: string): void {
    if (this.host.store.getThread(threadId)?.status !== "waiting") return;
    if (this.hasWaiting(threadId)) return;
    this.host.updateThread(threadId, {
      status: this.host.turns.has(threadId) ? "running" : "idle",
    });
  }

  /** Answers every open permission request of the thread with "cancelled", as ACP requires on cancel. */
  settlePermissions(threadId: string): void {
    for (const [id, pending] of this.pendingPermissions) {
      if (pending.threadId === threadId) this.settlePermission(id);
    }
  }

  private settlePermission(itemId: string): void {
    const pending = this.pendingPermissions.get(itemId);
    if (!pending) return;
    this.pendingPermissions.delete(itemId);
    const form = this.pendingForms.delete(itemId);
    // The agent gets its answer even when the database refuses to write it down.
    this.host.wrote(() => {
      const item = this.host.itemOf(pending.threadId, itemId);
      if (item?.kind === "permission") {
        this.host.putItem(pending.threadId, { ...item, outcome: "cancelled" }, true);
      }
      if (form && item?.kind === "tool") {
        this.host.putItem(pending.threadId, { ...item, form: "cancelled", status: "failed" }, true);
      }
    });
    pending.resolve({ outcome: { outcome: "cancelled" } });
    this.broadcastRequests();
  }
}
