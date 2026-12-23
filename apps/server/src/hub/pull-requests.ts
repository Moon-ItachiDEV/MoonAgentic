// Git review, branch shipping, pull-request polling/auto-fix, remarks, and GitHub issues for Hub.
import { deliveryQueries, readDelivery } from "@moonagentic/protocol/delivery";
import type { ClientMessage, DeliveryRecord } from "@moonagentic/protocol";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  PR_WATCH_TRIES,
  canConfirmMerge,
  prReady,
  threadPullRequest,
  type Item,
  type Project,
  type PullRequestInfo,
  type PullRequestRemark,
  type ReviewFile,
  type Thread,
} from "@moonagentic/protocol";
import type { ActivityLog } from "../activity-log.ts";
import { type BranchOwner, deleteMergedBranches } from "../branches.ts";
import {
  gitCommonDir,
  isRepoDefaultBranch,
  nothingPast,
  prTitle,
  reviewChanges,
  safeBranch,
  ship,
  type MergeForecast,
  type ShipResult,
} from "../git.ts";
import { type GithubAccount, githubAccount } from "../github-account.ts";
import { listOpenIssues, MAX_ISSUES, openIssueWith } from "../issues.ts";
import { plainLabel } from "../labels.ts";
import type { ProjectLocks } from "../locks.ts";
import { actedOn, nextFix, remarksMessage } from "../pr-watch.ts";
import { parsePullRequestUrl, type PullRequests } from "../pull-request.ts";
import { describe } from "../session.ts";
import type { Store } from "../store.ts";
import { forecastFor, rejectReviewFile, syncWorkspace } from "../workspace.ts";
import {
  GREEN_AT_ONCE,
  KEEP_MERGED_BRANCHES,
  NO_GITHUB,
  PR_WATCH_MS,
  remotesConfig,
  SETTLED_REVIEWS,
  type Client,
} from "./helpers.ts";

export interface HubPullRequestsHost {
  readonly store: Store;
  readonly activity: () => ActivityLog;
  readonly locks: ProjectLocks;
  readonly clients: Set<Client>;
  readonly turns: Map<string, Promise<void>>;
  readonly busy: Map<string, string>;
  readonly steps: Set<Promise<unknown>>;
  readonly removingProjects: Set<string>;
  readonly deletingThreads: Set<string>;
  readonly unarchiving: Set<string>;
  readonly prIdleWatchMs: number;
  readonly remoteCacheMs: number;
  readonly pullRequests: () => PullRequests | undefined | Promise<PullRequests | undefined>;
  readonly resolveGithubRemote: (dir: string) => Promise<string | undefined>;
  readonly isClosed: () => boolean;
  requireThread(threadId: string): Thread;
  requireLiveThread(threadId: string): Thread;
  isDiscussions(projectId: string): boolean;
  lockedThread(threadId: string): boolean;
  groupActive(threadId: string): boolean;
  gitProjectPath(projectId: string): string;
  withGit(project: Project): Project;
  branchOwners(): BranchOwner[];
  updateThread(threadId: string, patch: Parameters<Store["updateThread"]>[1]): void;
  putItem(threadId: string, item: Item, hold?: boolean): void;
  wrote(write: () => void): boolean;
  exclusive<T>(
    threadId: string,
    reason: string,
    work: () => Promise<T>,
    allowDuringTurn?: boolean,
  ): Promise<T>;
  send(
    threadId: string,
    text: string,
    context?: string,
    byTeam?: boolean,
    from?: "coordinator" | "pr" | "remarks" | "hermes" | "threads" | "bot",
    auto?: boolean,
  ): void;
  goOn(threadId: string, cancelled: boolean, failed: boolean, atOnce: boolean): void;
  setArchived(threadId: string, archived: boolean): Promise<void>;
  confirmWithUser(
    threadId: string,
    title: string,
    signal?: AbortSignal,
    onAsk?: (itemId: string) => void,
  ): Promise<boolean>;
  autoReviewProjects(): Project[];
  maybeAutoReview(projectId: string, repo: string, openPrs: PullRequestInfo[]): void;
}

/**
 * Owns git review/shipping, pull-request polling, remarks, auto-fix loops, and agent GitHub tools.
 */
export class HubPullRequests {
  private readonly host: HubPullRequestsHost;
  /** Each project's resolved GitHub `owner/name`, cached with a TTL to avoid repeated `git` spawns. */
  private readonly githubRemotes = new Map<
    string,
    { repo: string | undefined; at: number; config: string | undefined }
  >();
  /** Numbers each question put to GitHub about a pull request, in the order they are asked. */
  private prAsked = 0;
  /** The question whose answer each thread last kept: an answer asked before it is dropped. */
  private readonly prKept = new Map<string, number>();
  /** When quiet open PRs were last polled while no client was connected. */
  private lastIdlePrWatchAt = 0;
  /** Threads whose turn fixes their pull request: their branch is pushed once it ends. */
  readonly prFixing = new Set<string>();
  /** Expected head SHA reported by GitHub when a thread takes over an existing pull request. */
  private readonly takenPrHeads = new Map<string, string>();
  /**
   * The green pull requests already told to each coordinator, as `thread url`. Read back from
   * its conversation the first time: a server started again tells none of them twice.
   */
  private readonly greenTold = new Map<string, Set<string>>();
  /** True while known pull requests are being asked about, so rounds never pile up. */
  private watching = false;
  /** Set when an immediate watch (e.g. enabling auto-review) arrives while a poll is in flight. */
  private recheck = false;
  private prTimer: NodeJS.Timeout | undefined;

  constructor(host: HubPullRequestsHost) {
    this.host = host;
  }

  startWatch(
    watchMs: number,
    onTick: () => Promise<void> = () => this.watchPullRequests({ scheduled: true }),
  ): void {
    if (watchMs <= 0) return;
    this.prTimer = setInterval(() => void onTick(), watchMs);
    this.prTimer.unref();
  }

  stop(): void {
    clearInterval(this.prTimer);
    this.prTimer = undefined;
  }

  setTakenHead(threadId: string, head: string): void {
    this.takenPrHeads.set(threadId, head);
  }

  getTakenHead(threadId: string): string | undefined {
    return this.takenPrHeads.get(threadId);
  }

