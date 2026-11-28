import {
  type AgentInfo,
  type Item,
  MAX_PAGE_ITEMS,
  type PendingQuestion,
  type PendingRequest,
  type Project,
  type Schedule,
  type Thread,
} from "@moonagentic/protocol";
import { onThreadLink } from "./components/Markdown.tsx";
import { wholeThread } from "./whole-thread.ts";
import { renameKey, sendRename } from "./rename.ts";
import { onDemand } from "./on-demand.tsx";
import {
  Fragment,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Composer as PlainComposer } from "./components/Composer.tsx";
import { LogCard } from "./components/LogCard.tsx";
import { Presence } from "./components/Presence.tsx";
import { type Confirmation, ConfirmDialog } from "./components/ConfirmDialog.tsx";
import { AppUpdateHostOnDemand } from "./components/UpdateBar.tsx";
import { TopRight, UpdCap } from "./components/UpdateCapsule.tsx";
import { Home } from "./components/Home.tsx";
import { LockSheet } from "./components/LockSheet.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import type { QuickAction } from "./quick-actions.ts";
import { ProjectRequests, projectRequests } from "./components/ProjectRequests.tsx";
import { RequestsDialog } from "./components/RequestsDialog.tsx";
import { PairGate } from "./components/PairGate.tsx";
import { CoordinatorStart, ProjectOverview } from "./components/ProjectPage.tsx";
import { ProjectIcon } from "./components/ProjectIcon.tsx";
import type { ProjectSection } from "./components/ProjectSettings.tsx";
import { PullRequests } from "./components/PullRequests.tsx";
import { steady, useSame } from "./steady.tsx";
import { coordinatorOf, listedThreads, waitingCount } from "./project-threads.ts";
import { Sidebar as PlainSidebar } from "./components/Sidebar.tsx";
import { TabBar, type TabPop, TabPopover } from "./components/TabBar.tsx";
import { teamActive } from "./team-rows.ts";
import { PlanChip, PlanPill } from "./components/ThreadPlan.tsx";
import { ThreadView } from "./components/ThreadView.tsx";
import { DecisionCard } from "./components/DecisionCard.tsx";
import { connection, newId } from "./connection.ts";
import { downloadMarkdown, exportFileName, threadMarkdown } from "./export.ts";
import { isDiscussionsProject, isLooseHome, looseDefault } from "./default-models.ts";
import { waits } from "./decision.ts";
import { focusItem } from "./focus.ts";
import { askUnlock, lockProject } from "./lock.ts";
import { AppLock, lockApp } from "./components/AppLock.tsx";
import { startProject } from "./project-pick.ts";
import { readPref, writePref } from "./prefs.ts";
import { tightest } from "./quotas.ts";
import { navigate, useRoute } from "./router.ts";
import { useQuotas } from "./use-quotas.ts";
import { useShellState, useThreadOpenQuestion } from "./use-store.ts";
import { I, Sprite } from "./v2/I.tsx";
import type { IconName } from "./v2/sprite.ts";
import { Ring } from "./v2/Ring.tsx";
import { Sheet } from "./v2/Sheet.tsx";
import { QuotaList } from "./components/Subscriptions.tsx";
import { carry, setDockTeller } from "./v2/keyboard.ts";
import { useScrFlags } from "./v2/scr.ts";
import { screenClasses, useScreen } from "./v2/use-screen.ts";

export { ErrorBoundary };

// The planner and the settings are loaded on demand, so they stay out of the main chunk.
const Planner = lazy(() =>
  import("./components/Planner.tsx").then((m) => ({ default: m.Planner })),
);
// Opened now and then: its editors stay out of the first load.
const ProjectMenu = lazy(() =>
  import("./components/ProjectMenu.tsx").then((m) => ({ default: m.ProjectMenu })),
);
const DiscussionSettings = onDemand(() =>
  import("./components/DiscussionSettings.tsx").then((m) => m.DiscussionSettings),
);
const ProjectSettings = onDemand(() =>
  import("./components/ProjectSettings.tsx").then((m) => m.ProjectSettings),
);
// A thread's whole plan, loaded the first time its pill is touched.
const PlanPanel = lazy(() =>
  import("./components/PlanPanel.tsx").then((m) => ({ default: m.PlanPanel })),
);
const PlanPop = lazy(() =>
  import("./components/PlanPanel.tsx").then((m) => ({ default: m.PlanPop })),
);
const Artifacts = lazy(() =>
  import("./components/Artifacts.tsx").then((m) => ({ default: m.Artifacts })),
);
const SettingsLayer = lazy(() =>
  import("./components/Settings.tsx").then((m) => ({ default: m.SettingsLayer })),
);
// Opened now and then too: loaded the first time, then kept for their closing animation.
const TeamDialog = onDemand(() => import("./components/TeamDialog.tsx").then((m) => m.TeamDialog));
const ReviewDialog = onDemand(() =>
  import("./components/ReviewDialog.tsx").then((m) => m.ReviewDialog),
);
const ScheduleDialog = onDemand(() =>
  import("./components/ScheduleDialog.tsx").then((m) => m.ScheduleDialog),
);
// The two heaviest of the screens one tap away. Out of the first load, and asked for as soon
// as the page is drawn (they are in place, closed, from the start): the first tap finds them
// there, where a screen fetched at the tap answers a third of a second late.
const NewProjectDialog = onDemand(() =>
  import("./components/NewProjectDialog.tsx").then((m) => m.NewProjectDialog),
);
const ReviewPanel = onDemand(() =>
  import("./components/ReviewPanel.tsx").then((m) => m.ReviewPanel),
);

// While an agent writes, the page is told sixty times a second: the side bar and the
// composer show none of that text, and stay as they are.
const Sidebar = steady(PlainSidebar);
const Composer = steady(PlainComposer);

/** Subscribes only to one thread's open question so streaming text never re-renders the dock. */
function ThreadDecisionCard(props: {
  thread: Thread;
  requests: PendingRequest[];
  questions: PendingQuestion[];
  threads: Thread[];
  agents: AgentInfo[];
  own: boolean;
  onOpenThread: (id: string, itemId: string) => void;
}) {
  const asked = useThreadOpenQuestion(props.thread);
  const list = useMemo(
    () =>
      waits({
        thread: props.thread,
        asked,
        requests: props.requests,
        questions: props.questions,
        own: props.own,
      }),
    [props.thread, asked, props.requests, props.questions, props.own],
  );
  return (
    <DecisionCard
      waits={list}
      threadId={props.thread.id}
      threads={props.threads}
      agents={props.agents}
      onOpenThread={props.onOpenThread}
    />
  );
}

