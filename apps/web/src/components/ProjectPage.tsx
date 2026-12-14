import { tr } from "../i18n/text.ts";
import { PrPeek } from "./PrPeek.tsx";
import {
  type AgentInfo,
  prReady,
  type Artifact,
  type CoordinatorSettings,
  DEFAULT_PARALLEL,
  MAX_FILE_RESULTS,
  type Favorites,
  type Project,
  type Thread,
  type ThreadGroup,
} from "@moonagentic/protocol";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { artifactKey, artifactName } from "../artifacts.ts";
import { connection, newId } from "../connection.ts";
import "../v2/artefacts.css";
import { ArtifactPreview } from "./ArtifactThumb.tsx";
import { autoCoordinator, coordinatorDefault } from "../default-models.ts";
import { baseName, type FileDir, fileTree } from "../file-tree.ts";
import { modelNameOf } from "../model-label.ts";
import { groupThreads, membersByParent, shortAgo, threadLine } from "../project-threads.ts";
import { parseRouteValue, routeChoices, routeValue } from "../route-choices.ts";
import { type Choice, ChoiceRow } from "../v2/ChoiceRow.tsx";
import { Glyph, I } from "../v2/I.tsx";
import { useThreadRowMenu } from "../v2/ThreadRowMenu.tsx";
import { useTick } from "../use-tick.ts";
import type { ModelPick } from "../model-pick.ts";

/** The groups, in the words the mockup uses. */
const GROUP_NAME: Record<ThreadGroup, string> = {
  get waiting() {
    return tr("needsYou");
  },
  get running() {
    return tr("ongoing");
  },
  get idle() {
    return tr("inactiveGroup");
  },
  get resolved() {
    return tr("completed");
  },
};

interface ThreadActions {
  onOpenThread: (id: string) => void;
  onTogglePin: (id: string, pinned: boolean) => void;
  onSetArchived: (id: string, archived: boolean) => void;
  onDeleteThread: (thread: Thread) => void;
  onRenameThread: (thread: Thread) => void;
}

/** The times on the lines move on by themselves. */
const useNow = (): number => useTick(30_000);

/** What leads a conversation's line: what it is really doing. */
function Lead({ group, thread }: { group: ThreadGroup; thread: Thread }) {
  if (group === "resolved") return <I n="check" s={18} className="ok" />;
  if (group === "running") return <Glyph />;
  if (group === "waiting")
    return (
      <i
        className={`ud${thread.status === "error" ? " err" : ""}`}
        role="img"
        aria-label={tr("needsYou")}
      />
    );
  return <i className="idl" aria-hidden />;
}

/** A folder of the project's tree, folded until pressed. */
function Dir({
  dir,
  open,
  onToggle,
}: {
  dir: FileDir;
  open: ReadonlySet<string>;
  onToggle: (path: string) => void;
}) {
  return (
    <>
      {dir.dirs.map((sub) => {
        const isOpen = open.has(sub.path);
        return (
          <div key={sub.path} className={isOpen ? "open" : ""}>
            <button aria-expanded={isOpen} onClick={() => onToggle(sub.path)}>
              <I n="right" s={14} className="cv" />
              <I n="folder" s={19} />
              <span>{sub.name}</span>
            </button>
            {isOpen && (
              <div className="sub">
                <Dir dir={sub} open={open} onToggle={onToggle} />
              </div>
            )}
          </div>
        );
      })}
      {dir.files.map((file) => (
        <div key={file} className="tf">
          <I n="file" s={17} />
          <span className="mono">{baseName(file)}</span>
        </div>
      ))}
    </>
  );
}