  deleteTakenHead(threadId: string): void {
    this.takenPrHeads.delete(threadId);
  }

  clearFixing(threadId: string): void {
    this.prFixing.delete(threadId);
  }

  isFixing(threadId: string): boolean {
    return this.prFixing.has(threadId);
  }

  consumeFixing(threadId: string): boolean {
    return this.prFixing.delete(threadId);
  }

  forgetThread(threadId: string): void {
    this.prKept.delete(threadId);
    this.takenPrHeads.delete(threadId);
  }

  forgetGreenTold(threadId: string): void {
    this.greenTold.delete(threadId);
  }

  forgetProject(projectId: string): void {
    this.githubRemotes.delete(projectId);
  }

  handOverGreenTold(oldId: string, nextId: string): void {
    const told = this.greenTold.get(oldId);
    this.greenTold.delete(oldId);
    if (told) this.greenTold.set(nextId, told);
  }
  /**
   * « Corriger tout seul »: from now on, a pull request of the thread's branch that fails its
   * checks or conflicts with its base sends the agent to fix it, a few times at most.
   */
  watchPr(threadId: string, on: boolean): void {
    const thread = this.host.requireLiveThread(threadId);
    if (!on) {
      // A fix under way is no longer pushed when its turn ends.
      this.prFixing.delete(threadId);
      this.host.updateThread(threadId, { prWatch: null });
      return;
    }
    if (!thread.workspace?.base || thread.role || thread.parentId) {
      throw new Error("Seul un fil qui travaille sur sa propre branche peut corriger sa PR.");
    }
    // Turned on again, it counts afresh, and may take up what it had given up on.
    this.host.updateThread(threadId, { prWatch: { tries: 0, max: PR_WATCH_TRIES } });
    if (this.host.isClosed()) return;
    const asked = this.pullRequest(threadId).catch(() => undefined);
    this.host.steps.add(asked);
    void asked.finally(() => this.host.steps.delete(asked));
  }

  /** Sends the agent to fix the pull request, when the watch calls for it and it is free. */
  private watchTick(threadId: string, info: PullRequestInfo): void {
    const thread = this.host.store.getThread(threadId);
    const watch = thread?.prWatch;
    if (!thread || !watch || thread.archived || this.host.isClosed()) return;
    if (this.host.turns.has(threadId) || this.host.busy.has(threadId)) return;
    const next = nextFix(watch, info);
    if (!next) return;
    if ("exhausted" in next) {
      this.host.updateThread(threadId, {
        prWatch: { ...watch, handled: next.exhausted.key, exhausted: true },
      });
      return;
    }
    const fix = next.send;
    this.prFixing.add(threadId);
    try {
      this.host.send(threadId, fix.text, fix.context, undefined, "pr");
    } catch (error) {
      // Busy for a moment: the next look at the pull request tries again.
      this.prFixing.delete(threadId);
      console.error("Correction de la PR :", error);
      return;
    }
    const { error: _error, ...kept } = watch;
    this.host.updateThread(threadId, {
      prWatch: {
        ...kept,
        tries: watch.tries + 1,
        handled: fix.key,
        done: actedOn(watch, fix.key),
        last: fix.kind,
      },
    });
  }

  /** Pushes what the agent did to fix its pull request, then lets the thread go on. */
  async pushFix(threadId: string): Promise<void> {
    const watch = this.host.store.getThread(threadId)?.prWatch;
    // Turned off while the agent worked: what it did stays on the thread's branch, unpushed.
    if (watch) {
      try {
        await this.ship(
          threadId,
          watch.last === "conflict"
            ? "Fusion de la branche de base et résolution des conflits"
            : "Correction de la CI",
          false,
        );
      } catch (error) {
        if (!this.host.isClosed()) {
          this.host.wrote(() => {
            const now = this.host.store.getThread(threadId)?.prWatch;
            if (now)
              this.host.updateThread(threadId, { prWatch: { ...now, error: describe(error) } });
          });
        }
      }
    }
    if (!this.host.isClosed()) this.host.wrote(() => this.host.goOn(threadId, false, false, false));
  }

  /** The thread's changes since its branch started, for review before shipping. */
  async review(
    threadId: string,
  ): Promise<{ files: ReviewFile[]; omitted?: number; revision?: string }> {
    const workspace = this.host.requireLiveThread(threadId).workspace;
    if (!workspace?.base) return { files: [] };
    return reviewChanges(workspace.path, workspace.base, true);
  }

  /** Drops the changes to one file of the review, while the agent is not at work. */
  async rejectFile(threadId: string, file: string, from?: string): Promise<void> {
    const thread = this.host.requireLiveThread(threadId);
    await this.host.exclusive(threadId, "Attends la fin de l'annulation du fichier.", () =>
      rejectReviewFile(thread.workspace, file, from),
    );
  }

  /**
   * What merging the branch the thread started from would do now. A merge of it made some
   * other way, by the agent, moves the start of the branch on, as « Synchroniser » does.
   */
  async forecast(threadId: string): Promise<MergeForecast> {
    const workspace = this.host.requireLiveThread(threadId).workspace;
    const { base, ...forecast } = await forecastFor(workspace);
    // The server closed meanwhile: its store is no longer there to write to.
    if (this.host.isClosed()) return forecast;
    const now = this.host.store.getThread(threadId)?.workspace;
    // Only over the start it was worked out from: a sync meanwhile has the last word.
    if (now && workspace && now.base === workspace.base && base !== now.base) {
      this.host.updateThread(threadId, { workspace: { ...now, base } });
    }
    return forecast;
  }

  /**
   * Merges the branch the thread started from into its own, when nothing conflicts. The
   * branch then starts from there, so the review keeps showing the thread's work alone.
   */
  async syncWithBase(threadId: string): Promise<void> {
    this.host.requireLiveThread(threadId);
    await this.host.exclusive(threadId, "Attends la fin de la synchronisation.", async () => {
      const workspace = this.host.store.getThread(threadId)?.workspace;
      const { base } = await syncWorkspace(workspace);
      const now = this.host.store.getThread(threadId)?.workspace;
      if (now && now.base !== base)
        this.host.updateThread(threadId, { workspace: { ...now, base } });
    });
  }

