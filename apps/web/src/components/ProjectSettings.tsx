import { projectText, projectCount } from "../i18n/messages/project.ts";
import { tr } from "../i18n/text.ts";
import { region } from "../i18n/locale.ts";
import { RuleReview, ConfirmInstructions } from "../configuration/RuleReview.tsx";
import { ProjectProfiles } from "../configuration/Profiles.tsx";
import { DraftBench } from "../configuration/SkillBench.tsx";
import { openMissionDesk } from "../missions/open.ts";
import { QuotaForecast } from "./QuotaForecast.tsx";
import {
  type AgentInfo,
  type Artifact,
  type CoordinatorSettings,
  type FavoriteRef,
  type InstalledSkill,
  type Favorites,
  MAX_FALLBACK_MODELS,
  MAX_PROJECT_MEMORY,
  MAX_SETUP_FILE,
  type McpServerInfo,
  mcpReaches,
  PROJECT_COLORS,
  type Project,
  type ProjectColor,
  type ProjectSetup,
  type ProjectSkill,
  type RouteKind,
  routeFor,
  type Thread,
  utf8Bytes,
  WORK_KINDS,
} from "@moonagentic/protocol";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { connection, newId } from "../connection.ts";
import { isDiscussionsProject } from "../default-models.ts";
import { effortOf } from "../effort.ts";
import { modelLabel, modelNameOf } from "../model-label.ts";
import { COLOR_NAME } from "../project-colors.ts";
import {
  claudeAction,
  commandProblem,
  fits,
  oneLine,
  setupSkillOf,
  skillProblem,
} from "../project-setup.ts";
import { changeSkills, InstallSkill, SkillLists, useInstalledSkills } from "./Skills.tsx";
import { KIND_LABEL, shortAgo } from "../project-threads.ts";
import { renameKey } from "../rename.ts";
import { useThreadModel } from "../thread-model.ts";
import { I } from "../v2/I.tsx";
import { ModelChip, type Route } from "../v2/ModelChip.tsx";
import { type Section, SettingsWindow } from "../v2/SettingsWindow.tsx";
import { useScreen } from "../v2/use-screen.ts";
import { BranchCleanup } from "./BranchCleanup.tsx";
import { type Confirmation, ConfirmDialog } from "./ConfirmDialog.tsx";
import { lockedOnly, scopeSwitched } from "../mcp-switch.ts";
import { LookMenu } from "./NewProjectDialog.tsx";
import {
  findProjectIcons,
  PROJECT_ICON_PREFIX,
  projectIconLabel,
  projectIconName,
} from "../project-icons.ts";
import { ProjectIcon } from "./ProjectIcon.tsx";

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

export type ProjectSection = "general" | "memory" | "env" | "usage" | "advanced";
const SECTIONS: Section<ProjectSection>[] = [
  {
    id: "general",
    get label() {
      return tr("general");
    },
    icon: "gear",
  },
  {
    id: "memory",
    get label() {
      return tr("memory");
    },
    icon: "book",
  },
  {
    id: "env",
    get label() {
      return projectText("environment");
    },
    icon: "server",
  },
  {
    id: "usage",
    get label() {
      return tr("usage");
    },
    icon: "chart",
  },
  {
    id: "advanced",
    get label() {
      return projectText("advanced");
    },
    icon: "wrench",
  },
];

/** A page of its own inside a section, with a way back to it. */
type Sub = "fallback" | "icon" | null;

/** A project's fallback models while none were set: off, coming back once the quota is reset. */
const NO_FALLBACK = { on: false, back: true, models: [] as FavoriteRef[] };

/** The name a model goes by, from its agent's list, or its id while that is not known. */
const modelName = (agents: AgentInfo[], ref: FavoriteRef) => {
  const known = agents.find((a) => a.id === ref.agentId)?.models?.find((m) => m.id === ref.model);
  return known ? modelLabel(known) : ref.model;
};

/** What a route is called: its model, or its agent while it has none. */
export const routeName = (agents: AgentInfo[], route: Route | undefined): string | undefined => {
  if (!route) return undefined;
  const agent = agents.find((a) => a.id === route.agentId);
  return modelNameOf(agent?.models, route.model) ?? agent?.name ?? route.agentId;
};

/** A size in kilobytes, as « 0,1 / 256 Ko » shows it. */
const kb = (bytes: number) =>
  (bytes / 1024).toLocaleString(region(), { maximumFractionDigits: bytes < 10_240 ? 1 : 0 });

/** Thousands as « 12,4 k ». */
const thousands = (n: number) =>
  n >= 1000 ? `${(n / 1000).toLocaleString(region(), { maximumFractionDigits: 1 })} k` : String(n);

/**
 * A project's settings, in sections as the Claude app shows them: Général (name, icon, models,
 * archive), Mémoire (AGENTS.md, shared memory, skills, commands), Environnement (repository,
 * MCP servers), Utilisation (its threads and what they made) and Avancée (pause, restart,
 * lock). A window on an iPad or a computer, a sheet with the sections as pills on a phone.
 */
export function ProjectSettings(props: {
  project: Project;
  open: boolean;
  /** The section to open on. */
  section?: ProjectSection;
  coordinator: Thread | undefined;
  /** The project's threads, its coordinator left out. */
  threads: Thread[];
  agents: AgentInfo[];
  favorites: Favorites;
  settings: CoordinatorSettings;
  mcpServers: McpServerInfo[];
  projects: Project[];
  onClose: () => void;
  onLock: () => void;
  onRemove: () => void;
  onOpenThread: (id: string) => void;
  onOpenMcp: () => void;
}) {
  const { project, open } = props;
  const projectId = project.id;
  const [section, setSection] = useState<ProjectSection>(props.section ?? "general");
  const [sub, setSub] = useState<Sub>(null);
  const [setup, setSetup] = useState<ProjectSetup>();
  const [loadError, setLoadError] = useState<string>();
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSection(props.section ?? "general");
    setSub(null);
    setLoadError(undefined);
    let live = true;
    connection
      .ask({ type: "project.setup", requestId: newId(), projectId })
      .then((reply) => live && setSetup(reply.setup))
      .catch((e: unknown) => live && setLoadError(why(e)));
    return () => {
      live = false;
    };
    // Read again each time it opens: the folder may have changed meanwhile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId]);

  /** Sends a change and shows the folder as the server reads it after. */
  const change: Change = async (message) => {
    const reply = await connection.ask(message);
    setSetup(reply.setup);
  };
  /** Reads the folder again, after a skill was installed, moved or removed. */
  const reload = () => {
    connection
      .ask({ type: "project.setup", requestId: newId(), projectId })
      .then((reply) => setSetup(reply.setup))
      .catch(() => {});
  };
  const pick = (next: ProjectSection) => {
    setSub(null);
    setSection(next);
  };

  let body: ReactNode;
  if (sub === "fallback") {
    body = (
      <>
        <Back label={tr("general")} onBack={() => setSub(null)} />
        <h2>{projectText("fallbackModel")}</h2>
        <FallbackPane
          projectId={projectId}
          agents={props.agents}
          fallback={project.quota?.fallback ?? NO_FALLBACK}
          onChange={(fallback) =>
            connection.send({ type: "project.setQuotaRules", projectId, fallback })
          }
        />
      </>
    );
  } else if (sub === "icon") {
    body = (
      <>
        <Back label={tr("general")} onBack={() => setSub(null)} />
        <IconPane project={project} />
      </>
    );
  } else if (section === "general") {
    body = (
      <General
        setup={setup}
        onSetup={setSetup}
        {...props}
        onFallback={() => setSub("fallback")}
        onIcons={() => setSub("icon")}
        onConfirm={setConfirm}
      />
    );
  } else if (section === "memory") {
    body = (
      <Memory
        key={projectId}
        refresh={setSetup}
        projectId={projectId}
        setup={setup}
        loadError={loadError}
        change={change}
        onReload={reload}
        onConfirm={setConfirm}
      />
    );
  } else if (section === "env") {
    body = (
      <Environment
        project={project}
        projects={props.projects}
        mcpServers={props.mcpServers}
        onBranches={() => setCleaning(true)}
        onOpenMcp={props.onOpenMcp}
      />
    );
  } else if (section === "usage") {
    body = (
      <Usage
        project={project}
        open={open}
        threads={props.threads}
        agents={props.agents}
        onOpenThread={props.onOpenThread}
      />
    );
  } else {
    body = (
      <Advanced
        project={project}
        coordinator={props.coordinator}
        threads={props.threads}
        agents={props.agents}
        onLock={props.onLock}
        onConfirm={setConfirm}
      />
    );
  }

  return (
    <>
      <SettingsWindow
        open={open}
        onClose={props.onClose}
        title={tr("projectSettings")}
        sections={SECTIONS}
        section={section}
        onSection={pick}
        className="pset"
      >
        {body}
      </SettingsWindow>
      <BranchCleanup open={cleaning} project={project} onClose={() => setCleaning(false)} />
      {confirm && <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />}
    </>
  );
}