/** « Contexte »: the project's folder as it is, and what its coordinator is set to. */
function Context(props: {
  project: Project;
  coordinator: Thread | undefined;
  settings: CoordinatorSettings | undefined;
  agents: AgentInfo[];
  onOpenSettings: () => void;
}) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    connection
      .ask({
        type: "files.search",
        requestId: newId(),
        projectId: props.project.id,
        query: "",
        limit: MAX_FILE_RESULTS,
      })
      .then(
        (reply) => live && setFiles(reply.files),
        (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
      );
    return () => {
      live = false;
    };
  }, [props.project.id]);
  const tree = useMemo(() => (files ? fileTree(files) : null), [files]);
  const agent = props.agents.find((a) => a.id === props.coordinator?.agentId);
  return (
    <>
      {props.coordinator && (
        <div className="ins ovins">
          <button className="it" onClick={props.onOpenSettings}>
            <span className="tx">{tr("coordinator")}</span>
            <span className="rt">
              {modelNameOf(agent?.models, props.coordinator.model) ??
                agent?.name ??
                tr("agentRemoved")}
              <I n="right" s={15} />
            </span>
          </button>
          <div className="it ro">
            <span className="tx">{tr("threadAccess")}</span>
            <span className="rt">
              {props.coordinator.permissionMode === "full"
                ? tr("full")
                : props.coordinator.permissionMode === "edits"
                  ? tr("edits")
                  : tr("supervised")}
            </span>
          </div>
          <div className="it ro">
            <span className="tx">{tr("parallelThreads")}</span>
            <span className="rt">{props.settings?.parallel ?? DEFAULT_PARALLEL}</span>
          </div>
        </div>
      )}
      <div className="ovh">
        <span>{tr("folder")}</span>
        <span className="mono">{props.project.path}</span>
      </div>
      {error ? (
        <div className="empty">
          <b>{error}</b>
        </div>
      ) : (
        <div className="tree" aria-busy={!tree}>
          {tree && (
            <Dir
              dir={tree}
              open={open}
              onToggle={(path) => {
                const next = new Set(open);
                if (!next.delete(path)) next.add(path);
                setOpen(next);
              }}
            />
          )}
        </div>
      )}
    </>
  );
}

type OverviewTab = "fils" | "contexte";
const tabsOf = (): [OverviewTab, string][] => [
  ["fils", tr("threads")],
  ["contexte", tr("context")],
];

/**
 * « Vue d'ensemble » of a project: its conversations by what is really going on with its
 * artifacts above, its folder and coordinator.
 */