  /**
   * Commits the thread's changes (only `files` when given), pushes its branch and opens a
   * pull request if asked.
   */
  async ship(
    threadId: string,
    message: string,
    pr: boolean,
    files?: string[],
    /** The pull request's title; otherwise the thread's. */
    title?: string,
    body?: string,
    /** Asked by the thread's own agent in the middle of its turn, which it does not wait for. */
    byItsAgent = false,
  ): Promise<ShipResult> {
    const thread = this.host.requireLiveThread(threadId);
    const workspace = thread.workspace;
    if (!workspace?.base)
      throw new Error("Ce fil travaille dans le dossier du projet, sans branche à lui.");
    if (thread.prReview)
      throw new Error("Cette discussion relit une PR : elle n'a rien à pousser.");
    const helper = thread.helper ? this.host.store.getThread(thread.helper) : undefined;
    if (helper && !helper.archived) {
      throw new Error(
        "Un autre agent travaille encore sur une étape de ce fil : attends son rapport avant de pousser.",
      );
    }
    const sent = async () => {
      if (workspace.pullRequest) await this.stillOpen(threadId, workspace.pullRequest);
      const result = await ship(workspace.path, {
        branch: workspace.branch,
        message,
        // A pull request taken over is the branch's own: never a second one beside it.
        pr: pr && !workspace.pullRequest,
        title: title ?? thread.title,
        ...(body ? { body } : {}),
        ...(files ? { files } : {}),
        ...(workspace.base ? { base: workspace.base } : {}),
        ...(workspace.baseBranch ? { baseBranch: workspace.baseBranch } : {}),
      });
      // A link to open a pull request never replaces one that is already open.
      if (!this.host.isClosed() && result.url && !(workspace.prOpened && !result.prOpened)) {
        const latest = this.host.store.getThread(threadId)?.workspace ?? workspace;
        this.host.updateThread(threadId, {
          workspace: { ...latest, prUrl: result.url, prOpened: result.prOpened },
        });
      }
      return result;
    };
    return this.host
      .exclusive(threadId, "Attends la fin de l'envoi de la branche.", sent, byItsAgent)
      .then((result) => {
        if (!this.host.isClosed() && result.prOpened && !workspace.prOpened && result.url)
          this.host
            .activity()
            .pullRequestOpened(
              this.host.store.getThread(threadId) ?? thread,
              result.url,
              byItsAgent,
            );
        // Its pull request shows on the lists at once, without waiting for the next round.
        if ((result.prOpened || workspace.pullRequest) && !this.host.isClosed()) {
          const asked = this.pullRequest(threadId).catch(() => undefined);
          this.host.steps.add(asked);
          void asked.finally(() => this.host.steps.delete(asked));
        }
        return result;
      });
  }

  /**
   * Refuses to push for a pull request taken over that GitHub, or else the last look at it,
   * says is merged or closed: the push would only bring its deleted branch back.
   */
  private async stillOpen(threadId: string, number: number): Promise<void> {
    const on = await this.branchOnGithub(threadId).catch(() => undefined);
    const now = on ? await on.github.find(on.repo, on.ref).catch(() => undefined) : undefined;
    const state = now?.state ?? this.host.store.getThread(threadId)?.pr?.state;
    if (state === "merged" || state === "closed") {
      throw new Error(
        `La PR #${number} est ${state === "merged" ? "fusionnée" : "fermée"} : rien n'est poussé. Pour continuer ce travail, ouvre un nouveau fil.`,
      );
    }
  }

  /** User-initiated evidence read. Resolve the project locally and repeat visibility
   * checks after every network round trip. There is no client-supplied query or token. */
  async delivery(
    projectId: string,
    input: Extract<ClientMessage, { type: "project.delivery" }>["query"],
  ): Promise<DeliveryRecord> {
    const project = this.host.store.getProject(projectId);
    if (!project || this.host.locks.isLocked(projectId)) throw new Error("Projet inaccessible.");
    const repo = await this.githubRemoteFor(projectId, project.path);
    if (!repo) throw new Error("Ce projet n’est pas relié à GitHub.");
    const github = await this.host.pullRequests();
    if (!github?.readQuery) throw new Error("Connecte GitHub ou importe un relevé.");
    const [owner, name] = repo.split("/");
    const variables: Record<string, string | number> = { owner: owner!, name: name! };
    if (input.view !== "map") variables.number = input.number;
    if (input.view === "release") {
      variables.tag = input.tag;
      variables.ref = "refs/tags/" + input.tag;
    }
    const valid = () =>
      !this.host.locks.isLocked(projectId) &&
      this.host.store.getProject(projectId)?.path === project.path;
    if (!valid()) throw new Error("Projet inaccessible.");
    const body = await github.readQuery(deliveryQueries[input.view], variables);
    if (!valid()) throw new Error("Projet inaccessible.");
    let record: DeliveryRecord;
    let checkContains: string | undefined;
    try {
      record = readDelivery(body, input.view, Date.now(), { repo, ...input });
      if (
        input.view === "release" &&
        record.view === "release" &&
        input.includes &&
        record.commit
      ) {
        if (input.includes === record.commit) record.includes = input.includes;
        else checkContains = record.commit;
      }
    } catch {
      throw new Error("Réponse GitHub incomplète ou inconnue pour cette sélection.");
    }
    if (checkContains && input.view === "release" && record.view === "release" && input.includes) {
      if (await github.containsCommit?.(repo, input.includes, checkContains).catch(() => false))
        record.includes = input.includes;
      if (!valid()) throw new Error("Projet inaccessible.");
    }
    return record;
  }

  /**
   * Resolves a project's GitHub `owner/name` once per TTL and shares it across all its worktrees,
   * since git worktrees share the repository's remotes config.
   */
  async githubRemoteFor(projectId: string, fallbackDir?: string): Promise<string | undefined> {
    const projectPath = this.host.store.getProject(projectId)?.path;
    const dir = projectPath && existsSync(projectPath) ? projectPath : fallbackDir;
    // `git remote add` and `set-url` rewrite the repository's config: what was read from
    // another one is asked again at once, a remote just added as much as one that moved.
    const config = remotesConfig(dir);
    const cached = this.githubRemotes.get(projectId);
    if (cached && cached.config === config) {
      // No remote found: kept for a round where that file says nothing changed, and not at
      // all where there is no such file to look at (a folder that is itself a worktree).
      const ttl = cached.repo
        ? this.host.remoteCacheMs
        : config === undefined
          ? 0
          : Math.min(this.host.remoteCacheMs, PR_WATCH_MS);
      if (Date.now() - cached.at < ttl) return cached.repo;
    }
    const repo = dir ? await this.host.resolveGithubRemote(dir) : undefined;
    this.githubRemotes.set(projectId, { repo, at: Date.now(), config });
    return repo;
  }