export function App() {
  const state = useShellState();
  const route = useRoute();
  const [drawer, setDrawer] = useState(false);
  /** The list open above one of the phone's tabs, on the home page. */
  const [tabPop, setTabPop] = useState<TabPop>(null);
  /** The open thread's « … » menu. */
  const [threadMenu, setThreadMenuNow] = useState(false);
  /** The menu shrinks back to its button before it leaves the page. */
  const [threadMenuOut, setThreadMenuOut] = useState(false);
  const setThreadMenu = (on: boolean) => {
    if (!on && threadMenu) setThreadMenuOut(true);
    // Opened again while it was still closing: the closing is over, or it would be cut short
    // the next time it closes.
    if (on) {
      setThreadMenuOut(false);
      setThreadPage({ page: "main" });
    }
    setThreadMenuNow(on);
  };
  /**
   * The page the menu shows: its actions, or the projects to move the conversation to. A turn of
   * page slides its lines in from the side it goes to, while the menu takes its new height.
   */
  const [threadPage, setThreadPage] = useState<{ page: "main" | "move"; from?: number }>({
    page: "main",
  });
  const threadMenuRef = useRef<HTMLDivElement>(null);
  const turnMenuPage = (page: "main" | "move") =>
    setThreadPage({ page, from: threadMenuRef.current?.offsetHeight });
  useLayoutEffect(() => {
    const menu = threadMenuRef.current;
    if (!menu || threadPage.from === undefined) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    menu.animate([{ height: `${threadPage.from}px` }, { height: `${menu.offsetHeight}px` }], {
      duration: 380,
      easing: "cubic-bezier(0.32, 1.25, 0.5, 1)",
    });
  }, [threadPage]);
  useEffect(() => {
    if (!threadMenuOut) return;
    const timer = setTimeout(() => setThreadMenuOut(false), 230);
    return () => clearTimeout(timer);
  }, [threadMenuOut]);
  /** The open thread's plan, opened from its pill at the top of the page. */
  const [planOpen, setPlanOpenNow] = useState(false);
  /** Opened once: its panel is loaded, and stays on the page for its closing. */
  const [planLoaded, setPlanLoaded] = useState(false);
  const setPlanOpen = (on: boolean) => {
    if (on) setPlanLoaded(true);
    setPlanOpenNow(on);
  };
  /** On the iPad and the computer, the pill the plan hangs from. */
  const [planAnchor, setPlanAnchor] = useState<HTMLElement | null>(null);
  const openPlanFrom = (anchor: HTMLElement) => {
    if (planOpen) return setPlanOpen(false);
    setPlanAnchor(anchor);
    setPlanOpen(true);
  };
  /** The thread being renamed from its « … » menu, and the name typed so far. */
  /** The conversation being renamed; `loose` for one outside any project (« Discussions »). */
  const [renaming, setRenaming] = useState<{ id: string; title: string; loose: boolean } | null>(
    null,
  );
  // Escape closes the menu open above the page, as a click beside it does.
  useEffect(() => {
    if (!threadMenu && !tabPop) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setThreadMenu(false);
      setTabPop(null);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [threadMenu, tabPop]);
  // The layout follows the window's width: phone, iPad, computer.
  const screen = useScreen();
  const flags = useScrFlags();
  const [creatingProject, setCreatingProject] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [pickedProjectId, setPickedProjectId] = useState(() => readPref("project"));
  /** « Nouvelle discussion » outside any project: a question or a search, in « Discussions ». */
  const [loose, setLoose] = useState(false);
  /** The search, in place of the menu. */
  const [searching, setSearching] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [teamTask, setTeamTask] = useState<string | null>(null);
  // « /revue » : the pull request typed after it, while its dialog is open.
  const [reviewPr, setReviewPr] = useState<string | null>(null);
  /** « /log » shown above a conversation's composer: which one, when, and under which locks. */
  const [logAsked, setLogAsked] = useState<{ key: string; at: number; locked: string } | null>(
    null,
  );
  // The planning of a task for later: a new one with its text, or one being changed.
  const [scheduling, setScheduling] = useState<{ text: string; schedule?: Schedule } | null>(null);
  // Loaded the first time they open, then left in place, so they can slide away when closed.
  const teamOnce = useRef(false);
  if (teamTask !== null) teamOnce.current = true;
  const scheduleOnce = useRef(false);
  if (scheduling !== null) scheduleOnce.current = true;
  /** « Lancer la revue » is loaded the first time it is asked for, then kept for its closing. */
  const reviewOnce = useRef(false);
  if (reviewPr !== null) reviewOnce.current = true;

  // Ctrl K (⌘ K on a Mac) opens the quick search from anywhere, even while typing.
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearching((o) => !o);
      }
    };
    document.addEventListener("keydown", open);
    return () => document.removeEventListener("keydown", open);
  }, []);
  // Ctrl Maj L (⌘ ⇧ L) locks the whole app on this device, until the code is typed.
  const lockShortcut = useRef<() => void>(() => undefined);
  useEffect(() => {
    const lock = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "l"
      ) {
        event.preventDefault();
        lockShortcut.current();
      }
    };
    document.addEventListener("keydown", lock);
    return () => document.removeEventListener("keydown", lock);
  }, []);

  /** On a narrow screen, what the project's page shows: the coordinator or the threads. */
  const [projectTab, setProjectTab] = useState<"chat" | "overview">("chat");
  /**
   * On a computer's wide screen the project's page is split: the coordinator on the left,
   * the « Vue d'ensemble » on the right, where a thread opens too.
   */
  const [pane, setPane] = useState<{ open: boolean; threadId?: string }>({ open: true });
  const [projectSetup, setProjectSetupNow] = useState(false);
  /** The section the project's settings open on. */
  const [projectSection, setProjectSection] = useState<ProjectSection>("general");
  const setProjectSetup = (on: boolean, section: ProjectSection = "general") => {
    if (on) setProjectSection(section);
    setProjectSetupNow(on);
  };
  // Loaded the first time it is opened, then kept: it slides away when closed.
  const [projectSetupSeen, setProjectSetupSeen] = useState(false);
  if (projectSetup && !projectSetupSeen) setProjectSetupSeen(true);
  /** The project's menu, dropped from its name in the header. */
  const [projectMenu, setProjectMenu] = useState(false);
  const [projectMenuSeen, setProjectMenuSeen] = useState(false);
  if (projectMenu && !projectMenuSeen) setProjectMenuSeen(true);
  const projectName = useRef<HTMLButtonElement>(null);
  /** The project's name, become a field in the header. */
  const [renamingProject, setRenamingProject] = useState(false);
  /** The open conversation's settings: a window, or on a phone a menu from its button. */
  const [threadSetup, setThreadSetup] = useState(false);
  const [threadSetupSeen, setThreadSetupSeen] = useState(false);
  if (threadSetup && !threadSetupSeen) setThreadSetupSeen(true);
  const threadGear = useRef<HTMLButtonElement>(null);
  /** On an iPad or a computer, the thread's menu drops from its title, at its left. */
  const threadTitle = useRef<HTMLButtonElement>(null);
  const [threadMenuLeft, setThreadMenuLeft] = useState<number>();
  // Lists show every thread but the coordinators.
  const listedThreadsNow = useMemo(() => listedThreads(state.threads), [state.threads]);
  const listed = useMemo(
    () => ({ ...state, threads: listedThreadsNow }),
    [state, listedThreadsNow],
  );
  // A locked project is never the one new conversations start in; an archived one is not offered
  // for new work. Memoized so `steady(PlainComposer)` keeps the same `projects` reference while
  // an agent streams.
  const openProjects = useMemo(() => state.projects.filter((p) => !p.locked), [state.projects]);
  const codeProjects = useMemo(
    () => openProjects.filter((p) => !isDiscussionsProject(p) && !p.archived),
    [openProjects],
  );
  // The side bar shows no reviews: review refreshes do not change what it is given.
  const { reviews: _reviews, ...lists } = state;
  const sideState = useSame({ ...lists, threads: listedThreadsNow });
  // A coordinator lives on its project's page: its own address, reached from a notification
  // or an old link, leads there, and « back » does not come here again.
  const strayProjectId =
    route.name === "thread"
      ? state.threads.find((t) => t.id === route.threadId && t.kind === "coordinator")?.projectId
      : undefined;
  useEffect(() => {
    if (!strayProjectId) return;
    setProjectTab("chat");
    navigate({ name: "project", projectId: strayProjectId }, { replace: true });
  }, [strayProjectId]);
  // Another project's page starts on its coordinator, not on the tab left open before.
  const pageProjectId = route.name === "project" ? route.projectId : undefined;
  // Coming back to the same project from one of its threads keeps the tab.
  const lastPage = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!pageProjectId) return;
    if (lastPage.current && lastPage.current !== pageProjectId) {
      setProjectTab("chat");
      setPane((was) => ({ open: was.open }));
    }
    lastPage.current = pageProjectId;
  }, [pageProjectId]);

  /** On a phone, the settings show their list rather than a section. */
  const [settingsList, setSettingsList] = useState(false);

  // A coordinator's link to a thread opens it as its line would, when the app knows it.
  const openThreadRef = useRef<(id: string) => void>(() => undefined);
  useEffect(
    () =>
      onThreadLink((id) => {
        if (connection.getState().threads.some((t) => t.id === id)) openThreadRef.current(id);
      }),
    [],
  );
  // Locking a project masks the server log: close any open /log card immediately so it keeps
  // neither pre-lock lines on screen nor a stale card that would return after unlock.
  const lockedIds = useMemo(
    () =>
      state.projects
        .filter((p) => p.locked)
        .map((p) => p.id)
        .sort()
        .join(","),
    [state.projects],
  );
  useEffect(() => {
    if (lockedIds) setLogAsked(null);
  }, [lockedIds]);
  // Every hook is above: an early return before one of them breaks the page when the state changes.
  // Before any early return, as every hook. Leaving the thread drops a rename left open there, unsaved.
  const routeThreadId = route.name === "thread" ? route.threadId : undefined;
  useEffect(() => {
    setRenaming((was) => (was && was.id !== routeThreadId ? null : was));
    setPlanOpenNow(false);
  }, [routeThreadId, pane.threadId]);
  if (state.status === "unauthorized") return <PairGate />;

  const thread: Thread | undefined =
    route.name === "thread" ? state.threads.find((t) => t.id === route.threadId) : undefined;
  /** A chat outside any project (« Discussions »): no changes to look at, no « <> ». */
  const looseThread =
    !!thread && isDiscussionsProject(state.projects.find((p) => p.id === thread.projectId));
  /**
   * The open thread's plan, as its pill and panel show it: none until it has a step, nor for
   * a chat outside any project, whose name opens its menu.
   */
  const threadPlan = thread?.plan?.entries.length && !looseThread ? thread.plan.entries : undefined;
  // A project's page shows that project; elsewhere, the open thread's or the one last picked.
  const routeProject =
    route.name === "project" ? state.projects.find((p) => p.id === route.projectId) : undefined;
  /** The computer's split project page: coordinator, then the overview or a thread. */
  const split = !!routeProject && !routeProject.locked && screen.sp;
  const paneThread =
    split && pane.threadId
      ? state.threads.find((t) => t.id === pane.threadId && t.projectId === routeProject?.id)
      : undefined;
  /** The thread beside the coordinator, its plan in its own header. */
  const panePlan = paneThread?.plan?.entries.length ? paneThread.plan.entries : undefined;
  /** The thread whose plan hangs from its pill on the iPad and the computer, with its plan. */
  const wideThreadPlan = !screen.roomy
    ? undefined
    : thread && threadPlan && route.name === "thread"
      ? { thread, entries: threadPlan }
      : paneThread && panePlan
        ? { thread: paneThread, entries: panePlan }
        : undefined;
  const looseHome = loose && route.name === "home";
  const discussions = openProjects.find(isDiscussionsProject);
  // Outside a project, the conversation goes to « Discussions », made on the first message.
  const project =
    routeProject ??
    startProject({
      projects: state.projects,
      looseHome,
      threadProjectId: thread?.projectId,
      pickedProjectId,
    });
  // On the home screen, starting without a code project (or in « Discussions ») starts on Hydrogen.
  const looseConversation = isLooseHome({ routeName: route.name, loose, project });

  // On a project's page, the conversation is its coordinator's, once it has one.
  const coordinator = routeProject ? coordinatorOf(state.threads, routeProject.id) : undefined;
  /** The thread the composer writes to. */
  const spoken = thread ?? coordinator;
  /** Locks it; a thread of it open here goes, as nothing of it is shown any more. */
  const lockOne = (p: Project) =>
    lockProject(p, state.lockPin, () => {
      if (route.name === "thread" && thread?.projectId === p.id) go({ name: "home" });
    });
  lockShortcut.current = () => lockApp(state.lockPin);
  const pickProject = (id: string) => {
    setLoose(false);
    setPickedProjectId(id);
    writePref("project", id);
  };
  /** With no project yet, the home page's conversation goes to « Discussions ». */
  // A project known or added meanwhile (the dialog, another window) is the one used:
  // « Discussions » is neither made nor picked over it.
  const needDiscussions = async () => {
    const known = connection.getState();
    // Before the server has said which projects exist, none is assumed missing.
    if (!known.ready) throw new Error("MoonAgentic se connecte encore : réessaie dans un instant.");
    const already = known.projects[0]?.id;
    if (already) return already;
    const id = await connection.request({ type: "project.discussions", requestId: newId() });
    const now = connection.getState().projects;
    if (now.some((p) => p.id !== id)) return id;
    pickProject(id);
    return id;
  };
  /** « Discussions », made if need be, for a conversation started outside any project. */
  const needLoose = () => connection.request({ type: "project.discussions", requestId: newId() });
  /** « Nouvelle discussion » from the top: outside any project. */
  const newLoose = () => {
    go({ name: "home" });
    setLoose(true);
  };
  // Any other way home (back, a deleted thread…) is the usual home, in the project last picked.
  const go = (next: Parameters<typeof navigate>[0]) => {
    setDrawer(false);
    setSearching(false);
    setTabPop(null);
    setThreadMenu(false);
    setProjectMenu(false);
    setRenamingProject(false);
    setThreadSetup(false);
    setReviewOpen(false);
    setLoose(false);
    setSettingsList(false);
    navigate(next);
  };
  /** Opens the settings: on a phone their list first, on a wider screen a section beside it. */
  const openSettings = () => {
    go({ name: "settings", section: "general" });
    setSettingsList(true);
  };
  /** Leaves the settings for where they were opened from. */
  const closeSettings = () => go({ name: "home" });
  const openAgents = () => go({ name: "settings", section: "agents" });
  const openMcp = () => go({ name: "settings", section: "mcp" });
  /** Opens the planner on its board or its timeline, the one last looked at on this device. */
  const openPlanner = () =>
    go(
      readPref("plannerView") === "timeline"
        ? { name: "planner", view: "timeline" }
        : { name: "planner" },
    );
  /** Opens a thread where it lives: a coordinator on its project's page. */
  const openThread = (id: string) => {
    const target = state.threads.find((t) => t.id === id);
    // Split page: a thread of this project opens beside its coordinator.
    if (split && target && target.kind !== "coordinator" && target.projectId === routeProject?.id) {
      setPane({ open: true, threadId: id });
      return;
    }
    if (target?.kind === "coordinator") {
      setProjectTab("chat");
      go({ name: "project", projectId: target.projectId });
    } else go({ name: "thread", threadId: id });
  };
  openThreadRef.current = openThread;
  const togglePin = (id: string, pinned: boolean) =>
    connection.send({ type: "thread.setPinned", threadId: id, pinned });
  const exportThread = (t: Thread | undefined = spoken) => {
    const liveState = connection.getState();
    const items = t && liveState.items[t.id];
    if (!t || !items) return;
    const save = (all: Item[]) =>
      downloadMarkdown(exportFileName(t.title), threadMarkdown(t, all, state.agents));
    const held = liveState.held[t.id];
    if (!held?.earlier) return save(items);
    // Only the end of a long thread is here: what is before it is asked for, a page at a time.
    wholeThread(
      (before) =>
        connection.ask({
          type: "thread.page",
          requestId: newId(),
          threadId: t.id,
          before,
          size: MAX_PAGE_ITEMS,
          apart: true,
        }),
      items,
      held.first,
      held.earlier,
    )
      .then(save)
      .catch((error: unknown) =>
        connection.notify(error instanceof Error ? error.message : String(error)),
      );
  };
  const setArchived = (id: string, archived: boolean) =>
    connection.send({ type: "thread.setArchived", threadId: id, archived });
  // The title in the thread's header becomes the field: from elsewhere, the thread opens first.
  const renameThread = (t: Thread) => {
    if (route.name !== "thread" || route.threadId !== t.id) go({ name: "thread", threadId: t.id });
    setRenaming({
      id: t.id,
      title: t.title,
      loose: isDiscussionsProject(state.projects.find((p) => p.id === t.projectId)),
    });
  };
  const finishRename = (save: boolean, title: string) => {
    const was = renaming;
    setRenaming(null);
    if (!was || !save) return;
    const clean = title.replace(/\s+/g, " ").trim();
    const current = state.threads.find((t) => t.id === was.id);
    if (!clean || !current || clean === current.title) return;
    sendRename(connection, was.id, clean, was.loose);
  };
  const askDeleteThread = (t: Thread) => {
    // A team goes whole: its lead's thread takes the members' with it.
    const members = state.threads.filter((m) => m.parentId === t.id).length;
    setConfirm({
      title: members ? "Supprimer cette équipe ?" : "Supprimer cette discussion ?",
      text: members
        ? `« ${t.title} » et les ${members} fils de son équipe seront supprimés, avec leurs copies de travail. Leurs branches restent dans le dépôt, avec leurs commits.`
        : t.workspace
          ? `« ${t.title} » et sa copie de travail seront supprimées. Sa branche ${t.workspace.branch} reste dans le dépôt, avec ses commits.`
          : `« ${t.title} » sera supprimée, avec tous ses messages.`,
      action: "Supprimer",
      // The box stays open, and says why, until the server has really deleted it.
      run: async () => {
        await connection.request({ type: "thread.delete", requestId: newId(), threadId: t.id });
        if (thread?.id === t.id || thread?.parentId === t.id) go({ name: "home" });
      },
    });
  };
  const askRemoveProject = (id: string) => {
    const p = state.projects.find((x) => x.id === id);
    if (!p) return;
    const count = state.threads.filter((t) => t.projectId === id).length;
    setConfirm({
      title: "Retirer ce projet ?",
      text: `« ${p.name} » quitte MoonAgentic${count ? `, avec ses ${count} discussion${count > 1 ? "s" : ""} et leurs copies de travail` : ""}. Le dossier ${p.path} et ses branches restent intacts.`,
      action: "Retirer",
      run: async () => {
        await connection.request({ type: "project.remove", requestId: newId(), projectId: id });
        if (thread?.projectId === id || routeProject?.id === id) go({ name: "home" });
      },
    });
  };
  const threadActions: {
    label: string;
    icon: IconName;
    run: () => void;
    danger?: boolean;
    /** A line above it: what follows ends or removes the thread. */
    sep?: boolean;
    /** Opens another page of the menu rather than closing it. */
    keep?: boolean;
  }[] = thread
    ? [
        {
          label: "Renommer",
          icon: "edit",
          run: () => renameThread(thread),
        },
        {
          label: thread.pinned ? "Désépingler" : "Épingler",
          icon: "star",
          run: () => togglePin(thread.id, !thread.pinned),
        },
        ...(thread.archived
          ? []
          : [
              {
                label: thread.unread ? "Marquer comme lu" : "Marquer comme non lu",
                icon: "dot" as const,
                run: () =>
                  connection.send({
                    type: "thread.setUnread",
                    threadId: thread.id,
                    unread: !thread.unread,
                  }),
              },
            ]),
        { label: "Exporter en Markdown", icon: "file", run: () => exportThread() },
        {
          label: looseThread ? "Paramètres de la discussion" : "Paramètres du fil",
          icon: "gear",
          run: () => setThreadSetup(true),
        },
        // A conversation outside any project can go into one, to go on there.
        ...(looseThread && !thread.archived && codeProjects.some((p) => !p.locked)
          ? [
              {
                label: "Déplacer vers un projet",
                icon: "folder" as const,
                keep: true,
                run: () => turnMenuPage("move"),
              },
            ]
          : []),
        // A team at work is stopped from here only, never by a button in its way.
        ...(thread.team && teamActive(thread.team)
          ? [
              {
                label: "Arrêter l'équipe",
                icon: "stop" as const,
                danger: true,
                sep: true,
                run: () => {
                  connection.send({ type: "team.stop", threadId: thread.id });
                },
              },
            ]
          : []),
        {
          label: thread.archived ? "Rouvrir" : "Marquer résolu",
          icon: "check",
          sep: true,
          run: () => setArchived(thread.id, !thread.archived),
        },
        { label: "Supprimer…", icon: "x", danger: true, run: () => askDeleteThread(thread) },
      ]
    : [];
  const quickActions: QuickAction[] = [
    {
      label: "Nouvelle discussion",
      icon: <I n="edit" s={17} />,
      run: newLoose,
    },
    {
      label: "Nouveau projet",
      icon: <I n="folder" s={17} />,
      run: () => setCreatingProject(true),
    },
    {
      label: `À traiter${state.requests.length ? ` (${state.requests.length})` : ""}`,
      icon: <I n="hand" s={17} />,
      run: () => go({ name: "inbox" }),
    },
    { label: "Planner", icon: <I n="grid" s={17} />, run: openPlanner },
    ...(project && !project.locked
      ? [
          {
            label: `Verrouiller le projet ${project.name}`,
            icon: <I n="lock" s={17} />,
            run: () => lockOne(project),
          },
        ]
      : []),
    {
      label: "Tâches planifiées",
      icon: <I n="clock" s={17} />,
      run: () => go({ name: "planner", view: "planifiees" }),
    },
    { label: "Connexions", icon: <I n="plug" s={17} />, run: openAgents },
    { label: "Serveurs MCP", icon: <I n="plug" s={17} />, run: openMcp },
    ...(thread
      ? [
          {
            label: thread.pinned ? "Désépingler cette discussion" : "Épingler cette discussion",
            icon: <I n="star" s={17} />,
            run: () => togglePin(thread.id, !thread.pinned),
          },
          {
            label: "Exporter cette discussion en Markdown",
            icon: <I n="file" s={17} />,
            run: () => exportThread(),
          },
          {
            label: thread.archived
              ? "Rouvrir cette discussion"
              : "Marquer cette discussion résolue",
            icon: <I n="check" s={17} />,
            run: () => setArchived(thread.id, !thread.archived),
          },
          {
            label: "Supprimer cette discussion",
            icon: <I n="x" s={17} />,
            run: () => askDeleteThread(thread),
          },
        ]
      : []),
  ];

  /** What a conversation is written from: its composer, or the way to reopen it once resolved. */
  const composerFor = (t: Thread | undefined, placeholder?: string, label?: string) => (
    <>
      {t?.archived && (
        <div className="res" role="status">
          <span className="ok">
            <I n="check" s={13} />
          </span>
          <span className="tx">
            <b>Ce fil est résolu</b>
            <small>Envoie un message pour le rouvrir.</small>
          </span>
          <button className="reopen press" onClick={() => setArchived(t.id, false)}>
            Rouvrir
          </button>
        </div>
      )}
      {logAsked &&
        logAsked.key === (t?.id ?? "") &&
        (!lockedIds || logAsked.locked === lockedIds) && (
          <LogCard
            thread={t}
            threads={state.threads}
            agents={state.agents}
            asked={logAsked.at}
            onClose={() => setLogAsked(null)}
          />
        )}
      {t && !t.archived && (
        <ThreadDecisionCard
          thread={t}
          requests={state.requests}
          questions={state.questions}
          threads={state.threads}
          agents={state.agents}
          // A coordinator's page already lists what its project's threads wait for.
          own={t.kind === "coordinator"}
          onOpenThread={(id, itemId) => {
            focusItem(id, itemId);
            openThread(id);
          }}
        />
      )}
      <Composer
        key={t?.id ?? "new"}
        agents={state.agents}
        favorites={state.favorites}
        thread={t}
        project={project}
        {...(placeholder ? { placeholder } : {})}
        {...(label ? { label } : {})}
        onNewProject={() => setCreatingProject(true)}
        {...(state.ready && !t && looseHome && !discussions
          ? { onNeedProject: needLoose }
          : state.ready && !state.projects.length
            ? { onNeedProject: needDiscussions }
            : {})}
        loose={!t && looseConversation}
        projects={codeProjects}
        onPickProject={pickProject}
        onPickLoose={newLoose}
        mcpServers={state.mcpServers}
        onMcp={openMcp}
        onCreated={(id) => navigate({ name: "thread", threadId: id })}
        onExport={() => exportThread(t)}
        onSearch={() => setSearching(true)}
        onRequests={() => go({ name: "inbox" })}
        onConnections={openAgents}
        onLog={() => setLogAsked({ key: t?.id ?? "", at: Date.now(), locked: lockedIds })}
        onArchive={() => t && setArchived(t.id, true)}
        onDelete={() => t && askDeleteThread(t)}
        onTeam={(task) => setTeamTask(task)}
        onReview={(pr) => setReviewPr(pr)}
        onLock={lockOne}
        onSchedule={(text) => setScheduling({ text })}
        onSettings={() => go({ name: "settings", section: "general" })}
        onSubscriptions={() => go({ name: "settings", section: "subscriptions" })}
      />
    </>
  );

  /** What a project's lists of conversations can do with one. Its threads are opened by the
   * coordinator, never by hand: there is no « Nouveau fil » here. */
  const projectThreadActions = {
    onOpenThread: openThread,
    onTogglePin: togglePin,
    onSetArchived: setArchived,
    onDeleteThread: askDeleteThread,
    onRenameThread: renameThread,
  };

  /** Under the coordinator's conversation: what its project's threads wait for, then its composer. */
  const coordinatorDock = coordinator && routeProject && (
    <>
      {!coordinator.archived && (
        <ProjectRequests
          requests={projectRequests(state.requests, state.threads, routeProject.id)}
          threads={state.threads}
          onOpenThread={(id, itemId) => {
            focusItem(id, itemId);
            openThread(id);
          }}
        />
      )}
      {composerFor(coordinator, "Écrire au coordinateur")}
    </>
  );

  // On a phone the search takes the menu's place: the menu opens with it.
  const drawerOpen = drawer || searching;
  /** The agent the home page's composer starts on, whose subscription the ring shows. */
  const homeAgentId = looseConversation
    ? (state.coordinator.loose ?? looseDefault(state.agents))?.agentId
    : (
        state.agents.find((a) => a.id === readPref("agent") && a.available) ??
        state.agents.find((a) => a.available)
      )?.id;
  const reviewing = reviewOpen && !!thread?.workspace && !thread.archived;
  const reviewCount = thread ? state.reviews[thread.id]?.files?.length : undefined;

  /** The name the page goes by in the mockup's layout rules. */
  const screenName =
    route.name === "home"
      ? "home"
      : route.name === "project"
        ? projectTab === "overview" && routeProject && !routeProject.locked && !split
          ? "overview"
          : "project"
        : route.name === "planner"
          ? route.view === "planifiees"
            ? "sched"
            : "planner"
          : route.name === "artifacts"
            ? "arts"
            : route.name;
  const menuPage =
    route.name === "inbox"
      ? "inbox"
      : route.name === "planner"
        ? route.view === "planifiees"
          ? "schedules"
          : "planner"
        : route.name === "artifacts"
          ? "artifacts"
          : route.name === "prs"
            ? "prs"
            : undefined;
  const pageTitle =
    route.name === "inbox"
      ? "À traiter"
      : route.name === "planner"
        ? route.view === "planifiees"
          ? "Tâches planifiées"
          : "Planner"
        : route.name === "artifacts"
          ? "Artefacts"
          : route.name === "prs"
            ? "Pull requests"
            : route.name === "settings"
              ? "Réglages"
              : undefined;
  const menuButton = (dot = false) => (
    <button
      className="gb glass press"
      data-a="drawer"
      aria-label="Menu"
      onClick={() => setDrawer(true)}
    >
      <I n="menu2" />
      {dot && <span className="dot" />}
    </button>
  );
  const threadAgent = thread && state.agents.find((a) => a.id === thread.agentId);
  /** On an iPad or a computer the thread's menu drops from its title, under it. */
  const openThreadMenuWide = () => {
    const title = threadTitle.current;
    const host = title?.closest(".main")?.getBoundingClientRect();
    if (title) setThreadMenuLeft(title.getBoundingClientRect().left - (host?.left ?? 0));
    setThreadMenu(!threadMenu);
  };
  const threadBack = () =>
    thread && openProjects.some((p) => p.id === thread.projectId && !isDiscussionsProject(p))
      ? go({ name: "project", projectId: thread.projectId })
      : go({ name: "home" });
  /** iPad and computer: the title on the left with its menu, the changes and settings on the right. */
  const threadHeaderWide = thread ? (
    <>
      <div className="phl">
        {looseThread ? (
          menuButton()
        ) : (
          <button className="gb press" aria-label="Retour" onClick={threadBack}>
            <I n="back" s={20} />
          </button>
        )}
        {renaming?.id === thread.id ? (
          <>
            <HeaderRename
              key={thread.id}
              initial={renaming.title}
              label={renaming.loose ? "Nom de la discussion" : "Nom du fil"}
              sub={thread.team ? "Équipe" : (threadAgent?.name ?? "Agent retiré")}
              onDone={finishRename}
            />
            <button
              className="gb press tok"
              aria-label="Valider le nom"
              // The field keeps its focus: its own blur would save it a second time.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                const field = document.getElementById("tren") as HTMLInputElement | null;
                finishRename(true, field?.value ?? renaming.title);
              }}
            >
              <I n="check" s={18} />
            </button>
          </>
        ) : (
          <button
            ref={threadTitle}
            className="phb"
            aria-label={`${thread.title}, actions du fil`}
            aria-haspopup="menu"
            aria-expanded={threadMenu}
            onClick={openThreadMenuWide}
          >
            <span className="phi">
              <I n={looseThread ? "bubble" : thread.team ? "users" : "branch"} s={16} />
            </span>
            <span className="pht">{thread.title}</span>
            {thread.pinned && (
              <i className="tpn" role="img" aria-label="Épinglé">
                <I n="star" s={12} />
              </i>
            )}
            {!looseThread && (
              <span className="phs">
                {thread.team ? "Équipe" : (threadAgent?.name ?? "Agent retiré")}
              </span>
            )}
            <span className="phc">
              <I n="down" s={13} />
            </span>
          </button>
        )}
        {threadPlan && renaming?.id !== thread.id && (
          <PlanChip thread={thread} entries={threadPlan} open={planOpen} onOpen={openPlanFrom} />
        )}
      </div>
      <span />
      <TopRight>
        <div className="phr">
          {thread.workspace && !thread.archived && !looseThread && (
            <button
              className="gb press"
              aria-label={reviewCount ? `Modifications : ${reviewCount} à revoir` : "Modifications"}
              aria-pressed={reviewing}
              onClick={() => setReviewOpen(!reviewing)}
            >
              <I n="code" s={19} />
            </button>
          )}
          <button
            ref={threadGear}
            className="gb press"
            aria-label={looseThread ? "Paramètres de la discussion" : "Paramètres du fil"}
            aria-expanded={threadSetup}
            onClick={() => setThreadSetup(true)}
          >
            <I n="gear" s={19} />
          </button>
        </div>
      </TopRight>
    </>
  ) : (
    <span />
  );
  const topBar =
    route.name === "home" ? (
      <>
        {menuButton(state.requests.length > 0)}
        <span />
        <HomeCapsule
          agents={state.agents}
          agentId={homeAgentId}
          onUsage={() => setUsageOpen(true)}
          onLock={() => lockApp(state.lockPin)}
        />
      </>
    ) : route.name === "project" && projectTab === "overview" && routeProject && !split ? (
      <>
        <button
          className="gb glass press"
          aria-label="Retour"
          onClick={() => setProjectTab("chat")}
        >
          <I n="back" />
        </button>
        <div className="ctr">
          <div className="ttl glass">
            <b>Vue d'ensemble</b>
            <span>{routeProject.name}</span>
          </div>
        </div>
        <TopRight />
      </>
    ) : route.name === "project" ? (
      screen.roomy ? (
        <>
          <div className="phl">
            {menuButton()}
            {routeProject &&
              !routeProject.locked &&
              (renamingProject ? (
                <ProjectRename project={routeProject} onDone={() => setRenamingProject(false)} />
              ) : (
                <button
                  ref={projectName}
                  className={`phb${routeProject.color ? ` pc-${routeProject.color}` : ""}`}
                  aria-label={`Projet ${routeProject.name}${routeProject.paused ? ", en pause" : ""}`}
                  aria-haspopup="menu"
                  aria-expanded={projectMenu}
                  onClick={() => setProjectMenu(!projectMenu)}
                >
                  <span className="phi">
                    <ProjectIcon project={routeProject} size={18} />
                  </span>
                  <span className="pht">{routeProject.name}</span>
                  {routeProject.paused && <span className="phs">En pause</span>}
                  <span className="phc">
                    <I n="down" s={13} />
                  </span>
                </button>
              ))}
          </div>
          <span />
          <TopRight>
            {routeProject && !routeProject.locked && (
              <div className="phr">
                <button
                  className="gb press"
                  aria-label="Paramètres du projet"
                  aria-expanded={projectSetup}
                  onClick={() => setProjectSetup(true)}
                >
                  <I n="gear" s={19} />
                </button>
                <button
                  className={`gb press${split ? " pside" : ""}`}
                  aria-label="Fils du projet"
                  aria-expanded={split ? pane.open : undefined}
                  onClick={() =>
                    split ? setPane((was) => ({ open: !was.open })) : setProjectTab("overview")
                  }
                >
                  <I n={split ? "side" : "list"} s={20} />
                  {waitingCount(state.threads, routeProject.id) > 0 && <span className="dot" />}
                </button>
              </div>
            )}
          </TopRight>
        </>
      ) : (
        <>
          {menuButton()}
          <div className="ctr">
            {routeProject &&
              !routeProject.locked &&
              (renamingProject ? (
                <ProjectRename project={routeProject} onDone={() => setRenamingProject(false)} />
              ) : (
                <>
                  <button
                    className={`pava glass press${routeProject.color ? ` pc-${routeProject.color}` : ""}`}
                    aria-label={`Projet ${routeProject.name}`}
                    aria-haspopup="menu"
                    onClick={() => setProjectMenu(!projectMenu)}
                  >
                    <ProjectIcon project={routeProject} size={22} />
                  </button>
                  <button
                    ref={projectName}
                    className="plabel glass"
                    aria-haspopup="menu"
                    aria-expanded={projectMenu}
                    onClick={() => setProjectMenu(!projectMenu)}
                  >
                    {routeProject.name}
                    <span className={`phc${projectMenu ? " on" : ""}`}>
                      <I n="down" s={12} />
                    </span>
                  </button>
                </>
              ))}
          </div>
          <TopRight>
            {routeProject && !routeProject.locked && (
              <button
                className="gb glass press"
                aria-label="Vue d'ensemble"
                onClick={() => setProjectTab("overview")}
              >
                <I n="list" s={21} />
                {waitingCount(state.threads, routeProject.id) > 0 && <span className="dot" />}
              </button>
            )}
          </TopRight>
        </>
      )
    ) : route.name === "thread" ? (
      screen.roomy ? (
        threadHeaderWide
      ) : (
        <>
          <button
            className="gb glass press"
            aria-label="Retour"
            onClick={() =>
              thread &&
              openProjects.some((p) => p.id === thread.projectId && !isDiscussionsProject(p))
                ? go({ name: "project", projectId: thread.projectId })
                : go({ name: "home" })
            }
          >
            <I n="back" />
          </button>
          <div className="ctr">
            {thread && renaming?.id === thread.id ? (
              <HeaderRename
                key={thread.id}
                initial={renaming.title}
                label={renaming.loose ? "Nom de la discussion" : "Nom du fil"}
                sub={thread.team ? "Équipe" : (threadAgent?.name ?? "Agent retiré")}
                onDone={finishRename}
              />
            ) : thread && threadPlan ? (
              <PlanPill
                thread={thread}
                entries={threadPlan}
                open={planOpen}
                onOpen={() => setPlanOpen(true)}
              />
            ) : (
              thread && (
                <div
                  className={`ttl glass${looseThread ? " tap" : ""}`}
                  {...(looseThread
                    ? {
                        role: "button",
                        tabIndex: 0,
                        "aria-label": `${thread.title}, actions du fil`,
                        "aria-haspopup": "menu" as const,
                        "aria-expanded": threadMenu,
                        onClick: () => setThreadMenu(!threadMenu),
                        onKeyDown: (e: React.KeyboardEvent) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setThreadMenu(!threadMenu);
                          }
                        },
                      }
                    : {})}
                >
                  <b>
                    {thread.pinned && (
                      <i className="tpn" role="img" aria-label="Épinglé">
                        <I n="star" s={12} />
                      </i>
                    )}
                    {thread.title}
                  </b>
                  <span>{thread.team ? "Équipe" : (threadAgent?.name ?? "Agent retiré")}</span>
                </div>
              )
            )}
          </div>
          {thread && renaming?.id === thread.id ? (
            <button
              className="gb glass press tok"
              aria-label="Valider le nom"
              // The field keeps its focus: its own blur would save it a second time.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                const field = document.getElementById("tren") as HTMLInputElement | null;
                finishRename(true, field?.value ?? renaming.title);
              }}
            >
              <I n="check" s={20} />
            </button>
          ) : thread ? (
            <UpdCap>
              {thread.workspace && !thread.archived && !looseThread && (
                <button
                  aria-label={
                    reviewCount ? `Modifications : ${reviewCount} à revoir` : "Modifications"
                  }
                  aria-pressed={reviewing}
                  onClick={() => setReviewOpen(!reviewing)}
                >
                  <I n="code" s={20} />
                </button>
              )}
              {looseThread ? (
                <button
                  ref={threadGear}
                  className={threadSetup ? "act" : undefined}
                  aria-label="Paramètres de la discussion"
                  aria-haspopup="menu"
                  aria-expanded={threadSetup}
                  onClick={() => setThreadSetup(!threadSetup)}
                >
                  <I n="gear" s={20} />
                </button>
              ) : (
                <button
                  ref={threadGear}
                  className={threadMenu ? "act" : undefined}
                  aria-label="Actions du fil"
                  aria-haspopup="menu"
                  aria-expanded={threadMenu}
                  onClick={() => setThreadMenu(!threadMenu)}
                >
                  <I n="dots" s={20} />
                </button>
              )}
            </UpdCap>
          ) : (
            <TopRight />
          )}
        </>
      )
    ) : (
      <>
        {menuButton()}
        <div className="ctr">
          <div className="ttl glass">
            <b>{pageTitle}</b>
          </div>
        </div>
        <TopRight />
      </>
    );

  /** What is written from, floating at the bottom of the page: none where there is nothing to write to. */
  const bottom =
    route.name === "home"
      ? composerFor(undefined)
      : route.name === "thread"
        ? thread && composerFor(thread)
        : route.name === "project" &&
            // A locked project's page has nothing to write to until the code is given; under
            // « Fils » the coordinator's conversation is out of sight, and so is its composer.
            !routeProject?.locked &&
            (projectTab === "chat" || split)
          ? coordinatorDock
          : null;

  return (
    <div
      id="scr"
      className={`scr${screenClasses(screen)}${drawerOpen ? " open" : ""}${route.name === "home" ? " tabs" : ""}${tabPop && route.name === "home" ? " tp" : ""}${threadMenu ? " tm" : ""}${split && !pane.open ? " pclosed" : ""}${flags ? ` ${flags}` : ""}`}
      data-s={screenName}
    >
      <Sprite />
      <aside className="drawer" id="drawer" aria-label="Menu" inert={!screen.wide && !drawerOpen}>
        <Sidebar
          state={sideState}
          activeThreadId={thread?.id}
          activeProjectId={route.name === "project" ? route.projectId : undefined}
          page={menuPage}
          searching={searching}
          onSearching={setSearching}
          onListActions={() => quickActions}
          onOpenInbox={() => go({ name: "inbox" })}
          onOpenPlanner={openPlanner}
          onOpenSchedules={() => go({ name: "planner", view: "planifiees" })}
          onOpenArtifacts={() => go({ name: "artifacts" })}
          onOpenPrs={() => go({ name: "prs" })}
          onNewThread={newLoose}
          onNewProject={() => {
            setDrawer(false);
            setCreatingProject(true);
          }}
          onPickProject={(id) => {
            pickProject(id);
            go({ name: "project", projectId: id });
          }}
          onOpenThread={(id, itemId) => {
            if (itemId) focusItem(id, itemId);
            go({ name: "thread", threadId: id });
          }}
          onTogglePin={togglePin}
          onSetArchived={setArchived}
          onDeleteThread={(t) => {
            setDrawer(false);
            askDeleteThread(t);
          }}
          onRenameThread={(t) => {
            setDrawer(false);
            renameThread(t);
          }}
          onOpenSettings={openSettings}
        />
      </aside>
      <section className="main" id="main">
        {route.name === "home" || route.name === "settings" ? (
          <Home loading={!state.ready} />
        ) : route.name === "thread" ? (
          thread ? (
            <ThreadView
              thread={thread}
              agents={state.agents}
              threads={state.threads}
              onOpenThread={(id) => navigate({ name: "thread", threadId: id })}
            />
          ) : (
            <div className="view" id="view">
              <div className="empty">
                {state.ready && (
                  <>
                    <span className="ei">
                      <I n="bubble" s={24} />
                    </span>
                    <b>
                      {state.projects.some((p) => p.locked)
                        ? "Ce fil n'existe plus, ou son projet est verrouillé"
                        : "Ce fil n'existe plus"}
                    </b>
                  </>
                )}
              </div>
            </div>
          )
        ) : route.name === "project" ? (
          routeProject?.locked ? (
            <div className="view" id="view">
              <div className="empty">
                <span className="ei">
                  <I n="lock" s={24} />
                </span>
                <b>{routeProject.name} est verrouillé</b>
                <button className="newth press" onClick={() => askUnlock(routeProject)}>
                  Déverrouiller
                </button>
              </div>
            </div>
          ) : !routeProject ? (
            <div className="view" id="view">
              <div className="empty">
                {state.ready && (
                  <>
                    <span className="ei">
                      <I n="folder" s={24} />
                    </span>
                    <b>Ce projet n'existe plus</b>
                  </>
                )}
              </div>
            </div>
          ) : projectTab === "overview" && !split ? (
            <ProjectOverview
              key={routeProject.id}
              project={routeProject}
              threads={state.threads}
              agents={state.agents}
              schedules={state.schedules}
              coordinator={coordinator}
              online={state.status === "open"}
              settings={state.coordinator}
              onOpenSettings={() => go({ name: "settings", section: "coordinator" })}
              onOpenArtifacts={() => go({ name: "artifacts" })}
              onSchedule={(schedule) =>
                setScheduling(schedule ? { text: "", schedule } : { text: "" })
              }
              {...projectThreadActions}
            />
          ) : coordinator ? (
            <ThreadView
              intro={(() => {
                // The thread last at work in the project, to pick up where things were left.
                const recent = listed.threads
                  .filter((t) => t.projectId === routeProject.id && !t.archived && !t.parentId)
                  .sort((a, b) => b.updatedAt - a.updatedAt)[0];
                return (
                  <div className="chips wrap pstarts">
                    {recent && (
                      <button className="ppill" onClick={() => openThread(recent.id)}>
                        <I n="clock" s={14} />
                        Reprendre le travail récent
                      </button>
                    )}
                    <button
                      className="ppill"
                      onClick={() => {
                        pickProject(routeProject.id);
                        go({ name: "planner" });
                      }}
                    >
                      <I n="grid" s={14} />
                      Établir un plan
                    </button>
                    <button className="ppill" onClick={() => setScheduling({ text: "" })}>
                      <I n="clock" s={14} />
                      Planifier une tâche
                    </button>
                    <button className="ppill" onClick={openMcp}>
                      <I n="plug" s={14} />
                      Utiliser mes outils
                    </button>
                  </div>
                );
              })()}
              key={coordinator.id}
              thread={coordinator}
              agents={state.agents}
              threads={state.threads}
              onOpenThread={openThread}
            />
          ) : (
            <CoordinatorStart
              key={routeProject.id}
              project={routeProject}
              agents={state.agents}
              favorites={state.favorites}
              ready={state.ready}
              onOpenConnections={openAgents}
              onStart={async (pick) => {
                await connection.request({
                  type: "coordinator.open",
                  requestId: newId(),
                  projectId: routeProject.id,
                  agentId: pick.agentId,
                  ...(pick.model ? { model: pick.model } : {}),
                });
              }}
            />
          )
        ) : route.name === "artifacts" ? (
          <ErrorBoundary key="artifacts">
            <Suspense fallback={<div className="view" />}>
              <Artifacts
                threads={state.threads}
                projects={state.projects}
                online={state.status === "open"}
                onOpenThread={(id) => go({ name: "thread", threadId: id })}
              />
            </Suspense>
          </ErrorBoundary>
        ) : route.name === "planner" ? (
          <ErrorBoundary key={`planner:${project?.id ?? ""}`}>
            <Suspense fallback={<div className="view" />}>
              <Planner
                key={project?.id}
                project={project}
                view={route.view}
                onView={(view) => go(view ? { name: "planner", view } : { name: "planner" })}
                plan={state.plan}
                schedules={state.schedules}
                projects={openProjects}
                onSchedule={(schedule) =>
                  setScheduling(schedule ? { text: "", schedule } : { text: "" })
                }
                threads={state.threads}
                agents={state.agents}
                onOpenThread={(id) => go({ name: "thread", threadId: id })}
                onNewProject={() => setCreatingProject(true)}
              />
            </Suspense>
          </ErrorBoundary>
        ) : route.name === "inbox" ? (
          <RequestsDialog
            requests={state.requests}
            threads={state.threads}
            projects={state.projects}
            onOpenThread={(id, itemId) => {
              focusItem(id, itemId);
              openThread(id);
            }}
          />
        ) : (
          <PullRequests threads={state.threads} onOpenThread={openThread} />
        )}
        <div className="tfade" />
        {bottom && <div className="bfade" />}
        <div className="mtop" id="top">
          {topBar}
        </div>
        {bottom && <Bottom>{bottom}</Bottom>}
        <div
          className="tpscrim"
          onClick={() => {
            setTabPop(null);
            setThreadMenu(false);
          }}
        />
        {route.name === "home" && tabPop && !screen.wide && (
          <TabPopover
            state={listed}
            pop={tabPop}
            onPickProject={(id) => {
              pickProject(id);
              go({ name: "project", projectId: id });
            }}
            onNewProject={() => {
              setTabPop(null);
              setCreatingProject(true);
            }}
            onOpenThread={(id) => go({ name: "thread", threadId: id })}
            onNewThread={() => {
              setTabPop(null);
              const first = codeProjects[0];
              if (first) pickProject(first.id);
              else setCreatingProject(true);
            }}
            onOpenArtifacts={() => go({ name: "artifacts" })}
          />
        )}
        {thread && threadPlan && planLoaded && !screen.roomy && route.name === "thread" && (
          <Suspense fallback={null}>
            <PlanPanel
              key={thread.id}
              thread={thread}
              entries={threadPlan}
              open={planOpen}
              onClose={() => setPlanOpen(false)}
            />
          </Suspense>
        )}
        {wideThreadPlan && planLoaded && (
          <Suspense fallback={null}>
            <PlanPop
              key={wideThreadPlan.thread.id}
              thread={wideThreadPlan.thread}
              entries={wideThreadPlan.entries}
              open={planOpen}
              anchor={planAnchor}
              onClose={() => setPlanOpen(false)}
            />
          </Suspense>
        )}
        {(threadMenu || threadMenuOut) && thread && (
          <div
            ref={threadMenuRef}
            style={
              screen.roomy && threadMenuLeft !== undefined ? { left: threadMenuLeft } : undefined
            }
            className={`pmenu tmn${screen.roomy ? " tml" : ""}${threadMenu ? "" : " out"}${threadPage.from === undefined ? "" : ` still tsw ${threadPage.page === "move" ? "fw" : "bk"}`}`}
            role="menu"
            aria-label={threadPage.page === "move" ? "Déplacer vers un projet" : "Actions du fil"}
            aria-hidden={!threadMenu}
            key={threadPage.page}
          >
            {threadPage.page === "move" ? (
              <>
                <button
                  className="pi2"
                  role="menuitem"
                  style={{ "--i": 0 } as React.CSSProperties}
                  onClick={() => turnMenuPage("main")}
                >
                  <I n="back" s={20} />
                  <span className="nm">Déplacer vers</span>
                </button>
                <div className="psep" style={{ "--i": 1 } as React.CSSProperties} />
                {codeProjects
                  .filter((p) => !p.locked)
                  .map((p, i) => (
                    <button
                      key={p.id}
                      className="pi2"
                      role="menuitem"
                      style={{ "--i": i + 2 } as React.CSSProperties}
                      onClick={() => {
                        setThreadMenu(false);
                        connection.send({
                          type: "thread.move",
                          threadId: thread.id,
                          projectId: p.id,
                        });
                      }}
                    >
                      <ProjectIcon project={p} size={20} />
                      <span className="nm">{p.name}</span>
                    </button>
                  ))}
              </>
            ) : (
              threadActions.map((a, i) => (
                <Fragment key={a.label}>
                  {a.sep && <div className="psep" style={{ "--i": i } as React.CSSProperties} />}
                  <button
                    className={`pi2${a.danger ? " dng" : ""}`}
                    role="menuitem"
                    style={{ "--i": i } as React.CSSProperties}
                    onClick={() => {
                      if (!a.keep) setThreadMenu(false);
                      a.run();
                    }}
                  >
                    <I n={a.icon} s={20} />
                    <span className="nm">{a.label}</span>
                  </button>
                </Fragment>
              ))
            )}
          </div>
        )}
        {route.name === "project" && routeProject && !routeProject.locked && projectMenuSeen && (
          <Suspense fallback={null}>
            <ProjectMenu
              // Not the page's own key: both are children of the same section.
              key={`menu:${routeProject.id}`}
              project={routeProject}
              open={projectMenu}
              anchor={projectName}
              unread={state.threads.some((t) => t.projectId === routeProject.id && t.unread)}
              onClose={() => setProjectMenu(false)}
              onRename={() => setRenamingProject(true)}
              onSettings={() => setProjectSetup(true)}
              onLock={() => lockOne(routeProject)}
              onRemove={() => askRemoveProject(routeProject.id)}
            />
          </Suspense>
        )}
        {route.name === "home" && !screen.wide && (
          <TabBar state={listed} pop={tabPop} onPop={setTabPop} />
        )}
        {split && routeProject && (
          <aside
            className="rpan"
            id="rpan"
            aria-label="Fils du projet"
            aria-hidden={!pane.open}
            inert={!pane.open}
          >
            {paneThread ? (
              <div className="pin" key={paneThread.id}>
                <div className="phd crumb">
                  <button className="cr press" onClick={() => setPane({ open: true })}>
                    Fils de discussion
                  </button>
                  <span className="csep" aria-hidden>
                    ›
                  </span>
                  <span className="cur">{paneThread.title}</span>
                  {panePlan && (
                    <PlanChip
                      thread={paneThread}
                      entries={panePlan}
                      open={planOpen}
                      onOpen={openPlanFrom}
                    />
                  )}
                  <span className="sp" />
                  <button
                    className="ib press"
                    aria-label="Ouvrir le fil en pleine page"
                    onClick={() => go({ name: "thread", threadId: paneThread.id })}
                  >
                    <I n="ext" s={17} />
                  </button>
                  <button
                    className="ib press"
                    aria-label="Fermer le panneau"
                    onClick={() => setPane({ open: false })}
                  >
                    <I n="x" s={18} />
                  </button>
                </div>
                <ThreadView
                  thread={paneThread}
                  agents={state.agents}
                  threads={state.threads}
                  onOpenThread={openThread}
                />
                <div className="pbt">
                  {composerFor(paneThread, "Orienter ce fil", "Orienter ce fil")}
                </div>
              </div>
            ) : (
              <ProjectOverview
                key={routeProject.id}
                pane={{ onClose: () => setPane({ open: false }) }}
                project={routeProject}
                threads={state.threads}
                agents={state.agents}
                schedules={state.schedules}
                coordinator={coordinator}
                online={state.status === "open"}
                settings={state.coordinator}
                onOpenSettings={() => go({ name: "settings", section: "coordinator" })}
                onOpenArtifacts={() => go({ name: "artifacts" })}
                onSchedule={(schedule) =>
                  setScheduling(schedule ? { text: "", schedule } : { text: "" })
                }
                {...projectThreadActions}
              />
            )}
          </aside>
        )}
        <div className="veil" id="veil" onClick={() => setDrawer(false)} />
      </section>
      {thread?.workspace && !thread.archived && (
        <LazyOverlay
          open={reviewing}
          retry={ReviewPanel.retry}
          resetKey={`review:${thread.id}:${reviewing ? 1 : 0}`}
          onClose={() => setReviewOpen(false)}
        >
          <ReviewPanel
            key={thread.id}
            open={reviewing}
            thread={thread}
            review={state.reviews[thread.id]}
            onClose={() => setReviewOpen(false)}
          />
        </LazyOverlay>
      )}
      {route.name === "project" && routeProject && !routeProject.locked && projectSetupSeen && (
        <LazyOverlay
          open={projectSetup}
          retry={ProjectSettings.retry}
          resetKey={`proj:${routeProject.id}:${projectSetup ? 1 : 0}`}
          onClose={() => setProjectSetup(false)}
        >
          <ProjectSettings
            key={routeProject.id}
            project={routeProject}
            open={projectSetup}
            section={projectSection}
            coordinator={coordinator}
            threads={listedThreadsNow.filter((t) => t.projectId === routeProject.id)}
            agents={state.agents}
            favorites={state.favorites}
            settings={state.coordinator}
            mcpServers={state.mcpServers}
            projects={state.projects}
            onClose={() => setProjectSetup(false)}
            onLock={() => {
              setProjectSetup(false);
              lockOne(routeProject);
            }}
            onRemove={() => askRemoveProject(routeProject.id)}
            onOpenThread={(id) => {
              setProjectSetup(false);
              openThread(id);
            }}
            onOpenMcp={openMcp}
          />
        </LazyOverlay>
      )}
      {thread && threadSetupSeen && (
        <LazyOverlay
          open={threadSetup}
          retry={DiscussionSettings.retry}
          resetKey={`setup:${thread.id}:${threadSetup ? 1 : 0}`}
          onClose={() => setThreadSetup(false)}
        >
          <DiscussionSettings
            key={`setup:${thread.id}`}
            thread={thread}
            loose={looseThread}
            open={threadSetup}
            anchor={threadGear}
            agents={state.agents}
            favorites={state.favorites}
            settings={state.coordinator}
            projects={codeProjects.filter((p) => !p.locked)}
            onClose={() => setThreadSetup(false)}
            onDelete={() => askDeleteThread(thread)}
          />
        </LazyOverlay>
      )}
      {route.name === "settings" && (
        <ErrorBoundary key="settings" resetKey={route.section}>
          <Suspense fallback={null}>
            <SettingsLayer
              section={route.section}
              list={settingsList}
              wide={screen.wide}
              onPick={(section) => {
                setSettingsList(false);
                navigate({ name: "settings", section }, { replace: true });
              }}
              onList={() => setSettingsList(true)}
              onClose={closeSettings}
              agents={state.agents}
              favorites={state.favorites}
              coordinator={state.coordinator}
              projects={state.projects}
              lockPin={state.lockPin}
              projectId={project?.id}
              mcpServers={state.mcpServers}
              mcpSecretsError={state.mcpSecretsError}
              hermes={state.hermes}
              onPickProject={pickProject}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      {teamOnce.current && (
        <LazyOverlay
          open={teamTask !== null && !!project}
          retry={TeamDialog.retry}
          resetKey={`team:${teamTask !== null ? 1 : 0}`}
          onClose={() => setTeamTask(null)}
        >
          <TeamDialog
            open={teamTask !== null && !!project}
            project={project}
            agents={state.agents}
            favorites={state.favorites}
            task={teamTask ?? ""}
            onClose={() => setTeamTask(null)}
            onStarted={(id) => {
              setTeamTask(null);
              navigate({ name: "thread", threadId: id });
            }}
          />
        </LazyOverlay>
      )}
      {reviewOnce.current && (
        <LazyOverlay
          open={reviewPr !== null && !!project}
          retry={ReviewDialog.retry}
          resetKey={`review-pr:${reviewPr !== null ? 1 : 0}`}
          onClose={() => setReviewPr(null)}
        >
          <ReviewDialog
            open={reviewPr !== null && !!project}
            project={project}
            agents={state.agents}
            favorites={state.favorites}
            threads={state.threads}
            saved={state.coordinator.review}
            savedJudge={state.coordinator.reviewJudge}
            pr={reviewPr ?? ""}
            onClose={() => setReviewPr(null)}
            onStarted={(id) => {
              setReviewPr(null);
              navigate({ name: "thread", threadId: id });
            }}
          />
        </LazyOverlay>
      )}
      {scheduleOnce.current && (
        <LazyOverlay
          open={scheduling !== null}
          retry={ScheduleDialog.retry}
          resetKey={`schedule:${scheduling !== null ? 1 : 0}`}
          onClose={() => setScheduling(null)}
        >
          <ScheduleDialog
            open={scheduling !== null}
            projects={openProjects.filter((p) => !p.archived)}
            projectId={project?.id}
            agents={state.agents}
            favorites={state.favorites}
            text={scheduling?.text ?? ""}
            schedule={scheduling?.schedule}
            onClose={() => setScheduling(null)}
            onSaved={() => {
              setScheduling(null);
              // The planned tasks are listed at their own address.
              go({ name: "planner", view: "planifiees" });
            }}
          />
        </LazyOverlay>
      )}
      <LazyOverlay
        open={creatingProject}
        retry={NewProjectDialog.retry}
        resetKey={`new-project:${creatingProject ? 1 : 0}`}
        onClose={() => setCreatingProject(false)}
      >
        <NewProjectDialog
          open={creatingProject}
          onClose={() => setCreatingProject(false)}
          onCreated={(id) => {
            setCreatingProject(false);
            pickProject(id);
            go({ name: "project", projectId: id });
          }}
        />
      </LazyOverlay>
      <LockSheet />
      <AppUpdateHostOnDemand />
      <Presence show={!!confirm}>
        {confirm && <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />}
      </Presence>
      {/* Shown on every page, the phone's included. */}
      {state.status === "closed" && (
        <div className="offp glass" role="status">
          <span className="t2-spin" />
          Reconnexion
        </div>
      )}
      <Sheet open={usageOpen} onClose={() => setUsageOpen(false)} title="Utilisation" tall>
        <div className="sbody">
          {usageOpen && <QuotaList agents={state.agents} first={homeAgentId} />}
        </div>
      </Sheet>
      <AppLock threads={state.threads} hasPin={state.lockPin} ready={state.ready} />
      {/* The server saves nothing meanwhile: said on every page too, under no other notice. */}
      {state.status !== "closed" && state.storageError && (
        <div className="offp glass unsaved" role="alert">
          {state.storageError}
        </div>
      )}
      <Toast notice={state.notice} />
    </div>
  );
}

/**
 * The notice at the top of every page. It stays in the page once gone, so it fades out with
 * what it said, and a new one slides in.
 */
function Toast({ notice }: { notice: string | null }) {
  const said = useRef(notice);
  if (notice) said.current = notice;
  return (
    <div className={notice ? "toast on" : "toast"} role="status" aria-hidden={!notice}>
      <span>{said.current}</span>
      {said.current && (
        <button tabIndex={notice ? 0 : -1} onClick={() => connection.dismissNotice()}>
          Fermer
        </button>
      )}
    </div>
  );
}

/**
 * What floats at the bottom of the page: its height is told to the page, which keeps that
 * much room under its last line.
 */
function Bottom({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    const main = el?.parentElement;
    if (!el || !main) return;
    // A composer changing shape says the height it will have (`data-rest`): the room is
    // kept from the start of the move, not told again at each of its steps.
    const morphing = () => el.querySelector<HTMLElement>(".cmp[data-rest]");
    const room = () => {
      const cmp = morphing();
      const height = cmp
        ? el.offsetHeight - cmp.offsetHeight + Number(cmp.dataset.rest)
        : el.offsetHeight;
      return `${height + 12}px`;
    };
    const tell = () => {
      const next = room();
      if (main.style.getPropertyValue("--cbh") !== next) main.style.setProperty("--cbh", next);
    };
    tell();
    setDockTeller(tell);
    const watch = new ResizeObserver(() => {
      // What that room moves on the page (the greeting, the thread's last lines) travels with
      // the composer instead of jumping ahead of it.
      if (morphing() && main.style.getPropertyValue("--cbh") !== room()) carry(tell);
      else tell();
    });
    watch.observe(el);
    return () => {
      watch.disconnect();
      setDockTeller(undefined);
      main.style.removeProperty("--cbh");
    };
  }, []);
  return (
    <div
      className="bottom"
      id="bottom"
      ref={box}
      // A press on a button above the composer keeps the composer's focus: losing it folds
      // the composer, and the button would move away before the press ends.
      onMouseDown={(e) => {
        const on = e.target as Element;
        if (on.closest("button") && !on.closest(".cmp")) e.preventDefault();
      }}
    >
      {children}
    </div>
  );
}