export function ProjectOverview(
  props: {
    project: Project;
    threads: Thread[];
    agents: AgentInfo[];
    coordinator: Thread | undefined;
    settings: CoordinatorSettings | undefined;
    /** Its artifacts are asked once the connection is open: an ask before then fails at once. */
    online: boolean;
    /** Threads currently being archived or reopened, for immediate row feedback. */
    archiving?: Readonly<Record<string, boolean>>;
    onOpenSettings: () => void;
    onOpenArtifacts: () => void;
    /** Shown in the right panel of a split page, beside the coordinator, with a way to close it. */
    pane?: { onClose: () => void };
  } & ThreadActions,
) {
  const [tab, setTab] = useState<OverviewTab>("fils");
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const now = useNow();
  const projectId = props.project.id;
  const online = props.online;
  useEffect(() => {
    if (!online) return;
    let live = true;
    connection.ask({ type: "artifacts.list", requestId: newId(), projectId }).then(
      (reply) =>
        live &&
        setArtifacts(
          reply.artifacts
            .filter((a) => a.projectId === projectId)
            .sort((a, b) => b.mtime - a.mtime),
        ),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [projectId, online]);
  const groups = useMemo(() => groupThreads(props.threads, projectId), [props.threads, projectId]);
  const members = useMemo(() => membersByParent(props.threads), [props.threads]);
  const artifactsByThread = useMemo(() => {
    const map = new Map<string, Artifact[]>();
    for (const a of artifacts) {
      const list = map.get(a.threadId);
      if (list) {
        if (list.length < 3) list.push(a);
      } else {
        map.set(a.threadId, [a]);
      }
    }
    return map;
  }, [artifacts]);
  const { bind, menu } = useThreadRowMenu(props.threads, props);
  const total = groups.reduce((n, g) => n + g.threads.length, 0);

  const row = (group: ThreadGroup, t: Thread) => {
    const line = threadLine(t, members.get(t.id));
    const used = artifactsByThread.get(t.id) ?? [];
    const busy = !!props.archiving && Object.hasOwn(props.archiving, t.id);
    return (
      <div key={t.id} className="trw">
        <button
          className={`trow${t.unread ? " unread" : ""}${busy ? " busy" : ""}`}
          data-group={group}
          aria-busy={busy || undefined}
          onClick={() => props.onOpenThread(t.id)}
          {...bind(t)}
        >
          <span className="ld">
            <Lead group={group} thread={t} />
          </span>
          <span className="t">{t.title}</span>
          <span className="tm">{shortAgo(t.updatedAt, now)}</span>
          {line && (
            <span className={`s${t.status === "error" ? " e" : group === "waiting" ? " w" : ""}`}>
              {line}
            </span>
          )}
          {t.pr ? (
            <span className={`prline ${prTone(t.pr)}`}>
              <PrPeek url={t.pr.url}>
                <I n={t.pr.state === "merged" ? "merge" : "branch"} s={14} />
                <span className="n">#{t.pr.number}</span>
              </PrPeek>
              <span className="w">— {prWord(t.pr)}</span>
            </span>
          ) : (
            t.workspace?.base && (
              <span className="chip">
                <I n="branch" s={12} />
                <span>{t.workspace.branch}</span>
              </span>
            )
          )}
        </button>
        {used.length > 0 && (
          <div className="tarts">
            {used.map((a) => (
              <button key={artifactKey(a)} className="tart press" onClick={props.onOpenArtifacts}>
                <I n={a.kind === "image" ? "image" : a.kind === "html" ? "code" : "file"} s={16} />
                <span>{artifactName(a)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const tabs = (
    <div className="ovtabs" role="tablist" aria-label={tr("overview")}>
      {tabsOf().map(([id, label]) => (
        <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
          {label}
        </button>
      ))}
    </div>
  );
  const body =
    tab === "fils" ? (
      <>
        {artifacts.length > 0 && (
          <>
            <button className="ovh" onClick={props.onOpenArtifacts}>
              {tr("artifacts")} <I n="right" s={13} />
            </button>
            <div className="carou">
              {artifacts.slice(0, 12).map((a) => (
                <button
                  key={artifactKey(a)}
                  className="art acard press"
                  aria-label={artifactName(a)}
                  onClick={props.onOpenArtifacts}
                >
                  <ArtifactPreview artifact={a} online={online} />
                  <span className="af">
                    <b>{artifactName(a)}</b>
                    <small>{shortAgo(a.mtime, now)}</small>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
        {groups.map(({ group, threads }) =>
          !threads.length ? null : group === "resolved" ? (
            <div key={group} className="ovg">
              <button
                className={`more${resolvedOpen ? " op" : ""}`}
                aria-expanded={resolvedOpen}
                onClick={() => setResolvedOpen(!resolvedOpen)}
              >
                {tr("resolvedGroup")} {threads.length} <I n="right" s={13} />
              </button>
              {resolvedOpen && <div className="reslist">{threads.map((t) => row(group, t))}</div>}
            </div>
          ) : (
            <div key={group} className="ovg">
              <div className="ovh">
                {GROUP_NAME[group]} · {threads.length}
              </div>
              <div>{threads.map((t) => row(group, t))}</div>
            </div>
          ),
        )}
        {total === 0 && (
          <div className="empty">
            <span className="ei">
              <I n="bubble" s={24} />
            </span>
            <b>{tr("noThreads")}</b>
          </div>
        )}
      </>
    ) : (
      <Context
        project={props.project}
        coordinator={props.coordinator}
        settings={props.settings}
        agents={props.agents}
        onOpenSettings={props.onOpenSettings}
      />
    );

  if (props.pane)
    return (
      <div className="pin">
        <div className="phd ovp">
          {tabs}
          <button className="ib press" aria-label={tr("closePanel")} onClick={props.pane.onClose}>
            <I n="x" s={18} />
          </button>
        </div>
        <div className="pl ovl" key={tab}>
          {body}
          {menu}
        </div>
      </div>
    );
  return (
    <div className="view" id="view">
      {tabs}
      {body}
      <div className="end" />
      {menu}
    </div>
  );
}

/**
 * A project without a coordinator yet. With the orchestrator's model at hand it starts
 * by itself; otherwise the user picks who coordinates, among their favorite models.
 */
/** The pull request's state in a few words, as a thread's row tells it. */
function prWord(pr: NonNullable<Thread["pr"]>): string {
  if (pr.state === "merged") return tr("merged");
  if (pr.state === "closed") return tr("prClosed");
  if (pr.conflicts) return tr("conflict");
  if (pr.checks === "failed") return tr("failedChecks");
  if (pr.checks === "pending") return tr("runningChecks");
  if (pr.state === "draft") return tr("draft");
  if (pr.blocked) return tr("awaitingReview");
  if (pr.mergePending) return tr("checking");
  return prReady(pr) ? tr("readyToMerge") : tr("unknownChecks");
}

function prTone(pr: NonNullable<Thread["pr"]>): string {
  if (pr.state === "merged") return "merged";
  if (pr.state === "closed") return "closed";
  if (pr.conflicts || pr.checks === "failed") return "failed";
  if (pr.checks === "pending") return "pending";
  return "open";
}

/** How long a new project waits for the orchestrator's agent to say its models. */
const MODELS_WAIT_MS = 6_000;

export function CoordinatorStart(props: {
  project: Project;
  agents: AgentInfo[];
  favorites: Favorites;
  ready: boolean;
  /** Whether the WebSocket is currently open; defaults to true when omitted. */
  online?: boolean;
  onStart: (pick: ModelPick) => Promise<void>;
  onOpenConnections: () => void;
}) {
  const ready = props.agents.filter((a) => a.available);
  const online = props.online ?? true;
  const settings = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().coordinator,
  );
  const [pick, setPick] = useState<ModelPick>();
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string>();
  const picked =
    pick && ready.some((a) => a.id === pick.agentId)
      ? pick
      : coordinatorDefault(props.agents, props.favorites, settings);
  // The project's composer always speaks to its coordinator: with the orchestrator's model of
  // Réglages › Préférences at hand (Fable, else Neon's orchestrator), it starts by itself.
  // An agent may take long to say its models, or never (signed out): not waited for forever.
  const [starting, setStarting] = useState(false);
  const [patient, setPatient] = useState(true);
  const auto = autoCoordinator(props.agents, settings, patient);
  const orchestrator = auto.pick;
  const chosen = picked ?? orchestrator;
  useEffect(() => {
    if (!auto.waiting || !online) return;
    const timer = setTimeout(() => setPatient(false), MODELS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [auto.waiting, online]);
  const startRef = useRef(props.onStart);
  startRef.current = props.onStart;
  const orchAgent = orchestrator?.agentId;
  const orchModel = orchestrator?.model;
  const started = useRef<string | null>(null);
  useEffect(() => {
    if (!online) {
      started.current = null;
      return;
    }
    if (!props.ready || !orchAgent || pick) return;
    const key = `${props.project.id}:${orchAgent}:${orchModel ?? ""}`;
    if (started.current === key) return;
    started.current = key;
    setError(undefined);
    setStarting(true);
    startRef
      .current({ agentId: orchAgent, ...(orchModel ? { model: orchModel } : {}) })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setStarting(false));
  }, [props.ready, online, orchAgent, orchModel, pick, props.project.id]);
  // Claude's and Antigravity's models are only known once asked: asked once each, while there
  // is no coordinator, to find the orchestrator's model.
  const discovered = useRef(new Set<string>());
  useEffect(() => {
    if (!online) {
      discovered.current.clear();
      return;
    }
    if (!props.ready) return;
    for (const agent of props.agents) {
      if (agent.id !== "claude" && agent.id !== "antigravity") continue;
      if (!agent.available || agent.models || agent.modelsError) continue;
      const key = `${props.project.id}:${agent.id}`;
      if (discovered.current.has(key)) continue;
      discovered.current.add(key);
      connection.send({ type: "agent.discover", agentId: agent.id, projectId: props.project.id });
    }
  }, [props.ready, online, props.agents, props.project.id]);

  const { groups, favoritesOnly } = routeChoices(props.agents, props.favorites, chosen, all);
  const choices: Choice[] = groups.flatMap((g) =>
    g.options.map((o) => ({ value: o.value, label: o.label, group: g.agent.name })),
  );
  const value = chosen ? routeValue(chosen.agentId, chosen.model) : "";
  return (
    <div className="view" id="view">
      <div className="empty cst">
        {props.ready && ((!orchestrator && !auto.waiting) || !!error || !online) && (
          <>
            <span className="ei">
              <I n="branch" s={24} />
            </span>
            <b>{tr("projectCoordinator")}</b>
            {chosen ? (
              <>
                <div className="ins">
                  <ChoiceRow
                    title={tr("model")}
                    label={tr("coordinatorModel")}
                    showLabel
                    value={value}
                    shown={choices.find((c) => c.value === value)?.label ?? ""}
                    choices={choices}
                    {...(favoritesOnly || all
                      ? {
                          more: {
                            label: all ? tr("favorites") : tr("all"),
                            on: all,
                            toggle: () => setAll((on) => !on),
                          },
                        }
                      : {})}
                    onPick={(v) => {
                      const to = parseRouteValue(v);
                      if (to) setPick(to);
                    }}
                  />
                </div>
                <button
                  className="newth press"
                  disabled={starting}
                  onClick={() => {
                    if (starting) return;
                    setError(undefined);
                    setStarting(true);
                    props
                      .onStart(chosen)
                      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
                      .finally(() => setStarting(false));
                  }}
                >
                  {tr("enableCoordinator")}
                </button>
              </>
            ) : (
              <button className="newth press" onClick={props.onOpenConnections}>
                {tr("connectAgent")}
              </button>
            )}
          </>
        )}
        {error && (
          <span className="ppill err" role="alert">
            {error}
          </span>
        )}
      </div>
    </div>
  );
}