  /** Where a thread's branch is pushed, and what can ask GitHub about it; nothing without both. */
  private async branchOnGithub(
    threadId: string,
  ): Promise<{ github: PullRequests; repo: string; branch: string; ref: string } | undefined> {
    const thread = this.host.requireThread(threadId);
    const workspace = thread.workspace;
    if (!workspace?.base) return undefined;
    const github = await this.host.pullRequests();
    if (!github) return undefined;
    const repo = await this.githubRemoteFor(
      thread.projectId,
      existsSync(workspace.path) ? workspace.path : undefined,
    );
    // A pull request taken over is asked by its number: another one may come from that branch.
    const ref = workspace.pullRequest ? String(workspace.pullRequest) : workspace.branch;
    return repo ? { github, repo, branch: workspace.branch, ref } : undefined;
  }

  /** The pull request of the thread's branch as GitHub describes it now, whoever opened it. */
  async pullRequest(threadId: string): Promise<PullRequestInfo | undefined> {
    const on = await this.branchOnGithub(threadId);
    const asked = ++this.prAsked;
    const pr = await on?.github.find(on.repo, on.ref);
    // GitHub may answer after the hub has closed, and its store with it.
    if (on && !this.host.isClosed()) await this.notePullRequest(threadId, pr, asked);
    return pr;
  }

  /**
   * The open pull request of the project's GitHub repository that `ref` names (243, #243, its
   * address or its branch), for a thread to take over: on a branch of the repository itself,
   * which the app's sign-in can push to. A thread already on it is the caller's to look for.
   */
  async pullRequestToTakeOver(projectId: string, ref: string): Promise<PullRequestInfo> {
    const project = this.host.store.getProject(projectId);
    if (!project || this.host.removingProjects.has(project.id))
      throw new Error("Projet introuvable.");
    if (this.host.isDiscussions(project.id)) {
      throw new Error("Une discussion hors projet ne peut pas reprendre une PR : ouvre le projet.");
    }
    if (!this.host.withGit(project).git) throw new Error("Ce projet n'est pas un dépôt git.");
    const repo = await this.githubRemoteFor(project.id, project.path);
    if (!repo) throw new Error("Ce projet n'est pas relié à un dépôt GitHub.");
    const typed = ref.trim();
    const at = parsePullRequestUrl(typed);
    if (!at && typed.includes("://")) {
      throw new Error("Ce n'est pas l'adresse d'une pull request GitHub.");
    }
    if (at && at.repo.toLowerCase() !== repo.toLowerCase()) {
      throw new Error(`Cette PR est dans ${at.repo}, mais ce projet est ${repo}.`);
    }
    const numMatch = /^#?(\d{1,9})$/.exec(typed);
    const parsedNumber = numMatch ? Number(numMatch[1]) : undefined;
    if (parsedNumber !== undefined && parsedNumber < 1) {
      throw new Error("Donne le numéro de la PR, son adresse ou sa branche.");
    }
    const number = at?.number ?? parsedNumber;
    const asked = number === undefined ? typed : String(number);
    if (!asked || /\s/.test(asked))
      throw new Error("Donne le numéro de la PR, son adresse ou sa branche.");
    // Reject flag-like or unsafe branch refs before calling `gh` or GitHub.
    if (number === undefined && !safeBranch(asked)) {
      throw new Error("Donne le numéro de la PR, son adresse ou sa branche.");
    }
    const github = await this.host.pullRequests();
    if (!github) throw new Error(NO_GITHUB("lire la PR"));
    const pr = await github.find(repo, asked);
    const named = number === undefined ? `de la branche ${asked}` : `#${asked}`;
    if (!pr) throw new Error(`Aucune PR ${named} dans ${repo}.`);
    // Verify the resolved PR actually belongs to this repository even if `gh` resolved another URL.
    const prAt = parsePullRequestUrl(pr.url);
    if (!prAt || prAt.repo.toLowerCase() !== repo.toLowerCase()) {
      throw new Error(
        prAt
          ? `Cette PR est dans ${prAt.repo}, mais ce projet est ${repo}.`
          : `La PR #${pr.number} n'est pas dans ${repo}.`,
      );
    }
    if (pr.state === "merged" || pr.state === "closed") {
      throw new Error(
        `La PR #${pr.number} est déjà ${pr.state === "merged" ? "fusionnée" : "fermée"} : il n'y a plus rien à y pousser.`,
      );
    }
    if (pr.fork) {
      throw new Error(
        `La PR #${pr.number} vient d'un fork : MoonAgentic ne peut pousser que sur les branches de ${repo}.`,
      );
    }
    // `gh` too old to say its branch: the branch asked by name is it.
    const branch = pr.branch ?? (number === undefined ? asked : undefined);
    if (!branch) throw new Error(`GitHub n'a pas donné la branche de la PR #${pr.number}.`);
    if (!safeBranch(branch)) {
      throw new Error(
        `La branche « ${branch} » de la PR #${pr.number} a un nom que MoonAgentic ne prend pas.`,
      );
    }
    if (pr.base && branch === pr.base) {
      throw new Error(
        `La PR #${pr.number} a la même branche source et cible (${branch}) : impossible de la reprendre.`,
      );
    }
    if (await isRepoDefaultBranch(project.path, branch)) {
      throw new Error(
        `La PR #${pr.number} part de la branche par défaut (${branch}) : MoonAgentic ne pousse pas directement dessus.`,
      );
    }
    return { ...pr, branch };
  }