/** A way back from a page of its own to its section. */
function Back(props: { label: string; onBack: () => void }) {
  return (
    <button type="button" className="ppback" onClick={props.onBack}>
      <I n="back" s={15} />
      {props.label}
    </button>
  );
}

/** One setting on a line: its name, maybe a second line, and what changes it on the right. */
export function Row(props: {
  label: ReactNode;
  sub?: ReactNode;
  className?: string;
  style?: React.CSSProperties;
  children?: ReactNode;
}) {
  return (
    <div className={`ppr${props.className ? ` ${props.className}` : ""}`} style={props.style}>
      <div className="ppl">
        {props.label}
        {props.sub && <small>{props.sub}</small>}
      </div>
      {props.children}
    </div>
  );
}

/** An on/off switch at the end of a line. */
export function Toggle(props: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      className="tog"
      role="switch"
      aria-checked={props.on}
      aria-label={props.label}
      onClick={() => props.onChange(!props.on)}
    />
  );
}

/** The project's name, saved when it is left or on Enter; Escape puts the saved one back. */
function NameField(props: { project: Project; onIcons: () => void }) {
  const { project } = props;
  const discussions = isDiscussionsProject(project);
  const { roomy } = useScreen();
  const [name, setName] = useState(project.name);
  const [look, setLook] = useState(false);
  const icon = useRef<HTMLButtonElement>(null);
  useEffect(() => setName(project.name), [project.name]);
  const save = () => {
    if (discussions) return setName(project.name);
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean) return setName(project.name);
    if (clean !== project.name) {
      connection.send({ type: "project.rename", projectId: project.id, name: clean });
    }
  };
  return (
    <label className={`ppnm${project.color ? ` pc-${project.color}` : ""}`}>
      <button
        ref={icon}
        type="button"
        className="ppic"
        aria-label={projectText("iconColor")}
        aria-expanded={look}
        onClick={(e) => {
          e.preventDefault();
          if (roomy) setLook((on) => !on);
          else props.onIcons();
        }}
      >
        <ProjectIcon project={project} size={18} />
      </button>
      <input
        aria-label={tr("projectName")}
        value={name}
        maxLength={120}
        autoComplete="off"
        readOnly={discussions}
        onChange={(e) => {
          if (!discussions) setName(e.target.value);
        }}
        onBlur={save}
        onKeyDown={(e) => {
          if (discussions) return;
          // Not while a word is being composed (Japanese, Chinese…): that Enter ends the word.
          const does = renameKey({ key: e.key, isComposing: e.nativeEvent.isComposing });
          if (does === "save") e.currentTarget.blur();
          if (does === "cancel") {
            e.preventDefault();
            e.stopPropagation();
            setName(project.name);
          }
        }}
      />
      {look && (
        <LookMenu
          anchor={icon}
          icon={project.icon ?? ""}
          color={project.color ?? null}
          onIcon={(next) => sendLook(project.id, next, project.color)}
          onColor={(next) => sendLook(project.id, project.icon, next ?? undefined)}
          onClose={() => setLook(false)}
        />
      )}
    </label>
  );
}