/** On the home page's top right: what the composer's agent has used of its subscription, and the lock. */
function HomeCapsule(props: {
  agents: AgentInfo[];
  agentId: string | undefined;
  onUsage: () => void;
  onLock?: () => void;
}) {
  const quotas = useQuotas();
  const worst = tightest(quotas.find((q) => q.agentId === props.agentId));
  const name = props.agents.find((a) => a.id === props.agentId)?.name;
  if (!worst && !props.onLock) return <TopRight />;
  return (
    <UpdCap>
      {worst && (
        <button
          aria-label={`Utilisation de ${name ?? "l'agent"} : ${Math.round(worst.usedPercent)} %`}
          onClick={props.onUsage}
        >
          <Ring percent={worst.usedPercent} />
        </button>
      )}
      {props.onLock && (
        <button
          aria-label="Verrouiller l'app"
          title="Verrouiller l'app (Ctrl Maj L)"
          onClick={props.onLock}
        >
          <I n="lock" s={20} />
        </button>
      )}
    </UpdCap>
  );
}

/** The project's name, become a field in the header: Enter or leaving it saves, Esc cancels. */
function ProjectRename({ project, onDone }: { project: Project; onDone: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const clean = (field.current?.value ?? "").replace(/\s+/g, " ").trim();
    if (save && clean && clean !== project.name) {
      connection.send({ type: "project.rename", projectId: project.id, name: clean });
    }
    onDone();
  };
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  return (
    <label className={`phb ren${project.color ? ` pc-${project.color}` : ""}`}>
      <span className="phi">
        <ProjectIcon project={project} size={18} />
      </span>
      <input
        ref={field}
        defaultValue={project.name}
        aria-label="Nom du projet"
        maxLength={120}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        onKeyDown={(e) => {
          const does = renameKey({ key: e.key, isComposing: e.nativeEvent.isComposing });
          if (!does) return;
          e.preventDefault();
          e.stopPropagation();
          finish(does === "save");
        }}
        onBlur={() => finish(true)}
      />
      <button
        type="button"
        className="phok"
        aria-label="Valider le nom"
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => finish(true)}
      >
        <I n="check" s={14} />
      </button>
    </label>
  );
}