  /** The thread of the app that already works on this pull request's branch, if any. */
  threadOnPullRequest(projectId: string, branch: string, except?: string): Thread | undefined {
    const project = this.host.store.getProject(projectId);
    const repos = new Map<string, string | undefined>();
    const repoOf = (id: string): string | undefined => {
      if (repos.has(id)) return repos.get(id);
      const p = this.host.store.getProject(id);
      // Resolve the shared `.git` common dir (including for monorepo subdirectory projects)
      // so sibling projects in the same repository detect threads on the same PR branch.
      const dir = p
        ? ((existsSync(p.path) ? gitCommonDir(p.path) : undefined) ?? path.resolve(p.path))
        : undefined;
      repos.set(id, dir);
      return dir;
    };
    const repo = project && repoOf(project.id);
    return this.host.store
      .listThreads()
      .find(
        (t) =>
          (!t.archived || this.host.unarchiving.has(t.id)) &&
          t.id !== except &&
          t.workspace?.branch === branch &&
          (t.projectId === projectId || (!!repo && repoOf(t.projectId) === repo)),
      );
  }

  /** Refuses a second thread on the branch of a pull request a thread already works on. */
  noThreadOn(
    projectId: string,
    pr: { number: number; branch?: string | undefined },
    except?: string,
  ): void {
    const on = pr.branch ? this.threadOnPullRequest(projectId, pr.branch, except) : undefined;
    if (on) {
      // Never leak a thread's title across a `/lock` boundary.
      if (this.host.locks.isLocked(on.projectId)) {
        throw new Error(
          `Un autre fil (dans un projet verrouillé) travaille déjà sur la branche de la PR #${pr.number}.`,
        );
      }
      throw new Error(
        `Le fil « ${on.title} » travaille déjà sur la branche de la PR #${pr.number} : continue dans celui-là.`,
      );
    }
  }

  /**
   * The open review remarks of the pull request of the thread's branch. None to read: no
   * pull request, one already merged or closed, or nothing here that can ask GitHub.
   */
  async pullRequestRemarks(
    threadId: string,
  ): Promise<{ pr: PullRequestInfo; remarks: PullRequestRemark[] } | undefined> {
    const on = await this.branchOnGithub(threadId);
    if (!on?.github.remarks) return undefined;
    const pr = await on.github.find(on.repo, on.ref);
    if (!pr || (pr.state !== "open" && pr.state !== "draft")) return undefined;
    const settled = new Set(
      this.host.store.getSetting<Record<string, string[]>>(SETTLED_REVIEWS, {})[pr.url] ?? [],
    );
    const remarks = (await on.github.remarks(on.repo, pr.number)).map((r) =>
      r.kind === "review" && settled.has(r.id) ? { ...r, settled: true as const } : r,
    );
    return { pr, remarks };
  }

  /**
   * « Réglé »: the remark is done with. A conversation is resolved on GitHub, by the user's own
   * `gh`; a review is kept settled here, for this pull request. Returns the remarks read again.
   */
  async settleRemark(
    threadId: string,
    remarkId: string,
  ): Promise<{ pr: PullRequestInfo; remarks: PullRequestRemark[] } | undefined> {
    this.host.requireThread(threadId);
    const found = await this.pullRequestRemarks(threadId);
    if (!found) throw new Error("Cette branche n'a plus de pull request ouverte sur GitHub.");
    const remark = found.remarks.find((r) => r.id === remarkId);
    if (!remark) throw new Error("Cette remarque n'est plus sur GitHub : actualise la liste.");
    if (remark.settled) return found;
    if (remark.kind === "thread") {
      const on = await this.branchOnGithub(threadId);
      if (!on?.github.resolveRemark) throw new Error(NO_GITHUB("régler une remarque"));
      await on.github.resolveRemark(remark.id);
    } else {
      const all = this.host.store.getSetting<Record<string, string[]>>(SETTLED_REVIEWS, {});
      // Pull requests no thread has any more are dropped on the way.
      const kept = Object.fromEntries(
        Object.entries(all).filter(([url]) =>
          this.host.store.listThreads().some((t) => t.pr?.url === url),
        ),
      );
      this.host.store.setSetting(SETTLED_REVIEWS, {
        ...kept,
        [found.pr.url]: [...(all[found.pr.url] ?? []), remark.id],
      });
    }
    return this.pullRequestRemarks(threadId);
  }

  /**
   * Sends the agent the remarks picked, read again from GitHub: their words never come from
   * the client, and one resolved since is left out.
   */
  async sendRemarks(threadId: string, ids: readonly string[]): Promise<void> {
    const thread = this.host.requireLiveThread(threadId);
    if (!thread.workspace?.base) {
      throw new Error("Seul un fil qui travaille sur sa propre branche a une pull request.");
    }
    if (this.host.turns.has(threadId)) throw new Error("L'agent travaille encore sur ce fil.");
    const found = await this.pullRequestRemarks(threadId);
    if (!found) throw new Error("Cette branche n'a plus de pull request ouverte sur GitHub.");
    const wanted = new Set(ids);
    const picked = found.remarks.filter((r) => wanted.has(r.id) && !r.settled);
    if (!picked.length) {
      throw new Error("Ces remarques ne sont plus ouvertes sur GitHub : actualise la liste.");
    }
    // GitHub took its time: the thread may have been locked, archived, removed or set to
    // work since, and is looked at again before anything is sent.
    if (this.host.isClosed()) throw new Error("MoonAgentic s'arrête.");
    if (this.host.lockedThread(threadId)) {
      throw new Error("Ce projet est verrouillé : saisis le code pour l'ouvrir.");
    }
    this.host.requireLiveThread(threadId);
    if (this.host.turns.has(threadId)) throw new Error("L'agent travaille encore sur ce fil.");
    const { text, context } = remarksMessage(found.pr, picked);
    this.host.send(threadId, text, context, undefined, "remarks");
  }