function General(props: {
  project: Project;
  coordinator: Thread | undefined;
  agents: AgentInfo[];
  favorites: Favorites;
  settings: CoordinatorSettings;
  setup?: ProjectSetup;
  onSetup: (setup: ProjectSetup) => void;
  onFallback: () => void;
  onIcons: () => void;
  onConfirm: (confirm: Confirmation) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const { project, coordinator, agents, favorites, settings } = props;
  const { roomy } = useScreen();
  const projectId = project.id;
  const [kinds, setKinds] = useState(false);
  const setCoordinator = useThreadModel(coordinator);
  const own = settings.projectRoutes?.[projectId] ?? {};
  const fallback = project.quota?.fallback ?? NO_FALLBACK;
  const general = (kind: RouteKind) =>
    routeFor(settings, undefined, kind === "default" ? undefined : kind, agents);
  const coordinatorName = coordinator
    ? (routeName(agents, coordinator) ?? tr("coordinator"))
    : undefined;
  const setRoute = (kind: RouteKind, route: Route | undefined) =>
    connection.send({
      type: "coordinator.setRoute",
      kind,
      projectId,
      ...(route ? { agentId: route.agentId } : {}),
      ...(route?.model ? { model: route.model } : {}),
      ...(route?.settings ? { settings: route.settings } : {}),
    });
  const routeChip = (kind: RouteKind, label: string) => {
    // What applies while the project sets nothing: the general route, or its own default.
    const inherited =
      kind === "default"
        ? (routeName(agents, general("default")) ?? coordinatorName ?? tr("coordinator"))
        : (routeName(agents, own.default ?? general(kind)) ?? coordinatorName ?? tr("coordinator"));
    return (
      <ModelChip
        label={label}
        agents={agents}
        favorites={favorites}
        value={own[kind]}
        unset={inherited}
        clear={kind === "default" ? projectText("generalSetting") : projectText("sameThreads")}
        row={!roomy}
        onChange={(route) => setRoute(kind, route)}
      />
    );
  };
  const fallbackText =
    !fallback.on || !fallback.models.length
      ? projectText("no")
      : modelName(agents, fallback.models[0]!) +
        (fallback.models.length > 1 ? ` +${fallback.models.length - 1}` : "");
  const running = coordinator?.status === "running" || coordinator?.status === "waiting";
  const coordinatorEffort =
    coordinator &&
    effortOf(
      agents.find((a) => a.id === coordinator.agentId),
      coordinator.model,
      coordinator.settings,
    );

  const coordinatorChip = coordinator && (
    <ModelChip
      row={!roomy}
      label={tr("coordinator")}
      agents={agents}
      favorites={favorites}
      value={{
        agentId: coordinator.agentId,
        ...(coordinator.model ? { model: coordinator.model } : {}),
        ...(coordinatorEffort
          ? { settings: { [coordinatorEffort.setting.id]: coordinatorEffort.value } }
          : {}),
      }}
      disabled={running}
      onChange={setCoordinator}
    />
  );
  const quotaResumeToggle = (
    <Toggle
      on={!!project.quota?.resume}
      label={projectText("resumeThreadsWhenQuotasReset")}
      onChange={(resume) => connection.send({ type: "project.setQuotaRules", projectId, resume })}
    />
  );

  const models = roomy ? (
    <>
      <h4>{projectText("models")}</h4>
      <Row label={tr("coordinator")}>
        {coordinatorChip ?? <span className="ppmu">{projectText("notRunYet")}</span>}
      </Row>
      <Row label={tr("chatThreads")}>{routeChip("default", tr("chatThreads"))}</Row>
      <button
        type="button"
        className="ppkinds"
        aria-expanded={kinds}
        onClick={() => setKinds((on) => !on)}
      >
        {projectText("typeWork")}
        <span className={`pprc${kinds ? " on" : ""}`}>
          <I n="right" s={13} />
        </span>
      </button>
      {kinds &&
        WORK_KINDS.map((kind, i) => (
          <Row
            key={kind}
            label={KIND_LABEL[kind]}
            className="sub pprt in"
            style={{ "--i": i } as React.CSSProperties}
          >
            {routeChip(kind, projectText("threads", KIND_LABEL[kind]))}
          </Row>
        ))}
      <Row label={projectText("fallbackModel")}>
        <button
          type="button"
          className="ppch"
          aria-label={projectText("fallbackModel2", fallbackText)}
          onClick={props.onFallback}
        >
          {fallbackText}
          <span className="pcv">
            <I n="right" s={13} />
          </span>
        </button>
      </Row>
      <Row label={projectText("automaticallyResumeThreadsWhenQuotas")}>{quotaResumeToggle}</Row>
    </>
  ) : (
    <>
      <div className="gl2">{projectText("models")}</div>
      <div className="ins">
        {coordinatorChip}
        {routeChip("default", tr("chatThreads"))}
        <button type="button" className="it" onClick={() => setKinds((on) => !on)}>
          <span className="tx">{projectText("typeWork")}</span>
          <span className={`pprc${kinds ? " on" : ""}`}>
            <I n="right" s={15} />
          </span>
        </button>
        {kinds &&
          WORK_KINDS.map((kind) => <div key={kind}>{routeChip(kind, KIND_LABEL[kind])}</div>)}
        <button type="button" className="it" onClick={props.onFallback}>
          <span className="tx">{projectText("fallbackModel")}</span>
          <span className="rt">
            {fallbackText}
            <I n="right" s={15} />
          </span>
        </button>
        <div className="it ro">
          <span className="tx">{projectText("resumeThreadsWhenQuotasReset")}</span>
          {quotaResumeToggle}
        </div>
      </div>
    </>
  );

  const archive = () =>
    connection.send({ type: "project.setArchived", projectId, archived: !project.archived });
  const discussions = isDiscussionsProject(project);
  return (
    <>
      {roomy && <h2>{tr("general")}</h2>}
      {roomy ? (
        <Row label={projectText("nameIcon")}>
          <NameField project={project} onIcons={props.onIcons} />
        </Row>
      ) : (
        <>
          <div className="gl2">{projectText("nameIcon")}</div>
          <NameField project={project} onIcons={props.onIcons} />
        </>
      )}
      {props.setup && !discussions && (
        <ProjectProfiles
          projectId={project.id}
          agents={props.agents}
          own={own}
          setup={props.setup}
          onChange={(current) =>
            props.onSetup({
              ...props.setup!,
              rules: current.rules,
              rulesUpdatedAt: current.rulesUpdatedAt,
            })
          }
        />
      )}
      {models}
      {roomy ? (
        <>
          <div className="pphr" />
          {!discussions && (
            <Row label={project.archived ? tr("unarchive") : projectText("archiveProject")}>
              <button type="button" className="ppbt" onClick={archive}>
                <I n="archive" s={15} />
                {project.archived ? projectText("unarchive") : tr("archive")}
              </button>
            </Row>
          )}
          <h4>{projectText("dangerZone")}</h4>
          <Row label={tr("removeApp")}>
            <button
              type="button"
              className="ppbt red"
              onClick={() => {
                props.onClose();
                props.onRemove();
              }}
            >
              <I n="x" s={14} />
              {tr("remove")}
            </button>
          </Row>
        </>
      ) : (
        <div className="ins">
          {!discussions && (
            <button type="button" className="it" onClick={archive}>
              <span className="ic">
                <I n="archive" s={17} />
              </span>
              <span className="tx">
                {project.archived ? tr("unarchive") : projectText("archiveProject")}
              </span>
            </button>
          )}
          <button
            type="button"
            className="it dng"
            onClick={() => {
              props.onClose();
              props.onRemove();
            }}
          >
            <span className="ic">
              <I n="x" s={17} />
            </span>
            <span className="tx">{tr("removeApp")}</span>
          </button>
        </div>
      )}
    </>
  );
}

/** A text kept by MoonAgentic or in the folder, saved by its own button once changed. */
function TextSetting(props: {
  title: string;
  /** On the right of its title: its file, or when it was last written. */
  aside?: ReactNode;
  label: string;
  saved: string;
  disabled: boolean;
  placeholder: string;
  max: number;
  confirmRules?: boolean;
  onSave: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const initial = useRef(props.saved);
  const now = text ?? props.saved;
  const bytes = utf8Bytes(now);
  const dirty = text !== undefined && text.replace(/\r\n/g, "\n").trim() !== props.saved.trim();
  const save = async () => {
    if (text === undefined || busy || bytes > props.max) return;
    if (props.confirmRules && initial.current !== props.saved) {
      setError(projectText("instructionsChangedMeantimeReadCurrent"));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await props.onSave(text);
      setText(undefined);
    } catch (e) {
      setError(why(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h4>
        {props.title}
        {props.aside && <span className="pps">{props.aside}</span>}
      </h4>
      <textarea
        className="ppta"
        aria-label={props.label}
        value={now}
        disabled={props.disabled}
        placeholder={props.placeholder}
        spellCheck={false}
        onChange={(e) => {
          if (text === undefined) initial.current = props.saved;
          setText(e.target.value);
        }}
      />
      <div className="ppct">
        {error && <span className="mer">{error}</span>}
        <span className={bytes > props.max ? "mer" : undefined}>
          {projectText("kb", kb(bytes), kb(props.max))}
        </span>
        {dirty && (
          <>
            <button type="button" className="ppbt sm" onClick={() => setText(undefined)}>
              {tr("cancel")}
            </button>
            {props.confirmRules ? (
              <ConfirmInstructions
                before={props.saved}
                after={now}
                enabled={bytes <= props.max}
                busy={busy}
                save={save}
                error={error}
              />
            ) : (
              <button
                type="button"
                className="ppbt sm on"
                disabled={busy || bytes > props.max}
                onClick={() => void save()}
              >
                {projectText("save")}
              </button>
            )}
          </>
        )}
      </div>
    </>
  );
}

function Memory(props: {
  refresh: (setup: ProjectSetup) => void;
  projectId: string;
  setup: ProjectSetup | undefined;
  loadError: string | undefined;
  change: Change;
  onReload: () => void;
  onConfirm: (confirm: Confirmation) => void;
}) {
  const { setup, projectId, change } = props;
  const { roomy } = useScreen();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const waiting = props.loadError ?? projectText("readingFolder");
  const link = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await change({ type: "project.linkClaude", requestId: newId(), projectId });
    } catch (e) {
      setError(why(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {roomy && <h2>{tr("memory")}</h2>}
      {setup && <RuleReview projectId={projectId} refresh={props.refresh} />}
      {setup?.rules.tooBig ? (
        <>
          <h4>{projectText("instructionsAgents")}</h4>
          <Row label="AGENTS.md" sub={projectText("tooLargeEditedHere")} />
        </>
      ) : (
        <TextSetting
          key={`rules${setup ? "" : "-wait"}`}
          title={projectText("instructionsAgents")}
          aside={
            <span className="ppfile">
              <I n="file" s={13} />
              AGENTS.md
            </span>
          }
          confirmRules
          label={projectText("contentsAgentsMd")}
          saved={setup?.rules.text ?? ""}
          disabled={!setup}
          placeholder={setup ? "AGENTS.md" : waiting}
          max={MAX_SETUP_FILE}
          onSave={(text) =>
            change({
              type: "project.saveRules",
              requestId: newId(),
              projectId,
              text,
              expected: setup?.rules.text,
            })
          }
        />
      )}
      {setup && !setup.rules.tooBig && (
        <Row
          label="Claude Code"
          sub={
            setup.claude === "imports"
              ? projectText("readsAgentsMdThroughClaude")
              : setup.claude === "missing"
                ? projectText("readsClaudeMdNotAgents")
                : projectText("claudeMdDoesNotImport")
          }
        >
          {setup.claude === "imports" ? (
            <span className="ppok">{projectText("linked")}</span>
          ) : (
            setup.rules.exists && (
              <button
                type="button"
                className="ppbt"
                title={claudeAction(setup.claude)}
                disabled={busy}
                onClick={() => void link()}
              >
                {projectText("link")}
              </button>
            )
          )}
        </Row>
      )}
      {setup?.uncommitted && (
        <Row
          label={projectText("notCommittedYet")}
          sub={<span className="mono">{setup.uncommitted.join(", ")}</span>}
        />
      )}
      {error && <p className="snone mer">{error}</p>}
      <TextSetting
        key={`memory${setup ? "" : "-wait"}`}
        title={projectText("sharedMemory")}
        aside={
          setup?.memory.updatedAt
            ? projectText("update", agoText(setup.memory.updatedAt))
            : undefined
        }
        label={projectText("projectsSharedMemory")}
        saved={setup?.memory.text ?? ""}
        disabled={!setup}
        placeholder={setup ? projectText("decisionsConventionsKnownPitfalls") : waiting}
        max={MAX_PROJECT_MEMORY}
        onSave={(text) =>
          change({ type: "project.saveMemory", requestId: newId(), projectId, text })
        }
      />
      <h4>Skills</h4>
      {setup ? (
        <SkillsTab setup={setup} projectId={projectId} change={change} onReload={props.onReload} />
      ) : (
        <p className="snone">{waiting}</p>
      )}
      <h4>{tr("commands")}</h4>
      {setup ? (
        <CommandsTab
          setup={setup}
          projectId={projectId}
          change={change}
          onConfirm={props.onConfirm}
        />
      ) : (
        <p className="snone">{waiting}</p>
      )}
    </>
  );
}

/** « il y a 2 h », « hier »… */
const agoText = (at: number) => {
  const said = shortAgo(at, Date.now());
  return /^\d/.test(said) ? `il y a ${said}` : said;
};

function Environment(props: {
  project: Project;
  projects: Project[];
  mcpServers: McpServerInfo[];
  onBranches: () => void;
  onOpenMcp: () => void;
}) {
  const { project } = props;
  const { roomy } = useScreen();
  const folder = project.path.split(/[\\/]/).filter(Boolean).pop() ?? project.path;
  const toggle = (server: McpServerInfo, on: boolean) =>
    connection.send({
      type: "mcp.setScope",
      id: server.id,
      ...scopeSwitched(server, project.id, on),
      allRoles: !!server.allRoles,
    });
  const scope = (server: McpServerInfo) => {
    const except = server.exceptProjectIds ?? [];
    if (!server.projectIds) {
      return !except.length
        ? tr("allProjects")
        : except.length === 1 && except[0] === project.id
          ? projectText("allExceptProject")
          : projectCount("allExceptProjects", except.length, except.length);
    }
    const n = server.projectIds.length;
    return n === 0
      ? tr("noProject")
      : n === 1 && server.projectIds[0] === project.id
        ? projectText("project2")
        : projectCount("projects", n, n);
  };
  // A locked project's own servers are not shown here.
  const servers = props.mcpServers.filter(
    (s) => mcpReaches(s, project.id) || !lockedOnly(s, props.projects),
  );
  return (
    <>
      {roomy && <h2>{projectText("environment")}</h2>}
      <h4>{projectText("repository")}</h4>
      <div className="ppbox">
        <div className="ppi">
          <span className="ppii">
            <I n={project.git ? "branch" : "folder"} s={16} />
          </span>
          <span className="ppit">
            {folder}
            <small className="mono">{project.path}</small>
          </span>
        </div>
        {project.git && (
          <button type="button" className="ppi" onClick={props.onBranches}>
            <span className="ppii">
              <I n="branch" s={16} />
            </span>
            <span className="ppit">Branches</span>
            <span className="ppir">
              <I n="right" s={13} />
            </span>
          </button>
        )}
        {project.git && (
          <div className="ppi">
            <span className="ppii">
              <I n="refresh" s={16} />
            </span>
            <span className="ppit">{projectText("updateGithub")}</span>
            <Toggle
              on={project.autoPull !== false}
              label={projectText("updateGithub")}
              onChange={(on) =>
                connection.send({ type: "project.setAutoPull", projectId: project.id, on })
              }
            />
          </div>
        )}
        {project.git && (
          <div className="ppi">
            <span className="ppii">
              <I n="merge" s={16} />
            </span>
            <span className="ppit">{projectText("deleteBranchAfterMerging")}</span>
            <Toggle
              on={project.deleteMerged !== false}
              label={projectText("deleteBranchAfterMerging")}
              onChange={(on) =>
                connection.send({ type: "project.setDeleteMerged", projectId: project.id, on })
              }
            />
          </div>
        )}
        {project.git && (
          <div className="ppi">
            <span className="ppii">
              <I n="pr" s={16} />
            </span>
            <span className="ppit">
              {projectText("reviewPrsAutomatically")}
              <small>{projectText("publishesMoonagenticReviewStatusSummary")}</small>
            </span>
            <Toggle
              on={!!project.autoReview}
              label={projectText("reviewPrsAutomatically")}
              onChange={(on) =>
                connection.send({ type: "project.setAutoReview", projectId: project.id, on })
              }
            />
          </div>
        )}
      </div>
      <h4>{tr("mcpServers")}</h4>
      <div className="ppbox">
        {servers.map((server) => (
          <div className="ppi" key={server.id}>
            <span className="ppii">
              <I n="plug" s={16} />
            </span>
            <span className="ppit">
              {server.name}
              <small>
                {server.enabled ? scope(server) : projectText("turnedOff", scope(server))}
              </small>
            </span>
            {server.enabled ? (
              <Toggle
                on={mcpReaches(server, project.id)}
                label={projectText("project3", server.name)}
                onChange={(on) => toggle(server, on)}
              />
            ) : (
              <span className="ppir">
                <span className="ppst off" />
                {projectText("turnedOff2")}
              </span>
            )}
          </div>
        ))}
        <button type="button" className="ppi add" onClick={props.onOpenMcp}>
          <span className="ppii">
            <I n="plus" s={16} />
          </span>
          <span className="ppit">{tr("addServer")}</span>
        </button>
      </div>
    </>
  );
}

/** What a thread is at, in a word, and its dot's tint. */
const stateOf = (t: Thread): [string, string] =>
  t.archived
    ? [projectText("done"), "ok"]
    : t.status === "waiting"
      ? ["t'attend", "w"]
      : t.status === "running"
        ? [tr("underway"), "ac"]
        : t.status === "error"
          ? [projectText("error"), "er"]
          : [projectText("idle"), ""];

/** How many threads the table shows before « Afficher les autres ». */
const SHOWN_THREADS = 5;

function Usage(props: {
  project: Project;
  open: boolean;
  threads: Thread[];
  agents: AgentInfo[];
  onOpenThread: (id: string) => void;
}) {
  const { threads, agents } = props;
  const { roomy } = useScreen();
  const [all, setAll] = useState(false);
  const [artifacts, setArtifacts] = useState<Artifact[] | null>(null);
  useEffect(() => {
    if (!props.open) return;
    let live = true;
    connection
      // This project's only: the others' folders are not looked at.
      .ask({ type: "artifacts.list", requestId: newId(), projectId: props.project.id })
      .then((reply) => live && setArtifacts(reply.artifacts))
      .catch(() => live && setArtifacts(null));
    return () => {
      live = false;
    };
  }, [props.open, props.project.id]);
  const mine = artifacts?.filter((a) => a.projectId === props.project.id);
  const done = threads.filter((t) => t.archived).length;
  const atWork = threads.filter(
    (t) => !t.archived && (t.status === "running" || t.status === "waiting"),
  ).length;
  const prs = threads.filter((t) => t.pr);
  const added = prs.reduce((n, t) => n + (t.pr?.additions ?? 0), 0);
  const removed = prs.reduce((n, t) => n + (t.pr?.deletions ?? 0), 0);
  const counted = prs.some((t) => t.pr?.additions !== undefined);
  const made = (t: Thread) => {
    const parts: string[] = [];
    if (t.pr) {
      parts.push(`PR #${t.pr.number}${t.pr.state === "merged" ? projectText("merged") : ""}`);
      if (t.pr.additions !== undefined) parts.push(`+${t.pr.additions} −${t.pr.deletions ?? 0}`);
    }
    const files = mine?.filter((a) => a.threadId === t.id).length ?? 0;
    if (files) parts.push(projectCount("artifacts", files, files));
    return parts.join(" · ") || "—";
  };
  // The threads at work first, then the most recent.
  const sorted = [...threads].sort(
    (a, b) => Number(!!a.archived) - Number(!!b.archived) || b.updatedAt - a.updatedAt,
  );
  const shown = all ? sorted : sorted.slice(0, SHOWN_THREADS);
  const modelOf = (t: Thread) =>
    routeName(agents, { agentId: t.agentId, ...(t.model ? { model: t.model } : {}) }) ?? "";
  return (
    <>
      {roomy && <h2>{tr("usage")}</h2>}
      <div className="ppstats">
        <div>
          <b>{done}</b>
          <span>{projectText("finishedThreads")}</span>
        </div>
        <div>
          <b>{atWork}</b>
          <span>{projectText("threadsProgress")}</span>
        </div>
        <div>
          <b>{prs.length}</b>
          <span>Pull requests</span>
        </div>
        {counted && (
          <div className="wide2">
            <b>
              <span className="pl">+{thousands(added)}</span>{" "}
              <span className="mn">−{thousands(removed)}</span>
            </b>
            <span>{projectText("codeChanges")}</span>
          </div>
        )}
        {mine && (
          <div>
            <b>{mine.length}</b>
            <span>{tr("artifacts")}</span>
          </div>
        )}
      </div>
      {threads.length > 0 && (
        <>
          <h4>{tr("chatThreads")}</h4>
          {roomy ? (
            <table className="pptb">
              <thead>
                <tr>
                  <th>{tr("termThread")}</th>
                  <th>{projectText("achievements")}</th>
                  <th>{tr("model")}</th>
                  <th>{projectText("status")}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((t) => {
                  const [state, tint] = stateOf(t);
                  return (
                    <tr key={t.id}>
                      <td>
                        <a
                          href={`#/thread/${t.id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            props.onOpenThread(t.id);
                          }}
                        >
                          {t.title}
                        </a>
                      </td>
                      <td className="mu">{made(t)}</td>
                      <td className="mu">{modelOf(t)}</td>
                      <td>
                        <span className={`st ${tint}`}>
                          <i />
                          {state}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="ins ppthr">
              {shown.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="it"
                  onClick={() => props.onOpenThread(t.id)}
                >
                  <span className="tx">
                    {t.title}
                    <small>
                      {[made(t), modelOf(t), stateOf(t)[0]]
                        .filter((x) => x && x !== "—")
                        .join(" · ")}
                    </small>
                  </span>
                  <I n="right" s={15} />
                </button>
              ))}
            </div>
          )}
          {!all && sorted.length > SHOWN_THREADS && (
            <button type="button" className="ppmore" onClick={() => setAll(true)}>
              {projectText("showOthers", sorted.length - SHOWN_THREADS)}
            </button>
          )}
        </>
      )}
    </>
  );
}

/** « 24 nov. » */
const dayOf = (at: number) =>
  new Date(at).toLocaleDateString(region(), { day: "numeric", month: "short" });

function Advanced(props: {
  project: Project;
  coordinator: Thread | undefined;
  threads: Thread[];
  agents: AgentInfo[];
  onLock: () => void;
  onConfirm: (confirm: Confirmation) => void;
}) {
  const { project, coordinator } = props;
  const { roomy } = useScreen();
  const [restarting, setRestarting] = useState(false);
  const [confirmAll, askAll] = useState<boolean>();
  const [error, setError] = useState<string>();
  const atWork = props.threads.filter((t) => !t.archived && t.status === "running").length;
  const coordinatorBusy = coordinator?.status === "running" || coordinator?.status === "waiting";
  const restart = async () => {
    setRestarting(true);
    setError(undefined);
    try {
      await connection.ask(
        { type: "coordinator.restart", requestId: newId(), projectId: project.id },
        30_000,
      );
    } catch (e) {
      setError(why(e));
    } finally {
      setRestarting(false);
    }
  };
  return (
    <>
      {roomy && <h2>{projectText("advanced")}</h2>}
      <div className="ppbox ppadv">
        <div className="ppi">
          <span className="ppii">
            <I n="clock" s={16} />
          </span>
          <span className="ppit">
            {projectText("missionActivity")}
            <small>{projectText("checkWhatStoppedResumeSelection")}</small>
          </span>
          <button
            type="button"
            className="ppbt act"
            onClick={() => openMissionDesk(project.id, undefined, true)}
          >
            {projectText("watch")}
          </button>
        </div>
        <div className="ppi">
          <span className="ppii">
            <I n={project.paused ? "play" : "pause"} s={16} />
          </span>
          <span className="ppit">
            {project.paused ? projectText("resumeProject") : projectText("pauseProject")}
            <small>
              <span className={`ppst${project.paused ? " off" : ""}`} />{" "}
              {project.paused
                ? tr("paused")
                : projectText(
                    "active",
                    atWork ? projectCount("threadsWorking", atWork, atWork) : "",
                  )}
            </small>
          </span>
          <button
            type="button"
            className={`ppbt act${project.paused ? " on" : ""}`}
            onClick={() => askAll(!project.paused)}
          >
            {project.paused ? tr("resume") : "Pause"}
          </button>
        </div>
        {confirmAll === !project.paused && (
          <div className="detail-card">
            <p>
              {confirmAll
                ? projectText("askAllActiveThreadsStop")
                : projectText("turnProjectAutomaticQueuesBack")}
            </p>
            <div className="detail-actions">
              <button type="button" className="b2 soft press" onClick={() => askAll(undefined)}>
                {tr("cancel")}
              </button>
              <button
                type="button"
                className="b2 ink press"
                onClick={() => {
                  connection.send({
                    type: "project.setPaused",
                    projectId: project.id,
                    paused: confirmAll,
                  });
                  askAll(undefined);
                }}
              >
                {projectText("confirm")}
              </button>
            </div>
          </div>
        )}
        <div className="ppi">
          <span className="ppii">
            <I n="refresh" s={16} />
          </span>
          <span className="ppit">
            {projectText("restartCoordinator")}
            <small>
              {coordinator
                ? `${routeName(props.agents, coordinator) ?? tr("coordinator")} · ${coordinatorBusy ? projectText("working") : projectText("idle")}`
                : projectText("notRunYet")}
            </small>
          </span>
          <button
            type="button"
            className="ppbt act"
            disabled={!coordinator || restarting}
            onClick={() => void restart()}
          >
            {restarting ? projectText("restarting") : projectText("restart")}
          </button>
        </div>
        <div className="ppi">
          <span className="ppii">
            <I n="archive" s={16} />
          </span>
          <span className="ppit">
            {projectText("archiveConversation")}
            <small>
              {coordinator
                ? projectText("since", dayOf(coordinator.createdAt))
                : projectText("notRunYet")}
            </small>
          </span>
          <button
            type="button"
            className="ppbt act"
            disabled={!coordinator}
            onClick={() =>
              props.onConfirm({
                title: projectText("archiveConversation2"),
                text: "",
                action: tr("archive"),
                run: async () => {
                  await connection.ask(
                    { type: "coordinator.archive", requestId: newId(), projectId: project.id },
                    30_000,
                  );
                },
              })
            }
          >
            {tr("archive")}
          </button>
        </div>
        <div className="ppi">
          <span className="ppii">
            <I n="lock" s={16} />
          </span>
          <span className="ppit">
            {tr("lockWithCode")}
            <small>{projectText("appCode")}</small>
          </span>
          <button type="button" className="ppbt act" onClick={props.onLock}>
            {projectText("lock")}
          </button>
        </div>
      </div>
      {error && <p className="snone mer">{error}</p>}
    </>
  );
}

type SetupRequest = Extract<
  Parameters<typeof connection.ask>[0],
  {
    type:
      | "project.saveRules"
      | "project.saveMemory"
      | "project.linkClaude"
      | "project.saveCommand"
      | "project.removeCommand"
      | "project.saveSkill"
      | "project.removeSkill";
  }
>;
type Change = (message: SetupRequest) => Promise<void>;

/**
 * « Modèle de secours »: when a model's quota runs out, the thread goes on with the first of
 * these that still has some, in the order they were picked; and goes back to its own once
 * that one's quota is reset, unless told not to.
 */
function FallbackPane(props: {
  projectId: string;
  agents: AgentInfo[];
  fallback: { on: boolean; back: boolean; models: FavoriteRef[] };
  onChange: (next: { on: boolean; back: boolean; models: FavoriteRef[] }) => void;
}) {
  const { agents, fallback, onChange } = props;
  const [simulate, setSimulate] = useState(false);
  const ready = agents.filter((a) => a.available);
  // Keep the user's ranking and let them free a slot even after a model disappeared.
  const missing = fallback.models.filter((ref) => {
    const agent = ready.find((a) => a.id === ref.agentId);
    return !agent?.models?.some((m) => m.id === ref.model);
  });
  // The check each agent had when « Lire ses modèles » was pressed: over once it has another.
  const [asked, setAsked] = useState<Record<string, number | null>>({});
  const discover = (agent: AgentInfo) => {
    if (
      !connection.send({ type: "agent.discover", agentId: agent.id, projectId: props.projectId })
    ) {
      connection.notify(tr("offlineServer"));
      return;
    }
    setAsked((was) => ({ ...was, [agent.id]: agent.check?.at ?? null }));
  };
  const reading = (agent: AgentInfo) =>
    asked[agent.id] !== undefined && asked[agent.id] === (agent.check?.at ?? null);
  const rankOf = (agentId: string, model: string) =>
    fallback.models.findIndex((m) => m.agentId === agentId && m.model === model);
  const toggle = (agentId: string, model: string) => {
    const rank = rankOf(agentId, model);
    const models =
      rank >= 0
        ? fallback.models.filter((_, i) => i !== rank)
        : [...fallback.models, { agentId, model }].slice(0, MAX_FALLBACK_MODELS);
    onChange({ ...fallback, models });
  };
  return (
    <>
      {simulate && (
        <QuotaForecast
          projectId={props.projectId}
          agents={agents}
          onClose={() => setSimulate(false)}
        />
      )}
      <div className="ins">
        <button className="it" onClick={() => setSimulate(true)}>
          <span className="tx">{projectText("simulateLimit")}</span>
        </button>
        <div className="it ro">
          <span className="tx">{projectText("switchFallback")}</span>
          <button
            className="tog"
            role="switch"
            aria-checked={fallback.on}
            aria-label={projectText("switchFallback")}
            onClick={() => onChange({ ...fallback, on: !fallback.on })}
          />
        </div>
        <div className="it ro">
          <span className="tx">{projectText("comeBackWhenQuotaResets")}</span>
          <button
            className="tog"
            role="switch"
            aria-checked={fallback.back}
            aria-label={projectText("comeBackWhenQuotaResets")}
            onClick={() => onChange({ ...fallback, back: !fallback.back })}
          />
        </div>
      </div>
      <div className={fallback.on ? "" : "fboff"}>
        {missing.length > 0 && (
          <>
            <div className="gl2">{projectText("notCatalog")}</div>
            <div className="ins">
              {missing.map(({ agentId, model }) => {
                const name = agents.find((a) => a.id === agentId)?.name ?? agentId;
                return (
                  <button
                    key={JSON.stringify([agentId, model])}
                    className="it fva"
                    disabled={!fallback.on}
                    aria-label={projectText("removeFallbackModels", model, name)}
                    onClick={() => toggle(agentId, model)}
                  >
                    <span className="tx">
                      {model}
                      <small>{name}</small>
                    </span>
                    <span className="fvr">{rankOf(agentId, model) + 1}</span>
                    <span className="lk">{tr("remove")}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}
        {ready.map((agent) => (
          <div key={agent.id}>
            <div className="gl2">
              {agent.name}
              <span className="sp" />
              {reading(agent) ? (
                <span className="ppill" role="status">
                  {agent.models ? tr("refreshing") : tr("fetchingModels")}
                </span>
              ) : (
                <button className="lk" onClick={() => discover(agent)}>
                  {agent.models
                    ? tr("refresh")
                    : agent.modelsError
                      ? tr("retry")
                      : tr("fetchModels")}
                </button>
              )}
            </div>
            {agent.modelsError && !reading(agent) && (
              <p className="snone mer" role="alert">
                {agent.models
                  ? projectText("couldntRefreshShowingCachedList")
                  : projectText("modelsCantRead")}{" "}
                {agent.modelsError}
              </p>
            )}
            {agent.models?.length === 0 && !agent.modelsError && (
              <p className="snone">{tr("noModelChoice")}</p>
            )}
            {!!agent.models?.length && (
              <div className="ins">
                {agent.models.map((m) => {
                  const rank = rankOf(agent.id, m.id);
                  const name = modelLabel(m);
                  const full = rank < 0 && fallback.models.length >= MAX_FALLBACK_MODELS;
                  return (
                    <button
                      key={m.id}
                      className="it fva"
                      aria-pressed={rank >= 0}
                      aria-label={name}
                      disabled={!fallback.on || full}
                      onClick={() => toggle(agent.id, m.id)}
                    >
                      <span className="tx">{name}</span>
                      {rank >= 0 && <span className="fvr">{rank + 1}</span>}
                      <span className="fvc">
                        <I n="check" s={14} />
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

/** Sends a project's icon and tint: an empty icon puts back the folder. */
const sendLook = (projectId: string, icon: string | undefined, color: ProjectColor | undefined) =>
  connection.send({
    type: "project.setLook",
    projectId,
    icon: (icon ?? "").trim() || null,
    color: color ?? null,
  });

/** What a project's icon is called: its folder, one of the drawn icons, or what was typed. */
const iconName = (icon: string | undefined) => {
  const drawn = projectIconName(icon);
  return !icon ? tr("folder") : drawn ? projectIconLabel(drawn) : icon;
};

/** The tints a project can take; the one it has takes it back to the usual tint. */
function Swatches({ project }: { project: Project }) {
  return (
    <div className="sw" role="radiogroup" aria-label={projectText("color")}>
      {PROJECT_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          role="radio"
          aria-checked={project.color === color}
          aria-pressed={project.color === color}
          aria-label={COLOR_NAME[color]}
          title={COLOR_NAME[color]}
          style={{ "--c": `var(--pc-${color})` } as React.CSSProperties}
          onClick={() =>
            sendLook(project.id, project.icon, project.color === color ? undefined : color)
          }
        />
      ))}
    </div>
  );
}

/** Every icon a project can wear, in its tint, with a search. */
function IconPane({ project }: { project: Project }) {
  const [query, setQuery] = useState("");
  const keep = (icon: string) => sendLook(project.id, icon, project.color);
  const found = findProjectIcons(query);
  const q = query.trim().toLowerCase();
  const showFolder = !q || "dossier".startsWith(q) || "folder".startsWith(q);
  const current = project.icon ?? "";
  const tint = project.color ? ` pc-${project.color}` : "";

  return (
    <>
      <div className={`ipv${tint}`}>
        <span className="pv">
          <ProjectIcon project={project} size={28} />
        </span>
        <span className="tx">
          <b>{project.name}</b>
          <small>
            {iconName(project.icon)}
            {project.color ? ` · ${COLOR_NAME[project.color]}` : ""}
          </small>
        </span>
      </div>
      <div className="ins">
        <Swatches project={project} />
      </div>
      <label className="fld ipq">
        <I n="search" s={19} />
        <input
          aria-label={projectText("searchIcon")}
          placeholder={tr("find")}
          value={query}
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className={`ins${tint}`}>
        <div className="ipk" role="radiogroup" aria-label={projectText("icon")}>
          {showFolder && (
            <button
              type="button"
              role="radio"
              aria-checked={!current}
              aria-label={tr("folder")}
              title={tr("folder")}
              onClick={() => keep("")}
            >
              <I n="folder" s={22} />
            </button>
          )}
          {found.map((name) => (
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={current === PROJECT_ICON_PREFIX + name}
              aria-label={projectIconLabel(name)}
              title={projectIconLabel(name)}
              onClick={() => keep(PROJECT_ICON_PREFIX + name)}
            >
              <svg width={22} height={22} aria-hidden="true">
                <use href={`#pi-${name}`} />
              </svg>
            </button>
          ))}
        </div>
        {found.length === 0 && !showFolder && <p className="snone">{projectText("noIcon")}</p>}
      </div>
    </>
  );
}

interface Draft {
  name: string;
  description: string;
  text: string;
}

/** The form of a command or a skill being written. */
function Editor(props: {
  label: string;
  draft: Draft;
  /** Why the name typed cannot be kept, or nothing. */
  problemFor: (name: string) => string | undefined;
  bench?: boolean;
  descriptionNeeded?: boolean;
  textLabel: string;
  textHint: string;
  onSave: (draft: Draft) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(props.draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Said once something is typed, not on an empty new form.
  const problem = props.problemFor(draft.name);
  const missing =
    (props.descriptionNeeded && !draft.description.trim()) ||
    !draft.text.trim() ||
    !fits(draft.text);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || missing) return;
    setBusy(true);
    setError(undefined);
    try {
      await props.onSave(draft);
    } catch (e) {
      setError(why(e));
      setBusy(false);
    }
  };
  return (
    <form className="pse" onSubmit={submit} aria-label={props.label}>
      <div className="gl2">{projectText("name")}</div>
      <label className="fld">
        <input
          className="mono"
          aria-label={projectText("name")}
          value={draft.name}
          autoFocus
          onChange={(e) => setDraft({ ...draft, name: e.target.value.trim() })}
        />
      </label>
      {draft.name && problem && <p className="snone mer">{problem}</p>}
      <div className="gl2">
        Description{props.descriptionNeeded ? "" : projectText("optionalMark")}
      </div>
      <label className="fld">
        <input
          aria-label="Description"
          value={draft.description}
          maxLength={500}
          onChange={(e) => setDraft({ ...draft, description: oneLine(e.target.value) })}
        />
      </label>
      <div className="gl2">{props.textLabel}</div>
      <label className="fld ta">
        <textarea
          className="mono"
          aria-label={props.textLabel}
          placeholder={props.textHint}
          value={draft.text}
          spellCheck={false}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
        />
      </label>
      {props.bench && (
        <DraftBench
          installed={props.draft.text}
          draft={draft.text}
          setDraft={(text) => setDraft({ ...draft, text })}
        />
      )}
      {!fits(draft.text) && <p className="snone mer">{projectText("textTooLong")}</p>}
      {error && <p className="snone mer">{error}</p>}
      <div className="cfa">
        <button className="b2 ink press" disabled={busy || !!problem || missing}>
          {projectText("save")}
        </button>
        <button type="button" className="b2 soft press" onClick={props.onCancel}>
          {tr("cancel")}
        </button>
      </div>
    </form>
  );
}

function CommandsTab(props: {
  setup: ProjectSetup;
  projectId: string;
  change: Change;
  onConfirm: (confirm: Confirmation) => void;
}) {
  // The command being written: a new one (no previous name) or one of the project's.
  const [editing, setEditing] = useState<{ previous?: string; draft: Draft } | null>(null);
  const commands = props.setup.commands;
  if (editing) {
    return (
      <Editor
        label={editing.previous ? projectText("edit", editing.previous) : projectText("newCommand")}
        draft={editing.draft}
        problemFor={(name) => commandProblem(name, commands, editing.previous)}
        textLabel={projectText("messageSentAgent")}
        textHint={projectText("argumentsStandsWhatTypeAfter")}
        onSave={async (draft) => {
          await props.change({
            type: "project.saveCommand",
            requestId: newId(),
            projectId: props.projectId,
            name: draft.name,
            ...(editing.previous ? { previous: editing.previous } : {}),
            description: draft.description.trim(),
            template: draft.text,
          });
          setEditing(null);
        }}
        onCancel={() => setEditing(null)}
      />
    );
  }
  return (
    <div className="ins">
      {commands.map((c) => (
        <div key={c.name} className="it ro">
          <button
            className="mpick"
            aria-label={projectText("edit", c.name)}
            onClick={() =>
              setEditing({
                previous: c.name,
                draft: { name: c.name, description: c.description, text: c.template },
              })
            }
          >
            <span className="tx">
              <span className="mono">/{c.name}</span>
              {c.description && <small>{c.description}</small>}
            </span>
          </button>
          <button
            className="mini"
            aria-label={projectText("delete", c.name)}
            onClick={() =>
              props.onConfirm({
                title: projectText("delete2", c.name),
                text: projectText("fileRemovedProjectFolder"),
                action: tr("removeForever"),
                run: () =>
                  props.change({
                    type: "project.removeCommand",
                    requestId: newId(),
                    projectId: props.projectId,
                    name: c.name,
                  }),
              })
            }
          >
            {tr("removeForever")}
          </button>
        </div>
      ))}
      <button
        className="it acc"
        onClick={() => setEditing({ draft: { name: "", description: "", text: "" } })}
      >
        <I n="plus" s={18} />
        <span className="tx">{projectText("newCommand")}</span>
      </button>
    </div>
  );
}

function SkillsTab(props: {
  setup: ProjectSetup;
  projectId: string;
  change: Change;
  /** Reads the project's folder again. */
  onReload: () => void;
}) {
  const [editing, setEditing] = useState<{ skill?: ProjectSkill; draft: Draft } | null>(null);
  const projects = useSyncExternalStore(connection.subscribe, () => connection.getState().projects);
  const { skills: installed, error } = useInstalledSkills();
  const skills = props.setup.skills;
  // A skill installed, moved or removed here changes the folder: it is read again, so the
  // skill just installed can be written from here at once.
  const reload = useRef(props.onReload);
  reload.current = props.onReload;
  useEffect(() => {
    if (installed) reload.current();
  }, [installed]);
  if (editing) {
    return (
      <Editor
        label={editing.skill ? projectText("edit2", editing.skill.name) : projectText("newSkill")}
        draft={editing.draft}
        problemFor={(name) => skillProblem(name, skills, editing.skill)}
        bench
        descriptionNeeded
        textLabel="Instructions"
        textHint={projectText("whatAgentFollowsWhenCall")}
        onSave={async (draft) => {
          await props.change({
            type: "project.saveSkill",
            requestId: newId(),
            projectId: props.projectId,
            ...(editing.skill ? { path: editing.skill.path } : {}),
            name: draft.name,
            description: draft.description.trim(),
            body: draft.text,
          });
          // The list of installed skills shows it too.
          void changeSkills(() => connection.ask({ type: "skills.list", requestId: newId() }));
          setEditing(null);
        }}
        onCancel={() => setEditing(null)}
      />
    );
  }
  // A skill of the project's own folders can be written here.
  const editable = (s: InstalledSkill) => {
    const own = setupSkillOf(s, props.projectId, skills);
    if (!own) return undefined;
    return () =>
      setEditing({
        skill: own,
        draft: { name: own.name, description: own.description, text: own.body },
      });
  };
  return (
    <>
      {error && <p className="snone">{error}</p>}
      {installed && (
        <SkillLists
          skills={installed}
          projects={projects}
          projectId={props.projectId}
          editable={editable}
        />
      )}
      <div className="ins">
        <InstallSkill projects={projects} installed={installed ?? []} projectId={props.projectId} />
        <button
          className="it acc"
          onClick={() => setEditing({ draft: { name: "", description: "", text: "" } })}
        >
          <I n="edit" s={18} />
          <span className="tx">{projectText("newSkill")}</span>
        </button>
      </div>
    </>
  );
}
