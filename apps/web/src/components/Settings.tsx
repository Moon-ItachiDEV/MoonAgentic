import { serverText } from "../i18n/messages/server.ts";
import { tr, count as plural } from "../i18n/text.ts";
import { LanguageSettings } from "../i18n/LanguageSettings.tsx";
import { KeySettings } from "../access/KeySettings.tsx";
import { useRef, useLayoutEffect } from "react";
import { keyboardActive } from "../access/focus.ts";
import { useFocusScope } from "../access/focus.ts";
import {
  type AgentInfo,
  type CoordinatorSettings,
  type Favorites,
  type HermesStatus,
  type McpServerInfo,
  type Project,
  ROLE_SLOTS,
  ROLES,
  rolePick,
} from "@moonagentic/protocol";
import { modelNameOf } from "../model-label.ts";
import { lazy, Suspense, type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { connection } from "../connection.ts";
const ShareCheck = lazy(() => import("../sharing/ShareCheck.tsx"));
import { MemorySettings } from "./MemorySettings.tsx";
import "../v2/preferences.css";
import { setDefault, useDefaults } from "../defaults.ts";
import { BenchLauncher } from "../agent-bench/Launcher.tsx";
import { JourneyLauncher } from "../journey/Launcher.tsx";
import { copyDiagnosticText, downloadDiagnosticText } from "../diagnostics.ts";
import type { SettingsSection } from "../router.ts";
import { mcpAgentsLabel, mcpScopeLabel, scopeOf } from "../mcp-scope.ts";
import { isDiscussionsProject } from "../default-models.ts";
import { matchSections } from "../settings-search.ts";
import { formatPercent, tightest } from "../quotas.ts";
import { useQuotas } from "../use-quotas.ts";
import { ReadingControls } from "../access/ReadingControls.tsx";
import { readTheme, setTheme, subscribeTheme, type Theme } from "../theme.ts";
import { I } from "../v2/I.tsx";
import type { IconName } from "../v2/sprite.ts";
import { AppUpdateSettings, useApp } from "./AppUpdate.tsx";
import { openUpdateCard, pillOf, updateShown } from "../app-update.ts";
import type { AppInfo } from "@moonagentic/protocol";
import { RoleMascots } from "./RoleMascots.tsx";
import { MascotSettings } from "./MascotSettings.tsx";
import { Preferences } from "./Preferences.tsx";
import { PrefSection } from "../v2/Pref.tsx";
import { RemoteAccess } from "./RemoteAccess.tsx";
import { HermesSettings } from "./HermesSettings.tsx";
import { ActivityPage } from "./ActivityPage.tsx";
import { Usage } from "./Usage.tsx";
import { ChoiceRow } from "../v2/ChoiceRow.tsx";
import { useHermesState } from "../hermes.ts";
import {
  AgentAddSheet,
  AgentSheet,
  GithubSheet,
  useAgentChecks,
  useGithubStatus,
} from "./Connections.tsx";
const Matrix = lazy(() =>
  import("../configuration/Matrix.tsx").then((m) => ({ default: m.Matrix })),
);
import type { Catalog } from "../configuration/matrix.ts";
import { McpAddSheet, McpServerSheet } from "./McpSheets.tsx";
import { SkillsSettings } from "./Skills.tsx";
import { NotificationSettings } from "./NotificationSettings.tsx";
import { Privacy } from "./Privacy.tsx";

/** The sections, in the groups the list shows them in. */
const GROUPS: {
  id: SettingsSection;
  label: string;
  icon: IconName | "half" | "$";
  /** Other words a search finds it by. */
  keywords?: string;
}[][] = [
  [
    {
      id: "general",
      get label() {
        return tr("general");
      },
      icon: "gear",
    },
    {
      id: "notifications",
      get label() {
        return tr("notifications");
      },
      icon: "bell",
      get keywords() {
        return tr("notificationKeywords");
      },
    },
    {
      id: "appearance",
      get label() {
        return tr("appearance");
      },
      icon: "half",
      get keywords() {
        return tr("settingsAppearanceKeywords");
      },
    },
    {
      id: "mascots",
      get label() {
        return tr("mascots");
      },
      icon: "moon",
    },
    {
      id: "privacy",
      get label() {
        return tr("privacy");
      },
      icon: "lock",
      get keywords() {
        return tr("privacyKeywords");
      },
    },
  ],
  [
    {
      id: "agents",
      get label() {
        return tr("agents");
      },
      icon: "shield",
    },
    {
      id: "preferences",
      get label() {
        return tr("preferences");
      },
      icon: "star",
      get keywords() {
        return tr("prefKeywords");
      },
    },
    {
      id: "subscriptions",
      get label() {
        return tr("usage");
      },
      icon: "chart",
      get keywords() {
        return tr("usageKeywords");
      },
    },
  ],
  [
    {
      id: "mcp",
      get label() {
        return tr("connectionsMcp");
      },
      icon: "plug",
    },
    {
      id: "skills",
      get label() {
        return tr("skills");
      },
      icon: "$",
    },
    {
      id: "memory",
      get label() {
        return tr("memory");
      },
      icon: "book",
    },
  ],
  [
    {
      id: "remote",
      get label() {
        return tr("remote");
      },
      icon: "wifi",
    },
    { id: "hermes", label: "Hermes · Discord", icon: "tbubble" },
  ],
  [
    {
      id: "activity",
      get label() {
        return tr("activity");
      },
      icon: "clock",
      get keywords() {
        return tr("activityKeywords");
      },
    },
  ],
];
const SECTIONS = GROUPS.flat();
/**
 * The sentence under each section's title, in plain words: what the page is for. A page drawn
 * with `PrefPage` gives its own.
 */
const INTRO: Partial<Record<SettingsSection, string>> = {
  get general() {
    return tr("generalHint");
  },
  get appearance() {
    return tr("appearanceHint");
  },
  get mascots() {
    return tr("mascotHint");
  },
  get agents() {
    return tr("agentsHint");
  },
  get mcp() {
    return tr("mcpHint");
  },
  get skills() {
    return tr("skillsHint");
  },
  get remote() {
    return tr("remoteHint");
  },
  get hermes() {
    return tr("hermesHint");
  },
};
const THEMES: Record<Theme, string> = {
  get system() {
    return tr("system");
  },
  get light() {
    return tr("light");
  },
  get dark() {
    return tr("dark");
  },
};

/** One line of a group: what it sets, a word on its state when it has one, then its control. */
export function Row(props: { title: string; text?: ReactNode; children?: ReactNode }) {
  return (
    <div className="it ro">
      <span className="tx">
        {props.title}
        {props.text && <small>{props.text}</small>}
      </span>
      {props.children}
    </div>
  );
}

/** Foot of the settings list: a badge when a newer version is there, opening the update card. */
function VersionBadge(props: { app: AppInfo }) {
  if (!updateShown(props.app)) return <> {tr("upToDate")}</>;
  const pill = pillOf(props.app);
  return (
    <button
      className={`upbg press ${pill.tone}`}
      aria-haspopup="dialog"
      onClick={() => openUpdateCard()}
    >
      <svg className="upi" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle className="r" cx="8" cy="8" r="6.5" />
        <path className="a" d="M8 11.2V5M5.4 7.5 8 4.9l2.6 2.6" />
      </svg>
      {pill.text}
      {pill.tail && <span className="tl">{pill.tail}</span>}
    </button>
  );
}

export function Toggle(props: {
  label: string;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      className="tog"
      role="switch"
      aria-checked={props.on}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.on)}
    />
  );
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One-click redacted crash & multi-agent performance report export in Réglages › Général. */
function DiagnosticsGroup({ onFirstSteps }: { onFirstSteps: () => void }) {
  const [busy, setBusy] = useState<"copy" | "download" | null>(null);
  const [done, setDone] = useState<"copy" | "download" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), 2_500);
    return () => clearTimeout(timer);
  }, [done]);

  const [review, setReview] = useState<{
    text: string;
    generatedAt: number;
    action: "copy" | "download";
  }>();
  const run = async (action: "copy" | "download") => {
    setBusy(action);
    setDone(null);
    setError(null);
    try {
      setReview({ ...(await connection.diagnostics()), action });
    } catch (e: unknown) {
      setError(reason(e));
    } finally {
      setBusy(null);
    }
  };
  const save = async (text: string) => {
    if (!review) return;
    const { action } = review;
    const report = { ...review, text };
    setReview(undefined);
    setBusy(action);
    try {
      if (action === "copy") {
        const ok = await copyDiagnosticText(report.text);
        if (!ok) {
          downloadDiagnosticText(report.text, report.generatedAt);
          setDone("download");
          return;
        }
      } else {
        downloadDiagnosticText(report.text, report.generatedAt);
      }
      setDone(action);
    } catch (e: unknown) {
      setError(reason(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {review && (
        <Suspense fallback={null}>
          <ShareCheck
            source={[review.text]}
            dest={review.action === "copy" ? tr("clipboardHint") : tr("diagnosticFile")}
            label={review.action === "copy" ? tr("copyDiagnostic") : tr("downloadDiagnostic")}
            onClose={() => setReview(undefined)}
            onConfirm={(v) => void save(v[0]!)}
          />
        </Suspense>
      )}
      <div className="gl2">
        {tr("diagnostics")}
        <small>{tr("diagnosticsHint")}</small>
      </div>
      <div className="ins">
        <Row title={tr("firstStepsTitle")} text={tr("firstStepsHint")}>
          <button className="mini press" aria-haspopup="dialog" onClick={onFirstSteps}>
            {tr("open")}
          </button>
        </Row>
        <Row title={tr("pathTitle")} text={tr("pathInfo")}>
          <JourneyLauncher />
        </Row>
        <Row
          title={tr("diagnosticReport")}
          text={error ? <span className="erx">{error}</span> : tr("checkReport")}
        >
          <button className="mini press" disabled={busy !== null} onClick={() => void run("copy")}>
            {busy === "copy" ? tr("preparing") : done === "copy" ? tr("copied") : tr("copy")}
          </button>
          <button
            className="mini press"
            disabled={busy !== null}
            onClick={() => void run("download")}
          >
            {busy === "download"
              ? tr("preparing")
              : done === "download"
                ? tr("downloaded")
                : tr("download")}
          </button>
        </Row>
      </div>
    </>
  );
}

interface PageProps {
  agents: AgentInfo[];
  favorites: Favorites;
  coordinator: CoordinatorSettings;
  projects: Project[];
  /** Whether a code for /lock is set. */
  lockPin: boolean;
  projectId: string | undefined;
  mcpServers: McpServerInfo[];
  mcpSecretsError?: string | null;
  hermes: HermesStatus | null;
  onPickProject: (id: string) => void;
  /** The home stops offering the first steps once there is a project: they stay here. */
  onFirstSteps: () => void;
}

/** What the pages share with the layer: GitHub as the server reports it, and its sheet. */
interface GithubProps {
  github: ReturnType<typeof useGithubStatus>;
  onOpenGithub: () => void;
}

/** An agent's state in a sentence, under its name. */
function agentSentence(agent: AgentInfo, checking: boolean): { text: string; error?: true } {
  if (checking) return { text: tr("checking") };
  if (!agent.available) return { text: agent.hint ? serverText(agent.hint) : tr("notInstalled") };
  const check = agent.check;
  if (!check) return { text: tr("unchecked") };
  if (check.ok) return { text: tr("ready") };
  if (check.signInNeeded) return { text: tr("loginRequired") };
  return { text: check.error ?? tr("launchError"), error: true };
}

/**
 * The models each agent plays a role with (Réglages › Préférences), as the user reads them:
 * « Neon, Hydrogen, Carbon » when they share the start of their names.
 */
function roleModels(agents: AgentInfo[], settings: CoordinatorSettings): Map<string, string> {
  const names = new Map<string, string[]>();
  for (const role of ROLES) {
    for (const slot of ROLE_SLOTS) {
      const choice = rolePick(settings, role, slot, agents).choice;
      if (!choice) continue;
      const agent = agents.find((a) => a.id === choice.agentId);
      const name = modelNameOf(agent?.models, choice.model) ?? choice.model;
      if (!name) continue;
      const list = names.get(choice.agentId) ?? [];
      if (!list.includes(name)) list.push(name);
      names.set(choice.agentId, list);
    }
  }
  const shown = new Map<string, string>();
  for (const [id, list] of names) {
    const words = list.map((n) => n.split(" "));
    let same = 0;
    while (
      list.length > 1 &&
      words.every((w) => w.length > same + 1 && w[same] === words[0]![same])
    ) {
      same++;
    }
    shown.set(id, words.map((w) => w.slice(same).join(" ")).join(", "));
  }
  return shown;
}

/** « Agents »: each one with its state and the models it plays a role with; a line opens it. */
function AgentsPage({ agents, settings }: { agents: AgentInfo[]; settings: CoordinatorSettings }) {
  const [opened, setOpened] = useState<string>();
  const [adding, setAdding] = useState(false);
  const checks = useAgentChecks();
  const agent = agents.find((a) => a.id === opened);
  const models = roleModels(agents, settings);
  return (
    <>
      <div className="ins">
        {agents.map((a) => {
          const said = agentSentence(a, checks.checking(a));
          return (
            <button key={a.id} className="it" onClick={() => setOpened(a.id)}>
              <span className="tx">
                {a.name}
                <small className={said.error ? "erx" : undefined}>{said.text}</small>
              </span>
              <span className="rt agm">
                {a.available && models.get(a.id) && (
                  <span className="agmv" title={models.get(a.id)}>
                    {models.get(a.id)}
                  </span>
                )}
                <I n="right" s={15} />
              </span>
            </button>
          );
        })}
      </div>
      <div className="ins">
        <button className="it acc" onClick={() => setAdding(true)}>
          <I n="plus" s={18} />
          <span className="tx">{tr("addAgent")}</span>
        </button>
      </div>
      <BenchLauncher />
      <AgentSheet
        agent={agent}
        checking={!!agent && checks.checking(agent)}
        onCheck={() => agent && checks.check(agent)}
        onClose={() => setOpened(undefined)}
      />
      <AgentAddSheet open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

/** « Connexions et MCP »: the GitHub account, then the servers given to the agents. */
function McpPage(props: PageProps & GithubProps) {
  const [matrix, show] = useState(false);
  const [catalog, remember] = useState<Catalog>({});
  const [opened, setOpened] = useState<string>();
  const [adding, setAdding] = useState(false);
  const { status, checking } = props.github;
  return (
    <>
      <PrefSection title={tr("accounts")}>
        <button className="it" onClick={props.onOpenGithub}>
          <span className="ic">
            <I n="gh" s={18} />
          </span>
          <span className="tx">GitHub</span>
          <span className="rt">
            {status?.login ?? (checking ? "" : tr("disconnected"))}
            <I n="right" s={15} />
          </span>
        </button>
      </PrefSection>
      <PrefSection
        title={tr("mcpServers")}
        action={
          <button
            className="mini press pfadd"
            aria-label={tr("addServer")}
            onClick={() => setAdding(true)}
          >
            <I n="plus" s={14} />
            {tr("add")}
          </button>
        }
      >
        {props.mcpSecretsError && (
          <div className="it ro">
            <span className="tx">
              <small className="erx">{props.mcpSecretsError}</small>
            </span>
          </div>
        )}
        {props.mcpServers.length > 0 && (
          <button className="it" onClick={() => show(true)}>
            <span className="tx">
              {tr("mcpAccess")}
              <small>{tr("noCheck")}</small>
            </span>
          </button>
        )}
        {props.mcpServers.map((s) => (
          <button key={s.id} className="it" onClick={() => setOpened(s.id)}>
            <span className="tx">
              {s.name}
              <small>
                {mcpScopeLabel(scopeOf(s), props.projects)}
                {s.agentIds ? ` · ${mcpAgentsLabel(s.agentIds, props.agents)}` : ""}
              </small>
            </span>
            <span className="rt">
              {s.enabled ? (
                <span className="dvon">{tr("active")}</span>
              ) : (
                <span className="mof dot">{tr("stopped")}</span>
              )}
              <I n="right" s={15} />
            </span>
          </button>
        ))}
        {!props.mcpServers.length && !props.mcpSecretsError && (
          <div className="it ro">
            <span className="tx">
              {tr("noneYet")}
              <small>{tr("mcpIntro")}</small>
            </span>
          </div>
        )}
      </PrefSection>
      {matrix && (
        <Suspense fallback={null}>
          <Matrix
            servers={props.mcpServers}
            projects={props.projects}
            agents={props.agents}
            catalog={catalog}
            onClose={() => show(false)}
          />
        </Suspense>
      )}
      <McpServerSheet
        catalog={catalog}
        remember={(id, row) => remember((current) => ({ ...current, [id]: row }))}
        server={props.mcpServers.find((s) => s.id === opened)}
        projects={props.projects}
        agents={props.agents}
        onClose={() => setOpened(undefined)}
      />
      <McpAddSheet
        open={adding}
        projects={props.projects}
        agents={props.agents}
        onClose={() => setAdding(false)}
      />
    </>
  );
}

/** One section of the settings; every value here is real and takes effect at once. */
function SectionBody(props: PageProps & GithubProps & { section: SettingsSection }) {
  // Kept by the server: the same on every device.
  const { permissionMode: mode, isolated } = useDefaults();
  const theme = useSyncExternalStore(subscribeTheme, readTheme);

  switch (props.section) {
    case "general": {
      const open = props.projects.filter((p) => !p.locked && !isDiscussionsProject(p));
      return (
        <>
          <div className="ins">
            {open.length > 0 ? (
              <ChoiceRow
                title={tr("defaultProject")}
                text={tr("defaultProjectHint")}
                value={props.projectId ?? ""}
                shown={open.find((p) => p.id === props.projectId)?.name ?? tr("outside")}
                choices={open.map((p) => ({ value: p.id, label: p.name }))}
                onPick={props.onPickProject}
              />
            ) : (
              <Row title={tr("defaultProject")} text={tr("defaultProjectHint")}>
                <span className="rt">{tr("noProject")}</span>
              </Row>
            )}
            <div className="it ro col">
              <span className="tx">
                {tr("defaultPermissions")}
                <small>{tr("defaultPermissionHint")}</small>
              </span>
              <div className="seg three" role="radiogroup" aria-label={tr("defaultPermissions")}>
                <button
                  role="radio"
                  aria-checked={mode === "supervised"}
                  aria-pressed={mode === "supervised"}
                  onClick={() => setDefault({ permissionMode: "supervised" })}
                >
                  <I n="hand" s={15} />
                  {tr("supervised")}
                </button>
                <button
                  role="radio"
                  aria-checked={mode === "edits"}
                  aria-pressed={mode === "edits"}
                  title={tr("autoEditsHint")}
                  onClick={() => setDefault({ permissionMode: "edits" })}
                >
                  <I n="edit" s={15} />
                  {tr("autoEdits")}
                </button>
                <button
                  className="f"
                  role="radio"
                  aria-checked={mode === "full"}
                  aria-pressed={mode === "full"}
                  onClick={() => setDefault({ permissionMode: "full" })}
                >
                  <I n="bolt" s={15} />
                  {tr("fullAccess")}
                </button>
              </div>
            </div>
            <Row title={tr("separateBranch")} text={tr("separateBranchHint")}>
              <Toggle
                label={tr("separateBranch")}
                on={isolated}
                onChange={(on) => setDefault({ isolated: on })}
              />
            </Row>
          </div>
          <AppUpdateSettings row={Row} toggle={Toggle} />
          <DiagnosticsGroup onFirstSteps={props.onFirstSteps} />
        </>
      );
    }
    case "appearance":
      return (
        <>
          <div className="thg" role="radiogroup" aria-label={tr("theme")}>
            {(Object.keys(THEMES) as Theme[]).map((k) => (
              <button
                key={k}
                className="thp press"
                role="radio"
                aria-checked={theme === k}
                aria-pressed={theme === k}
                onClick={() => setTheme(k)}
              >
                <span className={`mini-ph ${k}`}>
                  <i />
                  <i />
                  <i />
                </span>
                <span className="rad" />
                {THEMES[k]}
              </button>
            ))}
          </div>
          <ReadingControls />
          <KeySettings />
          <LanguageSettings />
        </>
      );
    case "agents":
      return <AgentsPage agents={props.agents} settings={props.coordinator} />;
    case "mascots":
      return (
        <>
          <MascotSettings agents={props.agents} />
          <RoleMascots />
        </>
      );
    case "notifications":
      return <NotificationSettings />;
    case "preferences":
      return (
        <Preferences
          agents={props.agents}
          favorites={props.favorites}
          coordinator={props.coordinator}
        />
      );
    case "privacy":
      return <Privacy projects={props.projects} lockPin={props.lockPin} hermes={props.hermes} />;
    case "mcp":
      return <McpPage {...props} />;
    case "skills":
      return <SkillsSettings projects={props.projects} />;
    case "memory":
      return <MemorySettings projects={props.projects} />;
    case "remote":
      return <RemoteAccess hermes={props.hermes} />;
    case "hermes":
      return <HermesSettings hermes={props.hermes} />;
    case "activity":
      return <ActivityPage agents={props.agents} projects={props.projects} />;
    case "subscriptions":
      return <Usage agents={props.agents} />;
  }
}

/** The page's title folds into its header once the page is scrolled. */
function useScrolled() {
  const [scrolled, setScrolled] = useState(false);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) =>
    setScrolled(e.currentTarget.scrollTop > 34);
  return { scrolled, onScroll, reset: () => setScrolled(false) };
}

/**
 * The settings, over the whole app. On a phone the list of sections, then the section pushed
 * over it; on a wider screen the list where the side bar was and the section in the rest.
 */
export function SettingsLayer(
  props: PageProps & {
    section: SettingsSection;
    /** A phone shows the list, not the section. */
    list: boolean;
    wide: boolean;
    onPick: (section: SettingsSection) => void;
    onList: () => void;
    onClose: () => void;
  },
) {
  const [query, setQuery] = useState("");
  const github = useGithubStatus();
  const [githubOpen, setGithubOpen] = useState(false);
  const theme = useSyncExternalStore(subscribeTheme, readTheme);
  const quotas = useQuotas();
  const { app } = useApp();
  const root = useScrolled();
  const sub = useScrolled();
  // The layer slides in once it is there.
  const [on, setOn] = useState(false);
  // Hermes's state, for its line saying whether it is connected.
  useHermesState();
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector(".sheet.on")) return;
      event.preventDefault();
      if (!props.wide && !props.list) props.onList();
      else props.onClose();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  });

  const worst = Math.max(0, ...quotas.map((q) => tightest(q)?.usedPercent ?? 0));
  const ready = props.agents.filter((a) => a.available).length;
  const favorites = Object.values(props.favorites).reduce((n, list) => n + list.length, 0);
  const servers = props.mcpServers.filter((s) => s.enabled).length;
  const orchestrator = rolePick(props.coordinator, "orchestrateur", "main", props.agents).choice;
  const state: Partial<Record<SettingsSection, string>> = {
    appearance: THEMES[theme],
    agents: ready ? plural("ready", ready) : "",
    preferences: orchestrator
      ? (modelNameOf(
          props.agents.find((a) => a.id === orchestrator.agentId)?.models,
          orchestrator.model,
        ) ?? "")
      : favorites
        ? plural("favorites", favorites)
        : "",
    subscriptions: quotas.length ? formatPercent(worst) : "",
    mcp: servers ? plural("active", servers) : "",
    hermes: props.hermes ? (props.hermes.connected ? tr("connected") : tr("disconnected")) : "",
  };
  const shown = new Set(matchSections(SECTIONS, query).map((s) => s.id));
  const title = SECTIONS.find((s) => s.id === props.section)?.label ?? "";
  const subIn = props.wide || !props.list;
  const container = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  useFocusScope(container, true, { fallback: "#drawer .me" });
  useLayoutEffect(() => {
    if (!keyboardActive()) return;
    if (!subIn && previous.current?.isConnected) previous.current.focus({ preventScroll: true });
    else if (subIn)
      container.current?.querySelector<HTMLElement>("#ssub h1.lt")?.focus({ preventScroll: true });
  }, [subIn, props.section]);
  const pick = (section: SettingsSection) => {
    previous.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    sub.reset();
    props.onPick(section);
  };

  const search = (
    <label className="ssearch">
      <I n="search" s={17} />
      <input
        type="search"
        placeholder={tr("findSetting")}
        aria-label={tr("findSetting")}
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          const first = SECTIONS.find((s) => shown.has(s.id));
          if (e.key === "Enter" && first) pick(first.id);
          if (e.key === "Escape" && query) {
            e.preventDefault();
            setQuery("");
          }
        }}
      />
    </label>
  );

  return (
    <div ref={container} tabIndex={-1} className={`setl${on ? " on" : ""}`} id="setl">
      <div
        className={`spg root${subIn && !props.wide ? " back" : ""}${root.scrolled ? " sc" : ""}`}
        id="sroot"
        role="navigation"
        aria-label={tr("settings")}
        inert={subIn && !props.wide}
      >
        <div className="shdr">
          <button
            className="gb sback press"
            aria-label={tr("closeSettings")}
            onClick={props.onClose}
          >
            <I n={props.wide ? "x" : "back"} s={19} />
          </button>
          <b className="stitle">{tr("settings")}</b>
          <span className="sph" />
        </div>
        <div className="sscroll" onScroll={root.onScroll}>
          <h1 className="lt">{tr("settings")}</h1>
          {search}
          <button className="prof press" onClick={() => setGithubOpen(true)}>
            <span className="me sm" aria-hidden="true">
              {github.status?.login ? github.status.login[0]!.toUpperCase() : <I n="gh" s={20} />}
            </span>
            <span className="tx">
              <b>{github.status?.login ?? "GitHub"}</b>
              <small>
                <I n="gh" s={13} />
                {github.status?.login
                  ? tr("yourGithub")
                  : github.checking
                    ? tr("finding")
                    : tr("signIn")}
              </small>
            </span>
            <I n="right" s={15} />
          </button>
          {GROUPS.map((group) => {
            const rows = group.filter((s) => shown.has(s.id));
            if (!rows.length) return null;
            return (
              <div key={group[0]!.id} className="ins sg">
                {rows.map((s) => (
                  <button
                    key={s.id}
                    className="it"
                    aria-current={props.wide && s.id === props.section ? "true" : undefined}
                    onClick={() => pick(s.id)}
                  >
                    <span className="ic tile">
                      {s.icon === "half" ? (
                        <span className="half" />
                      ) : s.icon === "$" ? (
                        <span className="key">$</span>
                      ) : (
                        <I n={s.icon} s={17} />
                      )}
                    </span>
                    <span className="tx">{s.label}</span>
                    <span className="rt">
                      {state[s.id]}
                      <I n="right" s={15} />
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
          {!shown.size && <p className="snone">{tr("noneFound")}</p>}
          {app && (
            <p className="sver">
              <b>MoonAgentic</b> {app.version}
              <VersionBadge app={app} />
            </p>
          )}
        </div>
      </div>
      <div
        className={`spg sub${subIn ? " in" : ""}${sub.scrolled ? " sc" : ""}`}
        id="ssub"
        role="region"
        aria-label={title}
        inert={!subIn}
      >
        <div className="shdr">
          <button
            className="bk glass press"
            aria-label={tr("backToSettings")}
            onClick={props.onList}
          >
            <I n="back" s={20} />
            <span>{tr("settings")}</span>
          </button>
          <b className="stitle">{title}</b>
          <span className="sph" />
        </div>
        <div className="sscroll" key={props.section} onScroll={sub.onScroll}>
          <h1 className="lt" tabIndex={-1}>
            {title}
          </h1>
          {/* Every section in the « Préférences » style: fine cards, small controls, no blue. */}
          <div className="pf">
            {INTRO[props.section] && <p className="pfsub">{INTRO[props.section]}</p>}
            <SectionBody {...props} github={github} onOpenGithub={() => setGithubOpen(true)} />
          </div>
          <div style={{ height: 30 }} />
        </div>
      </div>
      <GithubSheet open={githubOpen} github={github} onClose={() => setGithubOpen(false)} />
    </div>
  );
}