  /**
   * Keeps what lists of threads show of the pull request. One that has just been merged
   * resolves its thread, when its folder holds nothing more than what was merged. `asked`:
   * the number of the question this answers, taken before GitHub was asked.
   */
  private async notePullRequest(
    threadId: string,
    info: PullRequestInfo | undefined,
    asked = ++this.prAsked,
  ) {
    const thread = this.host.store.getThread(threadId);
    if (!thread) return;
    // GitHub was asked again since, and that answer is kept already: this one is older. A
    // round's list read before a merge would else say « ouverte » again, for good once the
    // thread is resolved and no round looks at it any more.
    if ((this.prKept.get(threadId) ?? 0) > asked) return;
    this.prKept.set(threadId, asked);
    if (info) this.watchTick(threadId, info);
    const pr = info && threadPullRequest(info);
    if (JSON.stringify(pr) === JSON.stringify(thread.pr)) return;
    // Merged since it was last seen open; or merged before it was ever asked about, when
    // MoonAgentic opened it itself.
    const merged =
      pr?.state === "merged" &&
      (thread.pr ? thread.pr.state !== "merged" : !!thread.workspace?.prOpened);
    this.host.updateThread(threadId, { pr: pr ?? null });
    this.noteGreen(thread, pr);
    if (!merged || !info) return;
    // A review's reviewer is never resolved on its own.
    if (thread.parentId || thread.archived) return;
    const atWork = this.host.turns.has(threadId) || this.host.busy.has(threadId);
    if (atWork || this.host.groupActive(threadId)) return;
    const path = thread.workspace?.path;
    if (!path || !existsSync(path) || !(await nothingPast(path, info.head))) return;
    await this.host
      .setArchived(threadId, true)
      .catch((error) => console.error("Résolution après merge :", error));
    if (this.host.store.getThread(threadId)?.archived)
      await this.deleteMergedBranch(threadId, info.head);
  }

  /**
   * « Supprimer après la fusion »: once a resolved thread's pull request is merged, its branch
   * goes from the project's repository, unless the project keeps them. Looked at again just
   * before, like a branch deleted by hand: still merged, and nobody working on it.
   */
  async deleteMergedBranch(threadId: string, mergedHead?: string): Promise<void> {
    const thread = this.host.store.getThread(threadId);
    const branch = thread?.workspace?.base ? thread.workspace.branch : undefined;
    if (!thread?.archived || !branch || thread.pr?.state !== "merged") return;
    // A pull request taken over: its branch was someone else's, not one MoonAgentic made.
    if (thread.workspace?.pullRequest) return;
    if (this.host.store.getSetting<string[]>(KEEP_MERGED_BRANCHES, []).includes(thread.projectId))
      return;
    // Kept on the thread when it was merged, for a thread the user resolves later.
    const head = mergedHead ?? thread.pr.mergedHead;
    try {
      const { kept } = await deleteMergedBranches(
        this.host.gitProjectPath(thread.projectId),
        this.host.branchOwners(),
        [branch],
        head ? { [branch]: head } : {},
      );
      if (kept.length) console.warn(`Branche ${branch} gardée : ${kept[0]!.reason}`);
    } catch (error) {
      if (!this.host.isClosed())
        console.error("Suppression de la branche après la fusion :", error);
    }
  }