/** The thread's title, become a field in the header: Enter or leaving it saves, Esc cancels. */
function HeaderRename({
  initial,
  label,
  sub,
  onDone,
}: {
  initial: string;
  label: string;
  sub: string;
  onDone: (save: boolean, title: string) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(save, field.current?.value ?? initial);
  };
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  return (
    <label className="ttl glass ren">
      <input
        id="tren"
        ref={field}
        defaultValue={initial}
        aria-label={label}
        maxLength={200}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        onKeyDown={(e) => {
          const does = renameKey({ key: e.key, isComposing: e.nativeEvent.isComposing });
          if (!does) return;
          e.preventDefault();
          finish(does === "save");
        }}
        onBlur={() => finish(true)}
      />
      <span>{sub}</span>
    </label>
  );
}

/** What each browser says of a file of the app it could not fetch (Chromium, Safari, Firefox). */
const FETCH_FAILED =
  /dynamically imported module|Importing a module script failed|module script.*failed/i;

/**
 * Keeps a screen loaded on demand from taking the page down with it: one that cannot be loaded
 * or drawn says so in a sheet of its own, closed like any other (its veil, Escape). Its file is
 * asked for again each time it is opened, and by « Réessayer ». Some browsers keep a file that
 * failed and never fetch it again (WebKit, older Chromium): when « Réessayer » fails too, the
 * sheet offers to load the page again, the one thing that works on all of them, and for a file
 * an update removed.
 */