  /**
   * Tells the coordinator's conversation, once at least `GREEN_AT_ONCE` pull requests of the
   * threads it opened have turned green and wait only on a review: one short message with a
   * link to each thread and its pull request. Nothing runs for it: the server writes it.
   */
  private noteGreen(thread: Thread, pr: Thread["pr"] | undefined) {
    const coordinatorId = thread.openedBy;
    if (
      !coordinatorId ||
      this.host.deletingThreads.has(coordinatorId) ||
      !this.host.store.getThread(coordinatorId)
    )
      return;
    const green = (p: Thread["pr"] | undefined): p is NonNullable<Thread["pr"]> =>
      !!p && prReady(p);
    if (!green(pr)) return;
    let told = this.greenTold.get(coordinatorId);
    if (!told) {
      told = new Set<string>();
      // Its conversations put in the archive said some too.
      for (const text of this.host.store.greenNotes(thread.projectId)) {
        for (const m of text.matchAll(/\]\(fil:([\w-]+)\) : sa PR (\S+) /g))
          told.add(`${m[1]} ${m[2]}`);
      }
      this.greenTold.set(coordinatorId, told);
    }
    // Counted from the threads as they are kept, not from what this run saw turn green: one
    // that turned green before the server started again waits as much as the others.
    const urls = new Set<string>();
    const waiting = this.host.store.listThreads().filter((t) => {
      if (t.openedBy !== coordinatorId || !green(t.pr)) return false;
      // A pull request two threads show counts once.
      if (told.has(`${t.id} ${t.pr.url}`) || urls.has(t.pr.url)) return false;
      urls.add(t.pr.url);
      return true;
    });
    if (waiting.length < GREEN_AT_ONCE) return;
    const lines = waiting.map((t) => {
      told.add(`${t.id} ${t.pr!.url}`);
      return `- [${t.title.replace(/[[\]]/g, "")}](fil:${t.id}) : sa PR ${t.pr!.url} passe toutes ses vérifications.`;
    });
    this.host.putItem(coordinatorId, {
      id: `green:${randomUUID()}`,
      kind: "agent",
      text: `Les ${lines.length} PR sont vertes. Chacune attend seulement ta relecture.\n\n**Prêt pour relecture**\n\n${lines.join("\n")}`,
      at: Date.now(),
    });
  }

  /**
   * Asks GitHub again about the pull requests already known and not yet closed:
   * - reads only candidate threads from SQLite instead of the full threads table;
   * - slows down quiet open PRs when no screen is connected, while keeping active `prWatch`
   *   and pending CI checks on the fast cadence;
   * - batches repositories with multiple due PRs into one `gh pr list` call, falling back to
   *   `gh pr view` for any tracked PR that disappeared from the open list (merged or closed).
   */
  async watchPullRequests(
    options: { scheduled?: boolean; immediate?: boolean } = {},
  ): Promise<void> {
    if (this.host.isClosed()) return;
    if (this.watching) {
      if (options.immediate) this.recheck = true;
      return;
    }
    this.watching = true;
    try {
      const github = await this.host.pullRequests();
      if (!github) return;
      const candidates = this.host.store.listWatchedPrThreads().filter((t) => !!t.workspace?.base);
      const autoProjects = this.host.autoReviewProjects();
      if (!candidates.length && !autoProjects.length) return;

      const idle = options.scheduled === true && this.host.clients.size === 0;
      const now = Date.now();
      const quietDue = !idle || now - this.lastIdlePrWatchAt >= this.host.prIdleWatchMs;
      const urgent = (t: Thread): boolean =>
        !t.pr || t.pr.checks === "pending" || (!!t.prWatch && !t.prWatch.exhausted);
      const due = idle ? candidates.filter((t) => urgent(t) || quietDue) : candidates;
      const dueAuto = quietDue ? autoProjects : [];
      if (!due.length && !dueAuto.length) return;
      if (quietDue) this.lastIdlePrWatchAt = now;

      const byRepo = new Map<string, Thread[]>();
      for (const thread of due) {
        if (this.host.isClosed()) return;
        const fallback = existsSync(thread.workspace!.path) ? thread.workspace!.path : undefined;
        const repo = await this.githubRemoteFor(thread.projectId, fallback);
        if (!repo) continue;
        const group = byRepo.get(repo);
        if (group) group.push(thread);
        else byRepo.set(repo, [thread]);
      }

      const autoByRepo = new Map<string, Project[]>();
      for (const project of dueAuto) {
        if (this.host.isClosed()) return;
        const repo = await this.githubRemoteFor(project.id, project.path);
        if (!repo) continue;
        const group = autoByRepo.get(repo);
        if (group) group.push(project);
        else autoByRepo.set(repo, [project]);
      }

      const listedByRepo = new Map<string, Map<string, PullRequestInfo>>();
      for (const [repo, group] of byRepo) {
        if (this.host.isClosed()) return;
        let openByBranch: Map<string, PullRequestInfo> | undefined;
        // One question for the whole list: each of its answers is as old as that.
        const asked = ++this.prAsked;
        if ((group.length >= 2 || autoByRepo.has(repo)) && github.listOpen) {
          openByBranch = await github.listOpen(repo).catch(() => undefined);
          if (openByBranch) listedByRepo.set(repo, openByBranch);
        }
        for (const thread of group) {
          if (this.host.isClosed()) return;
          const listed = openByBranch?.get(thread.workspace!.branch);
          const taken = thread.workspace!.pullRequest;
          // A pull request taken over is the one of its number, never another of its branch.
          const found = listed && (!taken || listed.number === taken) ? listed : undefined;
          if (found) {
            await this.notePullRequest(thread.id, found, asked).catch(() => undefined);
          } else {
            // Either single PR in repo, `listOpen` unavailable/failed, or PR left the open list
            // (merged, closed, or past the list cap): ask GitHub directly for this branch.
            await this.pullRequest(thread.id).catch(() => undefined);
          }
        }
      }

      for (const [repo, projects] of autoByRepo) {
        if (this.host.isClosed()) return;
        let openByBranch = listedByRepo.get(repo);
        if (!openByBranch && github.listOpen) {
          openByBranch = await github.listOpen(repo).catch(() => undefined);
        }
        if (!openByBranch?.size) continue;
        const openPrs = [...openByBranch.values()];
        for (const project of projects) {
          if (this.host.isClosed()) return;
          this.host.maybeAutoReview(project.id, repo, openPrs);
        }
      }
    } finally {
      this.watching = false;
      if (this.recheck && !this.host.isClosed()) {
        this.recheck = false;
        const next = this.watchPullRequests().catch(() => undefined);
        this.host.steps.add(next);
        void next.finally(() => this.host.steps.delete(next));
      }
    }
  }

  /**
   * Merges the pull request of the thread's branch, when it is still the one the user saw:
   * same number, same last commit. Returns it as it is afterwards.
   */
  async mergePullRequest(
    threadId: string,
    number: number,
    head: string,
    allowUntested?: boolean,
  ): Promise<PullRequestInfo | undefined> {
    const on = await this.branchOnGithub(threadId);
    if (!on) throw new Error(NO_GITHUB("merger depuis MoonAgentic"));
    const pr = await on.github.find(on.repo, on.ref);
    if (!pr || pr.number !== number)
      throw new Error("Cette pull request n'est plus celle de la branche du fil.");
    if (pr.state !== "open") {
      throw new Error(
        pr.state === "draft"
          ? "Cette pull request est un brouillon : marque-la prête sur GitHub d'abord."
          : "Cette pull request n'est plus ouverte.",
      );
    }
    if (pr.head !== head)
      throw new Error("La branche a reçu de nouveaux commits : relis l'état avant de merger.");
    if (pr.conflicts) throw new Error("Cette pull request a des conflits avec sa branche de base.");
    if (!canConfirmMerge(pr, allowUntested)) {
      throw new Error(
        "Les contrôles ou les conditions de fusion ont changé. Vérifie à nouveau la PR.",
      );
    }
    this.host.activity().hint(threadId, "toi", "merge");
    try {
      await on.github.merge(on.repo, number, head);
      const asked = ++this.prAsked;
      const after = await on.github.find(on.repo, String(number));
      await this.notePullRequest(threadId, after, asked);
      return after;
    } catch (error) {
      this.host.activity().clearHint(threadId, "merge");
      throw error;
    }
  }

  /** The pull request at this github.com address, for a link that shows its state. */
  async pullRequestAt(url: string): Promise<PullRequestInfo | undefined> {
    const at = parsePullRequestUrl(url);
    if (!at) throw new Error("Ce n'est pas l'adresse d'une pull request GitHub.");
    return (await this.host.pullRequests())?.find(at.repo, String(at.number));
  }

  /** Whether the thread has a branch of its own that its agent may send to GitHub itself. */
  sendsItsBranch(threadId: string): boolean {
    const thread = this.host.store.getThread(threadId);
    return (
      !!thread?.workspace?.base &&
      !thread.prReview &&
      !thread.parentId &&
      !this.host.isDiscussions(thread.projectId)
    );
  }

  /**
   * `open_pull_request`: what « Envoyer » does in the Code panel, asked by the thread's own
   * agent while it answers. Outside full access the user agrees first, as for a `git push`
   * the agent would run itself. What comes back says what really happened, and what to tell
   * the user when the pull request could not be opened here.
   */
  async openPullRequestForAgent(
    threadId: string,
    input: { title: string; body?: string; message?: string },
    signal?: AbortSignal,
  ): Promise<unknown> {
    const thread = this.host.requireLiveThread(threadId);
    // A review's reviewer reads a pull request: it has none of its own to open.
    if (thread.parentId) {
      throw new Error(
        "Tu relis une pull request pour une revue : tu n'as pas de pull request à ouvrir.",
      );
    }
    const workspace = thread.workspace;
    if (!workspace?.base) {
      throw new Error(
        "Ce fil travaille directement dans le dossier du projet, sans branche à lui : MoonAgentic ne peut pas en ouvrir de pull request. Dis-le à l'utilisateur.",
      );
    }
    if (thread.prReview)
      throw new Error("Cette discussion relit une PR : elle n'a rien à pousser.");
    const title = plainLabel(input.title);
    if (!title) throw new Error("« title » est requis.");
    if (thread.permissionMode !== "full") {
      const agreed = await this.host.confirmWithUser(
        threadId,
        workspace.prOpened
          ? `Pousser la branche ${workspace.branch} sur sa pull request`
          : `Pousser la branche ${workspace.branch} et ouvrir la pull request « ${prTitle(title, 80)} »`,
        signal,
      );
      if (!agreed) throw new Error("L'utilisateur a refusé d'envoyer la branche sur GitHub.");
      if (!workspace.prOpened) this.host.activity().hint(threadId, "approuve", "open");
    }
    let result: ShipResult;
    try {
      result = await this.ship(
        threadId,
        input.message?.trim() || title,
        true,
        undefined,
        title,
        input.body,
        true,
      );
    } catch (error) {
      this.host.activity().clearHint(threadId, "open");
      throw error;
    }
    const sent = {
      branch: workspace.branch,
      pushed: true,
      ...(result.commit ? { commit: result.commit } : {}),
    };
    if (workspace.pullRequest) {
      return {
        ...sent,
        ...(workspace.prUrl ? { pull_request: workspace.prUrl } : {}),
        next: `Les commits sont poussés sur la branche de la PR #${workspace.pullRequest}, qui se met à jour : aucune autre pull request n'est ouverte. Écris son adresse complète dans ta réponse.`,
      };
    }
    if (result.prOpened) {
      return {
        ...sent,
        pull_request: result.url,
        next: "La pull request est ouverte et l'utilisateur la voit dans le fil. Écris son adresse complète dans ta réponse.",
      };
    }
    if (!result.url) {
      return {
        ...sent,
        next: "La branche est poussée. Ce dépôt n'est pas sur GitHub : il n'y a pas de pull request à ouvrir.",
      };
    }
    return {
      ...sent,
      open_here: result.url,
      next: result.prError
        ? `La branche est poussée, mais GitHub a refusé d'ouvrir la pull request : ${result.prError} Donne open_here à l'utilisateur pour qu'il l'ouvre lui-même.`
        : "La branche est poussée, mais MoonAgentic n'est pas connecté à GitHub : la pull request n'est pas ouverte. Dis à l'utilisateur de se connecter dans Connexions › GitHub puis de te le redemander, ou donne-lui open_here pour qu'il l'ouvre lui-même.",
    };
  }

  /**
   * The GitHub repository of a thread's project and the sign-in that reaches it, for its
   * agent's `list_issues` and `open_issue`; what to tell the user when there is none.
   */
  private async issuesRepoOf(
    threadId: string,
  ): Promise<{ account: GithubAccount; repo: string; thread: Thread }> {
    const thread = this.host.requireLiveThread(threadId);
    if (this.host.isDiscussions(thread.projectId))
      throw new Error("Une discussion hors projet n'a pas de dépôt GitHub.");
    const project = this.host.store.getProject(thread.projectId);
    if (!project) throw new Error("Projet introuvable.");
    const repo = await this.githubRemoteFor(
      project.id,
      thread.workspace && existsSync(thread.workspace.path) ? thread.workspace.path : project.path,
    );
    if (!repo) {
      throw new Error(
        "Ce projet n'est pas relié à un dépôt GitHub : il n'y a pas d'issues. Dis-le à l'utilisateur.",
      );
    }
    const account = githubAccount();
    if (!account || !(await account.currentToken())) {
      throw new Error(
        "MoonAgentic n'est pas connecté à GitHub. Dis à l'utilisateur de se connecter dans Connexions › GitHub puis de te le redemander.",
      );
    }
    return { account, repo, thread };
  }

  /** `list_issues`: the open issues of the thread's project, read with the app's sign-in. */
  async listIssuesForAgent(threadId: string, query?: string): Promise<unknown> {
    const { account, repo } = await this.issuesRepoOf(threadId);
    const issues = await listOpenIssues(account, repo, query);
    return {
      repo,
      ...(query ? { query } : {}),
      open_issues: issues.map((i) => ({
        number: i.number,
        title: i.title,
        ...(i.labels.length ? { labels: i.labels } : {}),
        url: i.url,
      })),
      ...(issues.length === MAX_ISSUES ? { more: "Seules les 100 dernières sont lues." } : {}),
    };
  }

  /**
   * `open_issue`: an issue on the project's GitHub repository, opened with the app's own
   * sign-in. Outside full access the user agrees first: the issue is public on a public
   * repository, and a task that runs alone could otherwise fill the tracker.
   */
  async openIssueForAgent(
    threadId: string,
    input: { title: string; body?: string; labels?: string[] },
    signal?: AbortSignal,
  ): Promise<unknown> {
    const { account, repo, thread } = await this.issuesRepoOf(threadId);
    const title = plainLabel(input.title);
    if (!title) throw new Error("« title » est requis.");
    if (thread.permissionMode !== "full") {
      const agreed = await this.host.confirmWithUser(
        threadId,
        `Ouvrir l'issue « ${prTitle(title, 80)} » sur ${repo}`,
        signal,
      );
      if (!agreed) throw new Error("L'utilisateur a refusé d'ouvrir cette issue.");
    }
    const from = `_Ouverte par MoonAgentic depuis le fil « ${prTitle(plainLabel(thread.title) || "sans titre", 80)} »._`;
    const { issue, opened } = await openIssueWith(account, repo, {
      title,
      body: input.body?.trim() ? `${input.body.trim()}\n\n---\n${from}` : from,
      ...(input.labels?.length ? { labels: input.labels } : {}),
    });
    return {
      number: issue.number,
      issue: issue.url,
      opened,
      next: opened
        ? "L'issue est ouverte. Écris son adresse complète dans ta réponse."
        : `Une issue ouverte a déjà ce titre (#${issue.number}) : aucune autre n'est ouverte. Écris son adresse dans ta réponse, et ajoute-y ce qui est nouveau seulement si l'utilisateur le demande.`,
    };
  }
}