function LazyOverlay({
  open,
  retry,
  resetKey,
  onClose,
  children,
}: {
  open: boolean;
  /** Forgets the failed load of the screen inside (`onDemand(...).retry`). */
  retry: () => void;
  resetKey: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const wasOpen = useRef(open);
  // « Réessayer » was pressed since the screen was opened: a failure after it offers the page.
  const retried = useRef(false);
  if (open && !wasOpen.current) {
    retried.current = false;
    retry();
  }
  wasOpen.current = open;
  return (
    <ErrorBoundary
      resetKey={resetKey}
      onReload={() => {
        retried.current = true;
        retry();
      }}
      fallback={(error, again) => (
        <Sheet open={open} onClose={onClose} label="Impossible de charger cet écran">
          <div className="cfw" role="alertdialog" aria-label="Impossible de charger cet écran">
            <div className="grab" />
            <h3>Impossible de charger cet écran</h3>
            <span className="ppill">
              {FETCH_FAILED.test(error.message)
                ? "Son fichier n'est pas arrivé : vérifie la connexion"
                : error.message}
            </span>
            <div className="cfa">
              {retried.current ? (
                <button type="button" className="b2 ink press" onClick={() => location.reload()}>
                  Recharger la page
                </button>
              ) : (
                <button type="button" className="b2 ink press" onClick={again}>
                  Réessayer
                </button>
              )}
              <button type="button" className="b2 soft press" onClick={onClose}>
                Fermer
              </button>
            </div>
          </div>
        </Sheet>
      )}
    >
      <Suspense fallback={null}>{children}</Suspense>
    </ErrorBoundary>
  );
}
