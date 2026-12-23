import { tr, count as plural } from "./i18n/text.ts";
import { useLocale } from "./i18n/locale.ts";
import { ariaKey, titleKey, shortcut, useKeymap, type Command } from "./access/keys.ts";
import { useFocusScope, panelOpen, keyboardActive } from "./access/focus.ts";
import { reducedMotion } from "./access/reading.ts";
import {
  type AgentInfo,
  type Item,
  MAX_PAGE_ITEMS,
  orderProjects,
  type PendingQuestion,
  type PendingRequest,
  type Project,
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
import { desktopShell, type DesktopDraft, type NativeOffer } from "./desktop.ts";
import { appLock } from "./app-lock.ts";
import { Home } from "./components/Home.tsx";
import { LockSheet } from "./components/LockSheet.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import type { QuickAction } from "./quick-actions.ts";
import { ProjectRequests, projectRequests } from "./components/ProjectRequests.tsx";
import { PairGate } from "./components/PairGate.tsx";
import { ProjectIcon } from "./components/ProjectIcon.tsx";
import type { ProjectSection } from "./components/ProjectSettings.tsx";
import type { ProjectFilter } from "./project-focus.ts";
import { ProjectsPage } from "./components/ProjectsPage.tsx";
import { PullRequests } from "./components/PullRequests.tsx";
import { steady, useSame } from "./steady.tsx";
import { coordinatorOf, listedThreads, waitingCount } from "./project-threads.ts";
import { Sidebar as PlainSidebar } from "./components/Sidebar.tsx";
import { TabBar, type TabPop, TabPopover } from "./components/TabBar.tsx";
import { PlanPill } from "./components/ThreadPlan.tsx";
import { ThreadView } from "./components/ThreadView.tsx";
import { connection, newId } from "./connection.ts";
import { downloadMarkdown, exportFileName, threadMarkdown } from "./export.ts";
import { isDiscussionsProject, isLooseHome, looseDefault } from "./default-models.ts";
import { waits } from "./decision.ts";
const DecisionInbox = lazy(() =>
  import("./components/DecisionInbox.tsx").then((m) => ({ default: m.DecisionInbox })),
);
import { focusItem } from "./focus.ts";
import { askUnlock, lockProject } from "./lock.ts";
import { AppLock, lockApp } from "./components/AppLock.tsx";
import { startProject } from "./project-pick.ts";
import { readPref, writePref } from "./prefs.ts";
import { tightest } from "./quotas.ts";
import { navigate, navigateBack, type Route, useRoute } from "./router.ts";
import { unreadBotsCount } from "./bots/model.ts";
import { needsHim, taskItems } from "./planner/model.ts";
import { routeOf, viewKey, viewOf } from "./bots/view.ts";
import { useQuotas } from "./use-quotas.ts";
import { useShellState, useThreadOpenQuestion } from "./use-store.ts";
import { I, Sprite } from "./v2/I.tsx";
import type { IconName } from "./v2/sprite.ts";
import { Ring } from "./v2/Ring.tsx";
import { Sheet } from "./v2/Sheet.tsx";
import { carry, setDockTeller } from "./v2/keyboard.ts";
import { useScrFlags } from "./v2/scr.ts";
import { screenClasses, useScreen } from "./v2/use-screen.ts";

export { ErrorBoundary };

// Opened now and then: its editors stay out of the first load.
import { onHandoff, type ProposedRoute } from "./thread-model.ts";
import { onDelivery, type Selection as DeliverySelection } from "./delivery/open.ts";
const DeliveryDesk = lazy(() => import("./delivery/DeliveryDesk.tsx"));
import { onMissionDesk, type SelectedMission } from "./missions/open.ts";
const MissionDesk = lazy(() => import("./missions/MissionDesk.tsx"));
const Handoff = lazy(() => import("./components/Handoff.tsx"));
const ShareCheck = lazy(() => import("./sharing/ShareCheck.tsx"));
const RestoreSheet = lazy(() =>
  import("./components/RestoreSheet.tsx").then((m) => ({ default: m.RestoreSheet })),
);
const Notebook = lazy(() =>
  import("./reading/Notebook.tsx").then((m) => ({ default: m.Notebook })),
);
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
const Artifacts = lazy(() =>
  import("./components/Artifacts.tsx").then((m) => ({ default: m.Artifacts })),
);
const SettingsLayer = lazy(() =>
  import("./components/Settings.tsx").then((m) => ({ default: m.SettingsLayer })),
);
const DecisionCard = lazy(() =>
  import("./components/DecisionCard.tsx").then((m) => ({ default: m.DecisionCard })),
);
const CoordinatorStart = lazy(() =>
  import("./components/ProjectPage.tsx").then((m) => ({ default: m.CoordinatorStart })),
);
const ProjectOverview = lazy(() =>
  import("./components/ProjectPage.tsx").then((m) => ({ default: m.ProjectOverview })),
);
const QuotaList = lazy(() =>
  import("./components/Subscriptions.tsx").then((m) => ({ default: m.QuotaList })),
);
// The bots' pages: fetched once the menu that leads to them is in sight, so the tap finds them.
const PlannerView = lazy(() =>
  import("./planner/PlannerView.tsx").then((m) => ({ default: m.PlannerView })),
);
const loadBots = () => import("./bots/BotsView.tsx");
const BotsView = lazy(() => loadBots().then((m) => ({ default: m.BotsView })));
// Opened now and then too: loaded the first time, then kept for their closing animation.
const ReviewDialog = onDemand(() =>
  import("./components/ReviewDialog.tsx").then((m) => m.ReviewDialog),
);
// The two heaviest of the screens one tap away. Out of the first load, and asked for as soon
// as the page is drawn (they are in place, closed, from the start): the first tap finds them
// there, where a screen fetched at the tap answers a third of a second late.
const NewProjectDialog = onDemand(() =>
  import("./components/NewProjectDialog.tsx").then((m) => m.NewProjectDialog),
);
const NativeInbox = onDemand(() =>
  import("./components/NativeInbox.tsx").then((m) => m.NativeInbox),
);
const GettingStarted = onDemand(() =>
  import("./start/GettingStarted.tsx").then((m) => m.GettingStarted),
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
  if (list.length === 0) return null;
  return (
    <Suspense fallback={null}>
      <DecisionCard
        waits={list}
        threadId={props.thread.id}
        threads={props.threads}
        agents={props.agents}
        onOpenThread={props.onOpenThread}
      />
    </Suspense>
  );
}

import { trackWindow } from "./DesktopSession.tsx";
import type { WindowView } from "./desktop-resume.ts";

export function App({
  restored,
  wakes = 0,
}: { restored?: WindowView | undefined; wakes?: number } = {}) {
  useLocale();
  const state = useShellState();
  const route = useRoute();
  const [drawer, setDrawer] = useState(false);
  const [decisions, openDecisions] = useState(false);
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
    if (reducedMotion()) return;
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
  const [planOpen, setPlanOpenNow] = useState(!!restored?.plan);
  /** Opened once: its panel is loaded, and stays on the page for its closing. */
  const [planLoaded, setPlanLoaded] = useState(!!restored?.plan);
  const setPlanOpen = (on: boolean) => {
    if (on) setPlanLoaded(true);
    setPlanOpenNow(on);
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
  const share = desktopShell()?.share;
  const [offer, openDraft] = useState<NativeOffer>();
  const [incoming, stage] = useState<DesktopDraft>();
  useEffect(() => {
    if (!share || state.status !== "open" || !state.ready) {
      openDraft(undefined);
      stage(undefined);
      return;
    }
    let current = 0;
    const update = () => {
      const seq = ++current;
      if (appLock.locked()) {
        openDraft(undefined);
        stage(undefined);
        return;
      }
      void share
        .peek()
        .then((item) => {
          if (seq === current) openDraft(item);
        })
        .catch(() => undefined);
    };
    const off = share.subscribe(update);
    const unlock = appLock.subscribe(update);
    update();
    return () => {
      current++;
      off();
      unlock();
    };
  }, [share, state.status, state.ready]);
  useEffect(() => {
    if (!share || !offer) return;
    const timeout = setTimeout(
      () => {
        share.cancel(offer.id);
        openDraft((current) => (current?.id === offer.id ? undefined : current));
        connection.notify(tr("shareExpired"));
      },
      Math.max(0, offer.until - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [share, offer]);
  useEffect(() => {
    if (!incoming) return;
    const timeout = setTimeout(() => {
      stage(undefined);
      connection.notify(tr("noEditor"));
    }, 5000);
    return () => clearTimeout(timeout);
  }, [incoming]);
  const [intro, start] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(!!restored?.review);
  const reviewOnWake = useRef(restored?.review);
  // A page that lived through a sleep checks its review again, as one opened anew does.
  const lastWake = useRef(wakes);
  if (lastWake.current !== wakes) {
    lastWake.current = wakes;
    reviewOnWake.current = restored?.review;
  }
  useEffect(() => {
    if (!reviewOpen) reviewOnWake.current = undefined;
  }, [reviewOpen]);
  const [usageOpen, setUsageOpen] = useState(false);
  const [pickedProjectId, setPickedProjectId] = useState(() => readPref("project"));
  /** « Nouvelle discussion » outside any project: a question or a search, in « Discussions ». */
  const [loose, setLoose] = useState(false);
  /** The search, in place of the menu. */
  const [searching, setSearching] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  // « /revue » : the pull request typed after it, while its dialog is open.
  const [reviewPr, setReviewPr] = useState<string | null>(null);
  /** « /log » shown above a conversation's composer: which one, when, and under which locks. */
  const [logAsked, setLogAsked] = useState<{ key: string; at: number; locked: string } | null>(
    null,
  );
  /** « Lancer la revue » is loaded the first time it is asked for, then kept for its closing. */
  const reviewOnce = useRef(false);
  if (reviewPr !== null) reviewOnce.current = true;

  const keyActions = useRef<Partial<Record<Command, () => boolean>>>({});
  const drawerRoot = useRef<HTMLElement>(null);
  useFocusScope(drawerRoot, !screen.wide && drawer && !searching && route.name !== "settings", {
    initial: "button.srch",
    fallback: "[data-a=drawer]",
  });
  // The browser can dispatch Ctrl+K as soon as the screen is visible, before
  // passive effects run. Install the shortcuts in the same commit as the UI.
  useLayoutEffect(() => {
    if (state.status === "unauthorized") return;
    const handle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || appLock.locked()) return;
      if (
        event.key === "Escape" &&
        drawer &&
        !screen.wide &&
        !searching &&
        !document.querySelector("[role=dialog]:not([inert]),[role=menu],.ddm")
      ) {
        event.preventDefault();
        setDrawer(false);
        return;
      }
      const command = shortcut(event);
      if (!command) return;
      // Local search can be prepared before the socket opens. The server
      // request will run on connection. Lock stays reachable above panels.
      if (command === "lock") {
        if (state.ready && keyActions.current.lock?.()) event.preventDefault();
        return;
      }
      if (
        command === "search" &&
        searching &&
        event.target instanceof HTMLInputElement &&
        event.target.getAttribute("aria-controls") === "ds-list"
      ) {
        event.preventDefault();
        setSearching(false);
        return;
      }
      if (command !== "search" && state.status !== "open") return;
      if (
        panelOpen() ||
        document.querySelector(
          "[role=dialog]:not([inert]),[role=menu]:not([inert]),[role=alertdialog]",
        )
      )
        return;
      if (keyActions.current[command]?.()) event.preventDefault();
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [state.status, state.ready, drawer, searching, screen.wide]);
  const content = useRef<HTMLElement>(null);
  const pageKey = JSON.stringify(route);
  const previousPage = useRef(pageKey);
  const previousWasSettings = useRef(route.name === "settings");
  useLayoutEffect(() => {
    if (previousPage.current === pageKey) return;
    previousPage.current = pageKey;
    // The settings layer returns focus to its opener after the inert
    // attribute is removed. Do not steal it on the same commit.
    const wasSettings = previousWasSettings.current;
    previousWasSettings.current = route.name === "settings";
    if (wasSettings || route.name === "settings" || !keyboardActive() || appLock.locked()) return;
    if (!panelOpen() && content.current) content.current.focus({ preventScroll: true });
  }, [pageKey, route.name]);

  // Retain the choice on the way back from a thread, but never save it across sessions.
  const [projectFilter, setProjectFilter] = useState<ProjectFilter>("all");
  /** On a narrow screen, what the project's page shows: the coordinator or the threads. */
  const [projectTab, setProjectTab] = useState<"chat" | "overview">(
    restored?.overview ? "overview" : "chat",
  );
  /**
   * On a computer's wide screen the project's page is split: the coordinator on the left,
   * the « Vue d'ensemble » on the right, where a thread opens too.
   */
  const [pane, setPane] = useState<{ open: boolean; threadId?: string }>({
    open: restored?.pane ?? true,
    threadId: restored?.side,
  });
  const [projectSetup, setProjectSetupNow] = useState(!!restored?.settings);
  /** The section the project's settings open on. */
  const [projectSection, setProjectSection] = useState<ProjectSection>(
    restored?.settings ?? "general",
  );
  const setProjectSetup = (on: boolean, section: ProjectSection = "general") => {
    if (on) setProjectSection(section);
    setProjectSetupNow(on);
  };
  // Loaded the first time it is opened, then kept: it slides away when closed.
  const [projectSetupSeen, setProjectSetupSeen] = useState(false);
  if (projectSetup && !projectSetupSeen) setProjectSetupSeen(true);
  /** The project's menu, dropped from its name in the header. */
  const [notebook, setNotebook] = useState<string>();
  const [projectMenu, setProjectMenu] = useState(false);
  const [projectMenuSeen, setProjectMenuSeen] = useState(false);
  if (projectMenu && !projectMenuSeen) setProjectMenuSeen(true);
  const projectName = useRef<HTMLButtonElement>(null);
  /** The project's name, become a field in the header. */
  const [renamingProject, setRenamingProject] = useState(false);
  /** The open conversation's settings: a window, or on a phone a menu from its button. */
  const [recovery, setRecovery] = useState<string>();
  const [threadSetup, setThreadSetup] = useState(!!restored?.threadSettings);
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
    () =>
      orderProjects(
        openProjects.filter((p) => !isDiscussionsProject(p) && !p.archived),
        state.projectOrder,
      ),
    [openProjects, state.projectOrder],
  );
  // The side bar reads only status, projects, projectOrder and threads: unrelated state updates never redraw it.
  const sideState = useSame({
    status: state.status,
    projects: state.projects,
    projectOrder: state.projectOrder,
    threads: listedThreadsNow,
  });
  // Visible bots with unread messages: their threads stay out of `listedThreadsNow`.
  const unreadBots = useMemo(
    () => unreadBotsCount(state.bots, state.threads),
    [state.bots, state.threads],
  );
  // What the Planner asks of him now: counted in the menu, a dot on the phone's tab.
  const plannerNow = useMemo(() => {
    const items = taskItems(state.planner, [], Date.now());
    return { waits: items.filter((x) => x.st === "wait").length, needs: needsHim(items) };
  }, [state.planner]);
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
  // A bot's conversation lives on the bots' pages: its thread's address (a notification, an
  // artifact's card) leads there, and « back » does not come here again.
  const strayBotId =
    route.name === "thread" ? state.threads.find((t) => t.id === route.threadId)?.bot : undefined;
  useEffect(() => {
    if (strayBotId) navigate({ name: "bot", botId: strayBotId }, { replace: true });
  }, [strayBotId]);
  // Remember the last page even if the user reopens settings via browser
  // history. A direct load of the settings URL has no such page.
  const settingsFrom = useRef<Route | null>(null);
  useLayoutEffect(() => {
    if (state.status === "unauthorized") settingsFrom.current = null;
    else if (route.name !== "settings") settingsFrom.current = route;
  }, [route, state.status]);
  // The composer stays mounted but inert behind settings. An unsent
  // first message has no thread to restore it from, nor do attachments.
  const behindSettings = route.name === "settings" ? settingsFrom.current : null;
  const draftRoute = behindSettings ?? route;
  // Keep the chat's text, without reading replies while it is covered.
  const botRoute = draftRoute.name === "bot" && !draftRoute.page ? draftRoute : route;
  /** The bots' page shown, if one is. */
  const botView = useMemo(
    () => viewOf(botRoute) ?? (strayBotId ? { v: "chat" as const, botId: strayBotId } : undefined),
    [botRoute, strayBotId],
  );
  const menuInSight = screen.wide || drawer || tabPop === "bots";
  useEffect(() => {
    if (menuInSight && state.ready) void loadBots().catch(() => undefined);
  }, [menuInSight, state.ready]);
  // Another project's page starts on its coordinator, not on the tab left open before.
  const pageProjectId = draftRoute.name === "project" ? draftRoute.projectId : undefined;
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
  /** Threads currently being resolved (`true`) or reopened (`false`), until server confirms or refuses. */
  const [archiving, setArchiving] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setArchiving((cur) => {
      const entries = Object.entries(cur);
      if (!entries.length) return cur;
      if (state.status === "unauthorized") return {};
      const byId = new Map(state.threads.map((t) => [t.id, t]));
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const [id, target] of entries) {
        const t = byId.get(id);
        if (!t || Boolean(t.archived) === target) changed = true;
        else next[id] = target;
      }
      return changed ? next : cur;
    });
  }, [state.threads, state.status]);
  const [delivery, setDelivery] = useState<DeliverySelection>();
  useEffect(() => onDelivery(setDelivery), []);
  const deliveryAvailable =
    delivery &&
    state.status !== "unauthorized" &&
    (!delivery.projectId || codeProjects.some((p) => p.id === delivery.projectId));
  useEffect(() => {
    if (!deliveryAvailable) setDelivery(undefined);
  }, [deliveryAvailable]);
  const [missionDesk, setMissionDesk] = useState<SelectedMission>();
  useEffect(() => onMissionDesk(setMissionDesk), []);
  const showMissions =
    missionDesk &&
    state.status !== "unauthorized" &&
    openProjects.some((p) => p.id === missionDesk.projectId);
  useEffect(() => {
    if (!showMissions) setMissionDesk(undefined);
  }, [showMissions]);
  const [handoff, setHandoff] = useState<ProposedRoute>();
  useEffect(() => onHandoff(setHandoff), []);
  const changingTo =
    handoff &&
    state.status !== "unauthorized" &&
    state.threads.find(
      (t) => t.id === handoff.threadId && openProjects.some((p) => p.id === t.projectId),
    );
  useEffect(() => {
    if (!changingTo) setHandoff(undefined);
  }, [changingTo]);
  const [exportCopy, setExportCopy] = useState<{ thread: Thread; source: string }>();
  const exporting =
    state.status !== "unauthorized" &&
    exportCopy &&
    state.threads.some(
      (t) => t.id === exportCopy.thread.id && t.projectId === exportCopy.thread.projectId,
    ) &&
    openProjects.some((p) => p.id === exportCopy.thread.projectId);
  useEffect(() => {
    if (!exporting) setExportCopy(undefined);
  }, [exporting]);
  // Every hook is above: an early return before one of them breaks the page when the state changes.
  // Before any early return, as every hook. Leaving the thread drops a rename left open there, unsaved.
  const routeThreadId = draftRoute.name === "thread" ? draftRoute.threadId : undefined;
  const activeThreadId = route.name === "thread" ? route.threadId : undefined;
  const activeProjectId = route.name === "project" ? route.projectId : undefined;
  const firstView = useRef(true);
  useLayoutEffect(() => {
    trackWindow({
      thread: activeThreadId,
      project: activeProjectId,
      pane: pane.open,
      side: activeProjectId ? pane.threadId : undefined,
      overview: projectTab === "overview",
      plan: planOpen,
      settings: projectSetup ? projectSection : undefined,
      threadSettings: threadSetup,
    });
  }, [
    activeThreadId,
    activeProjectId,
    pane,
    projectTab,
    planOpen,
    projectSetup,
    projectSection,
    threadSetup,
  ]);
  useEffect(() => {
    setRenaming((was) => (was && was.id !== routeThreadId ? null : was));
    if (firstView.current) firstView.current = false;
    else setPlanOpenNow(false);
  }, [routeThreadId, pane.threadId]);
  if (state.status === "unauthorized") return <PairGate />;

  const thread: Thread | undefined =
    route.name === "thread" && !strayBotId
      ? state.threads.find((t) => t.id === route.threadId)
      : undefined;
  /** A chat outside any project (« Discussions »): no changes to look at, no « <> ». */
  const looseThread =
    !!thread && isDiscussionsProject(state.projects.find((p) => p.id === thread.projectId));
  /**
   * The open thread's plan, as its pill and panel show it: none until it has a step, nor for
   * a chat outside any project, whose name opens its menu.
   */
  const threadPlan = thread?.plan?.entries.length && !looseThread ? thread.plan.entries : undefined;
  // A project's page shows that project; elsewhere, the open thread's or the one last picked.
  const routeProject = pageProjectId
    ? state.projects.find((p) => p.id === pageProjectId)
    : undefined;
  /** The computer's split project page: coordinator, then the overview or a thread. */
  const split = !!routeProject && !routeProject.locked && screen.sp;
  const paneThread =
    split && pane.threadId
      ? state.threads.find((t) => t.id === pane.threadId && t.projectId === routeProject?.id)
      : undefined;
  const draftThread =
    behindSettings?.name === "thread"
      ? state.threads.find(
          (t) => t.id === behindSettings.threadId && !t.bot && t.kind !== "coordinator",
        )
      : thread;
  const looseHome = loose && draftRoute.name === "home";
  const discussions = openProjects.find(isDiscussionsProject);
  // Outside a project, the conversation goes to « Discussions », made on the first message.
  const project =
    routeProject ??
    startProject({
      projects: state.projects,
      projectOrder: state.projectOrder,
      looseHome,
      threadProjectId: draftThread?.projectId,
      pickedProjectId,
    });
  // On the home screen, starting without a code project (or in « Discussions ») starts on Hydrogen.
  const looseConversation = isLooseHome({ routeName: draftRoute.name, loose, project });

  // On a project's page, the conversation is its coordinator's, once it has one.
  const coordinator = routeProject ? coordinatorOf(state.threads, routeProject.id) : undefined;
  /** The thread the composer writes to. */
  const spoken = thread ?? coordinator;
  /** Locks it; a thread of it open here goes, as nothing of it is shown any more. */
  const lockOne = (p: Project) =>
    lockProject(p, state.lockPin, () => {
      if (route.name === "thread" && thread?.projectId === p.id) go({ name: "home" });
    });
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
    if (!known.ready) throw new Error(tr("connecting"));
    const already = startProject({
      projects: known.projects,
      projectOrder: known.projectOrder,
      looseHome: false,
      pickedProjectId,
    })?.id;
    if (already) return already;
    const id = await connection.request({ type: "project.discussions", requestId: newId() });
    const now = connection.getState().projects;
    if (now.some((p) => p.id !== id && !p.locked && !p.archived)) return id;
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
    setNotebook(undefined);
    setRenamingProject(false);
    setThreadSetup(false);
    setReviewOpen(false);
    setSettingsList(false);
    if (next.name !== "settings") setLoose(false);
    navigate(next);
  };
  /** Opens the settings: on a phone their list first, on a wider screen a section beside it. */
  const openSettings = () => {
    go({ name: "settings", section: "general" });
    setSettingsList(true);
  };
  /** A direct link has no opener. */
  const closeSettings = () => {
    const from = settingsFrom.current;
    if (!from) return go({ name: "home" });
    setSettingsList(false);
    navigateBack(from);
  };
  keyActions.current = {
    search: () => {
      setSearching(true);
      return true;
    },
    lock: () => {
      lockApp(state.lockPin);
      return true;
    },
    settings: () => {
      openSettings();
      return true;
    },
    projects: () => {
      go({ name: "projects" });
      return true;
    },
    planner: () => {
      go({ name: "planner" });
      return true;
    },
    bots: () => {
      go({ name: "bots" });
      return true;
    },
    decisions: () => {
      setDrawer(false);
      openDecisions(true);
      return true;
    },
    compose: () => {
      const field = content.current?.querySelector<HTMLTextAreaElement>(
        "#bottom textarea[role=combobox]:not(:disabled)",
      );
      if (!field || field.closest("[inert]") || !field.getClientRects().length) return false;
      field.focus();
      return document.activeElement === field;
    },
  };
  const openAgents = () => go({ name: "settings", section: "agents" });
  const openMcp = () => go({ name: "settings", section: "mcp" });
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
      setExportCopy({
        thread: t,
        source: threadMarkdown(t, all, liveState.agents, liveState.bots),
      });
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
  const setArchived = (id: string, archived: boolean) => {
    if (archiving[id] === archived) return;
    setArchiving((cur) => ({ ...cur, [id]: archived }));
    connection
      .request({ type: "thread.setArchived", requestId: newId(), threadId: id, archived })
      .catch((error: unknown) => {
        connection.notify(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        setArchiving((cur) => {
          if (cur[id] !== archived) return cur;
          const next = { ...cur };
          delete next[id];
          return next;
        });
      });
  };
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
    // A review goes whole: its thread takes its reviewers' with it.
    const members = state.threads.filter((m) => m.parentId === t.id).length;
    setConfirm({
      title: members ? (t.prReview ? tr("deleteReview") : tr("deleteThreads")) : tr("deleteChat"),
      text: members
        ? tr("deleteFamily", t.title, members)
        : t.workspace
          ? tr("deleteWorktree", t.title, t.workspace.branch)
          : tr("deleteMessages", t.title),
      action: tr("removeForever"),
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
      title: tr("removeProject"),
      text: tr("leaveProject", p.name, count ? plural("withChats", count) : "", p.path),
      action: tr("remove"),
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
          label: tr("rename"),
          icon: "edit",
          run: () => renameThread(thread),
        },
        {
          label: thread.pinned ? tr("unpin") : tr("pin"),
          icon: "star",
          run: () => togglePin(thread.id, !thread.pinned),
        },
        ...(thread.archived
          ? []
          : [
              {
                label: thread.unread ? tr("markRead") : tr("markUnread"),
                icon: "dot" as const,
                run: () =>
                  connection.send({
                    type: "thread.setUnread",
                    threadId: thread.id,
                    unread: !thread.unread,
                  }),
              },
            ]),
        { label: tr("exportMarkdown"), icon: "file", run: () => exportThread() },
        ...(thread.workspace?.base && !thread.archived
          ? [
              {
                label: tr("recoveryCopies"),
                icon: "back" as const,
                run: () => setRecovery(thread.id),
              },
            ]
          : []),
        {
          label: looseThread ? tr("chatSettings") : tr("threadSettings"),
          icon: "gear",
          run: () => setThreadSetup(true),
        },
        // A conversation outside any project can go into one, to go on there.
        ...(looseThread && !thread.archived && codeProjects.some((p) => !p.locked)
          ? [
              {
                label: tr("moveProject"),
                icon: "folder" as const,
                keep: true,
                run: () => turnMenuPage("move"),
              },
            ]
          : []),
        {
          label: thread.archived ? tr("reopen") : tr("markResolved"),
          icon: "check",
          sep: true,
          run: () => setArchived(thread.id, !thread.archived),
        },
        { label: tr("deleteMenu"), icon: "x", danger: true, run: () => askDeleteThread(thread) },
      ]
    : [];
  const quickActions: QuickAction[] = [
    {
      label: tr("newChat"),
      icon: <I n="edit" s={17} />,
      run: newLoose,
    },
    {
      label: tr("newProject"),
      icon: <I n="folder" s={17} />,
      run: () => setCreatingProject(true),
    },
    { label: tr("projects"), icon: <I n="folder" s={17} />, run: () => go({ name: "projects" }) },
    ...(project && !project.locked
      ? [
          {
            label: tr("lockProject", project.name),
            icon: <I n="lock" s={17} />,
            run: () => lockOne(project),
          },
        ]
      : []),
    { label: tr("connections"), icon: <I n="plug" s={17} />, run: openAgents },
    { label: tr("mcpServers"), icon: <I n="plug" s={17} />, run: openMcp },
    ...(thread
      ? [
          {
            label: thread.pinned ? tr("unpinChat") : tr("pinChat"),
            icon: <I n="star" s={17} />,
            run: () => togglePin(thread.id, !thread.pinned),
          },
          {
            label: tr("exportChat"),
            icon: <I n="file" s={17} />,
            run: () => exportThread(),
          },
          {
            label: thread.archived ? tr("reopenChat") : tr("resolveChat"),
            icon: <I n="check" s={17} />,
            run: () => setArchived(thread.id, !thread.archived),
          },
          {
            label: tr("trashChat"),
            icon: <I n="x" s={17} />,
            run: () => askDeleteThread(thread),
          },
        ]
      : []),
  ];

  const renderDecisionCard = (t: Thread, own: boolean) => (
    <ThreadDecisionCard
      thread={t}
      requests={state.requests}
      questions={state.questions}
      threads={state.threads}
      agents={state.agents}
      own={own}
      onOpenThread={(id, itemId) => {
        focusItem(id, itemId);
        openThread(id);
      }}
    />
  );

  const renderOverview = (project: Project, pane?: { onClose: () => void }) => (
    <Suspense fallback={null}>
      <ProjectOverview
        key={project.id}
        {...(pane ? { pane } : {})}
        project={project}
        threads={state.threads}
        agents={state.agents}
        coordinator={coordinator}
        online={state.status === "open"}
        archiving={archiving}
        settings={state.coordinator}
        onOpenSettings={() => go({ name: "settings", section: "preferences" })}
        onOpenArtifacts={() => go({ name: "artifacts", projectId: project.id })}
        {...projectThreadActions}
      />
    </Suspense>
  );

  const renderRenameConfirm = (className: string, size: number) =>
    renaming && (
      <button
        className={className}
        aria-label={tr("saveName")}
        // The field keeps its focus: its own blur would save it a second time.
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => {
          const field = document.getElementById("tren") as HTMLInputElement | null;
          finishRename(true, field?.value ?? renaming.title);
        }}
      >
        <I n="check" s={size} />
      </button>
    );

  /** What a conversation is written from: its composer, or the way to reopen it once resolved. */
  const composerFor = (t: Thread | undefined, placeholder?: string, label?: string) => (
    <>
      {t && !t.archived && archiving[t.id] === true && (
        <div className="res busy" role="status">
          <span className="ok">
            <I n="check" s={13} />
          </span>
          <span className="tx">
            <b>{tr("resolving")}</b>
            <small>{tr("savingThread")}</small>
          </span>
        </div>
      )}
      {t?.archived && (
        <div className="res" role="status">
          <span className="ok">
            <I n="check" s={13} />
          </span>
          <span className="tx">
            <b>{tr("resolvedThread")}</b>
            <small>{archiving[t.id] === false ? tr("restoringTree") : tr("messageToReopen")}</small>
          </span>
          <button
            className="reopen press"
            disabled={archiving[t.id] === false}
            aria-busy={archiving[t.id] === false || undefined}
            onClick={() => setArchived(t.id, false)}
          >
            {archiving[t.id] === false ? tr("reopening") : tr("reopen")}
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
      {t && !t.archived && renderDecisionCard(t, t.kind === "coordinator")}
      <Composer
        key={t?.id ?? "new"}
        inSettings={route.name === "settings"}
        incoming={incoming}
        onDraftTaken={() => stage(undefined)}
        agents={state.agents}
        favorites={state.favorites}
        thread={t}
        project={project}
        {...(placeholder ? { placeholder } : {})}
        {...(label ? { label } : {})}
        onNewProject={() => setCreatingProject(true)}
        {...(state.ready && !t && looseHome && !discussions
          ? { onNeedProject: needLoose }
          : state.ready && !t && !project && !routeProject
            ? { onNeedProject: needDiscussions }
            : {})}
        loose={!t && looseConversation}
        projects={codeProjects}
        onPickProject={pickProject}
        onPickLoose={newLoose}
        mcpServers={state.mcpServers}
        onMcp={openMcp}
        onCreated={(id) => navigate({ name: "thread", threadId: id })}
        onConnections={openAgents}
        onLog={() => setLogAsked({ key: t?.id ?? "", at: Date.now(), locked: lockedIds })}
        onReview={(pr) => setReviewPr(pr)}
        onLock={lockOne}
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
      {composerFor(coordinator, tr("writeCoordinator"))}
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
  const screenName = botView
    ? "bots"
    : route.name === "home"
      ? "home"
      : route.name === "project"
        ? projectTab === "overview" && routeProject && !routeProject.locked && !split
          ? "overview"
          : "project"
        : route.name === "artifacts"
          ? "arts"
          : route.name;
  const menuPage = botView
    ? "bots"
    : route.name === "projects"
      ? "projects"
      : route.name === "artifacts" && !route.projectId
        ? "artifacts"
        : route.name === "prs"
          ? "prs"
          : route.name === "planner"
            ? "planner"
            : undefined;
  /** The project whose own artifacts are shown, when it is one of the user's. */
  const artifactsProject =
    route.name === "artifacts" && route.projectId
      ? state.projects.find((p) => p.id === route.projectId && !isDiscussionsProject(p))
      : undefined;
  const pageTitle =
    route.name === "projects"
      ? tr("projects")
      : route.name === "artifacts"
        ? tr("artifacts")
        : route.name === "prs"
          ? "Pull requests"
          : route.name === "settings"
            ? tr("settings")
            : undefined;
  const menuButton = (dot = false) => (
    <button
      className="gb glass press"
      data-a="drawer"
      aria-label={tr("menu")}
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
          <button className="gb press" aria-label={tr("back")} onClick={threadBack}>
            <I n="back" s={20} />
          </button>
        )}
        {renaming?.id === thread.id ? (
          <>
            <HeaderRename
              key={thread.id}
              initial={renaming.title}
              label={renaming.loose ? tr("chatName") : tr("threadName")}
              sub={threadAgent?.name ?? tr("agentRemoved")}
              onDone={finishRename}
            />
            {renderRenameConfirm("gb press tok", 18)}
          </>
        ) : (
          <button
            ref={threadTitle}
            className="phb"
            aria-label={tr(
              "namedThreadActions",
              thread.title,
              looseThread ? "" : ` ${threadAgent?.name ?? tr("agentRemoved")}`,
            )}
            aria-haspopup="menu"
            aria-expanded={threadMenu}
            onClick={openThreadMenuWide}
          >
            <span className="phi">
              <I n={looseThread ? "bubble" : "branch"} s={16} />
            </span>
            <span className="pht">{thread.title}</span>
            {thread.pinned && (
              <i className="tpn" role="img" aria-label={tr("pinned")}>
                <I n="star" s={12} />
              </i>
            )}
            {!looseThread && <span className="phs">{threadAgent?.name ?? tr("agentRemoved")}</span>}
            <span className="phc">
              <I n="down" s={13} />
            </span>
          </button>
        )}
      </div>
      <span />
      <TopRight>
        <div className="phr">
          {thread.workspace && !thread.archived && !looseThread && (
            <button
              className="gb press"
              aria-label={reviewCount ? tr("reviewChanges", reviewCount) : tr("changes")}
              aria-pressed={reviewing}
              onClick={() => setReviewOpen(!reviewing)}
            >
              <I n="code" s={19} />
            </button>
          )}
          <button
            ref={threadGear}
            className="gb press"
            aria-label={looseThread ? tr("chatSettings") : tr("threadSettings")}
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
    ) : route.name === "artifacts" && route.projectId ? (
      <>
        <button
          className="gb glass press"
          aria-label={tr("back")}
          onClick={() =>
            navigateBack(
              artifactsProject
                ? { name: "project", projectId: artifactsProject.id }
                : { name: "artifacts" },
            )
          }
        >
          <I n="back" />
        </button>
        <div className="ctr">
          <div className="ttl glass">
            <b>{tr("artifacts")}</b>
            {artifactsProject && <span>{artifactsProject.name}</span>}
          </div>
        </div>
        <TopRight />
      </>
    ) : route.name === "project" && projectTab === "overview" && routeProject && !split ? (
      <>
        <button
          className="gb glass press"
          aria-label={tr("back")}
          onClick={() => setProjectTab("chat")}
        >
          <I n="back" />
        </button>
        <div className="ctr">
          <div className="ttl glass">
            <b>{tr("overview")}</b>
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
                  aria-label={tr(
                    "namedProject",
                    routeProject.name,
                    routeProject.paused ? tr("pausedSuffix") : "",
                  )}
                  aria-haspopup="menu"
                  aria-expanded={projectMenu}
                  onClick={() => setProjectMenu(!projectMenu)}
                >
                  <span className="phi">
                    <ProjectIcon project={routeProject} size={18} />
                  </span>
                  <span className="pht">{routeProject.name}</span>
                  {routeProject.paused && <span className="phs">{tr("paused")}</span>}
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
                  aria-label={tr("projectSettings")}
                  aria-expanded={projectSetup}
                  onClick={() => setProjectSetup(true)}
                >
                  <I n="gear" s={19} />
                </button>
                <button
                  className={`gb press${split ? " pside" : ""}`}
                  aria-label={tr("projectThreads")}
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
                    aria-label={tr("projectTitle", routeProject.name)}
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
                aria-label={tr("overview")}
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
            aria-label={tr("back")}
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
                label={renaming.loose ? tr("chatName") : tr("threadName")}
                sub={threadAgent?.name ?? tr("agentRemoved")}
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
                        "aria-label": tr(
                          "threadMoreActions",
                          thread.title,
                          threadAgent?.name ?? tr("agentRemoved"),
                        ),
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
                      <i className="tpn" role="img" aria-label={tr("pinned")}>
                        <I n="star" s={12} />
                      </i>
                    )}
                    {thread.title}
                  </b>
                  <span className="thread-by">{threadAgent?.name ?? tr("agentRemoved")}</span>
                </div>
              )
            )}
          </div>
          {thread && renaming?.id === thread.id ? (
            renderRenameConfirm("gb glass press tok", 20)
          ) : thread ? (
            <UpdCap>
              {thread.workspace && !thread.archived && !looseThread && (
                <button
                  aria-label={reviewCount ? tr("reviewChanges", reviewCount) : tr("changes")}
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
                  aria-label={tr("chatSettings")}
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
                  aria-label={tr("threadActions")}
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
    draftRoute.name === "home"
      ? composerFor(undefined)
      : draftRoute.name === "thread"
        ? draftThread && composerFor(draftThread)
        : draftRoute.name === "project" &&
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
      data-connected={state.ready && state.status === "open" ? "yes" : "no"}
    >
      <Sprite />
      <aside
        className="drawer"
        ref={drawerRoot}
        tabIndex={-1}
        id="drawer"
        aria-label={tr("menu")}
        inert={route.name === "settings" || (!screen.wide && !drawerOpen)}
      >
        <Sidebar
          state={sideState}
          archiving={archiving}
          unreadBots={unreadBots}
          plannerWaits={plannerNow.waits}
          activeThreadId={thread?.id}
          activeProjectId={
            route.name === "project" || route.name === "artifacts" ? route.projectId : undefined
          }
          page={menuPage}
          searching={searching}
          onSearching={setSearching}
          onListActions={() => quickActions}
          onOpenProjects={() => go({ name: "projects" })}
          onOpenBots={() => go({ name: "bots" })}
          onOpenDecisions={() => {
            setDrawer(false);
            openDecisions(true);
          }}
          onOpenPlanner={() => go({ name: "planner" })}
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
      {decisions && (
        <Suspense fallback={null}>
          <DecisionInbox
            close={() => openDecisions(false)}
            go={(id, itemId) => {
              if (itemId) focusItem(id, itemId);
              go({ name: "thread", threadId: id });
            }}
          />
        </Suspense>
      )}
      <section
        className="main"
        ref={content}
        role="main"
        tabIndex={-1}
        aria-label={
          pageTitle ??
          (route.name === "home"
            ? tr("home")
            : route.name === "planner"
              ? route.view === "agenda"
                ? tr("agenda")
                : tr("planner")
              : route.name === "bots"
                ? tr("bots")
                : (routeProject?.name ?? thread?.title ?? tr("chat")))
        }
        id="main"
        inert={route.name === "settings"}
      >
        {botView ? (
          <ErrorBoundary key="bots" resetKey={viewKey(botView)}>
            <Suspense fallback={<div className="view" />}>
              <BotsView
                view={botView}
                inSettings={route.name === "settings"}
                bots={state.bots}
                threads={state.threads}
                agents={state.agents}
                hermes={state.hermes}
                routinesRev={state.botRoutinesRev}
                ready={state.ready}
                online={state.status === "open"}
                wide={screen.wide}
                confirm={setConfirm}
                menu={() => setDrawer(true)}
                decision={(t) => renderDecisionCard(t, false)}
                openSettings={(section) => go({ name: "settings", section })}
                onGo={(view, back) => {
                  setDrawer(false);
                  if (back) navigateBack(routeOf(view));
                  else navigate(routeOf(view));
                }}
              />
            </Suspense>
          </ErrorBoundary>
        ) : route.name === "home" || route.name === "settings" ? (
          <Home
            loading={!state.ready}
            onStart={codeProjects.length ? undefined : () => start(true)}
          />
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
                      {state.projects.some((p) => p.locked) ? tr("goneOrLocked") : tr("threadGone")}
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
                <b>
                  {routeProject.name} {tr("isLocked")}
                </b>
                <button className="newth press" onClick={() => askUnlock(routeProject)}>
                  {tr("unlock")}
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
                    <b>{tr("projectGone")}</b>
                  </>
                )}
              </div>
            </div>
          ) : projectTab === "overview" && !split ? (
            renderOverview(routeProject)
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
                        {tr("resumeWork")}
                      </button>
                    )}
                    <button className="ppill" onClick={openMcp}>
                      <I n="plug" s={14} />
                      {tr("myTools")}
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
            <Suspense fallback={null}>
              <CoordinatorStart
                key={routeProject.id}
                project={routeProject}
                agents={state.agents}
                favorites={state.favorites}
                ready={state.ready}
                online={state.status === "open"}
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
            </Suspense>
          )
        ) : route.name === "projects" ? (
          <ProjectsPage
            filter={projectFilter}
            onFilter={setProjectFilter}
            onOpenThread={openThread}
            projects={state.projects}
            threads={state.threads}
            onPickProject={(id) => {
              pickProject(id);
              go({ name: "project", projectId: id });
            }}
            onNewProject={() => setCreatingProject(true)}
          />
        ) : route.name === "planner" ? (
          <ErrorBoundary key="planner">
            <Suspense fallback={<div className="view" />}>
              <PlannerView
                view={route.view ?? "home"}
                state={state}
                roomy={screen.roomy}
                wide={screen.wide}
                menu={() => setDrawer(true)}
                onView={(view, back) =>
                  back
                    ? navigateBack({ name: "planner" })
                    : navigate(view === "agenda" ? { name: "planner", view } : { name: "planner" })
                }
                onOpenThread={(id) => go({ name: "thread", threadId: id })}
                onOpenProject={(id) => {
                  pickProject(id);
                  go({ name: "project", projectId: id });
                }}
                onOpenBot={(botId, routineId) =>
                  go(
                    routineId
                      ? { name: "bot", botId, page: "routine", routineId }
                      : { name: "bot", botId },
                  )
                }
                onOpenPrs={() => go({ name: "prs" })}
              />
            </Suspense>
          </ErrorBoundary>
        ) : route.name === "artifacts" ? (
          <ErrorBoundary key={`artifacts:${route.projectId ?? ""}`}>
            <Suspense fallback={<div className="view" />}>
              <Artifacts
                projectId={route.projectId}
                threads={state.threads}
                projects={state.projects}
                online={state.status === "open"}
                onOpenThread={(id) => go({ name: "thread", threadId: id })}
              />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <PullRequests threads={state.threads} onOpenThread={openThread} />
        )}
        {!botView && route.name !== "planner" && (
          <>
            <div className="tfade" />
            {bottom && <div className="bfade" />}
            <div className="mtop" id="top">
              {topBar}
            </div>
          </>
        )}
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
            bots={state.bots}
            allThreads={state.threads}
            planner={state.planner}
            projects={state.projects}
            pop={tabPop}
            onPickProject={(id) => {
              pickProject(id);
              go({ name: "project", projectId: id });
            }}
            onNewProject={() => {
              setTabPop(null);
              setCreatingProject(true);
            }}
            onOpenBot={(botId) => go({ name: "bot", botId })}
            onOpenBots={() => go({ name: "bots" })}
            onOpenPlanner={(view) =>
              go(view === "agenda" ? { name: "planner", view } : { name: "planner" })
            }
            onOpenThread={(id) => go({ name: "thread", threadId: id })}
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
        {(threadMenu || threadMenuOut) && thread && (
          <div
            ref={threadMenuRef}
            style={
              screen.roomy && threadMenuLeft !== undefined ? { left: threadMenuLeft } : undefined
            }
            className={`pmenu tmn${screen.roomy ? " tml" : ""}${threadMenu ? "" : " out"}${threadPage.from === undefined ? "" : ` still tsw ${threadPage.page === "move" ? "fw" : "bk"}`}`}
            role="menu"
            aria-label={threadPage.page === "move" ? tr("moveProject") : tr("threadActions")}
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
                  <span className="nm">{tr("moveTo")}</span>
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
        {route.name === "project" &&
          routeProject &&
          !routeProject.locked &&
          notebook === routeProject.id && (
            <Suspense fallback={null}>
              <Notebook
                projectId={routeProject.id}
                onClose={() => setNotebook(undefined)}
                onOpen={(id, itemId) => {
                  setNotebook(undefined);
                  focusItem(id, itemId);
                  openThread(id);
                }}
              />
            </Suspense>
          )}
        {route.name === "project" && routeProject && !routeProject.locked && projectMenuSeen && (
          <Suspense fallback={null}>
            <ProjectMenu
              // Not the page's own key: both are children of the same section.
              key={`menu:${routeProject.id}`}
              project={routeProject}
              open={projectMenu}
              anchor={projectName}
              unread={state.threads.some(
                (t) => t.projectId === routeProject.id && !t.bot && t.unread,
              )}
              onClose={() => setProjectMenu(false)}
              onRename={() => setRenamingProject(true)}
              onSettings={() => setProjectSetup(true)}
              onNotebook={() => setNotebook(routeProject.id)}
              onLock={() => lockOne(routeProject)}
              onRemove={() => askRemoveProject(routeProject.id)}
            />
          </Suspense>
        )}
        {route.name === "home" && !screen.wide && (
          <TabBar
            state={listed}
            unreadBots={unreadBots}
            plannerNeeds={plannerNow.needs}
            pop={tabPop}
            onPop={setTabPop}
          />
        )}
        {split && routeProject && (
          <aside
            className="rpan"
            id="rpan"
            aria-label={tr("projectThreads")}
            aria-hidden={!pane.open}
            inert={!pane.open}
          >
            {paneThread ? (
              <div className="pin" key={paneThread.id}>
                <div className="phd crumb">
                  <button className="cr press" onClick={() => setPane({ open: true })}>
                    {tr("chatThreads")}
                  </button>
                  <span className="csep" aria-hidden>
                    ›
                  </span>
                  <span className="cur">{paneThread.title}</span>
                  <span className="sp" />
                  <button
                    className="ib press"
                    aria-label={tr("threadFullscreen")}
                    onClick={() => go({ name: "thread", threadId: paneThread.id })}
                  >
                    <I n="ext" s={17} />
                  </button>
                  <button
                    className="ib press"
                    aria-label={tr("closePanel")}
                    onClick={() => setPane({ open: false })}
                  >
                    <I n="x" s={18} />
                  </button>
                </div>
                {route.name !== "settings" && (
                  <ThreadView
                    thread={paneThread}
                    agents={state.agents}
                    threads={state.threads}
                    onOpenThread={openThread}
                  />
                )}
                <div className="pbt">
                  {composerFor(paneThread, tr("steerThread"), tr("steerThread"))}
                </div>
              </div>
            ) : (
              renderOverview(routeProject, { onClose: () => setPane({ open: false }) })
            )}
          </aside>
        )}
        <div className="veil" id="veil" onClick={() => setDrawer(false)} />
      </section>
      {share && offer && state.ready && state.status === "open" && !appLock.locked() && (
        <LazyOverlay
          open
          retry={NativeInbox.retry}
          resetKey={offer.id}
          onClose={() => {
            share.cancel(offer.id);
            openDraft(undefined);
          }}
        >
          <NativeInbox
            key={offer.id}
            offer={offer}
            share={share}
            projects={codeProjects}
            agents={state.agents}
            threads={state.threads}
            initial={project?.id}
            onClose={() => openDraft(undefined)}
            onDone={(draft) => {
              openDraft(undefined);
              start(false);
              go(draft.threadId ? { name: "thread", threadId: draft.threadId } : { name: "home" });
              pickProject(draft.projectId);
              stage(draft);
            }}
          />
        </LazyOverlay>
      )}
      {intro && (
        <LazyOverlay
          open
          retry={GettingStarted.retry}
          resetKey="intro"
          onClose={() => start(false)}
        >
          <GettingStarted
            projects={codeProjects}
            agents={state.agents}
            onClose={() => start(false)}
            onAgents={() => {
              start(false);
              openAgents();
            }}
            onNewProject={() => {
              start(false);
              setCreatingProject(true);
            }}
          />
        </LazyOverlay>
      )}
      {thread?.workspace && !thread.archived && (
        <LazyOverlay
          open={reviewing}
          retry={ReviewPanel.retry}
          resetKey={`review:${thread.id}:${reviewing ? 1 : 0}`}
          onClose={() => setReviewOpen(false)}
        >
          <ReviewPanel
            key={`${thread.id}:${wakes}`}
            open={reviewing}
            thread={thread}
            review={state.reviews[thread.id]}
            initialView={thread.id === restored?.thread ? reviewOnWake.current : undefined}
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
      {handoff && changingTo && (
        <Suspense fallback={null}>
          <Handoff
            key={handoff.key}
            thread={changingTo}
            proposal={handoff}
            agents={state.agents}
            servers={state.mcpServers}
            onClose={() => setHandoff(undefined)}
          />
        </Suspense>
      )}
      {delivery && deliveryAvailable && (
        <Suspense fallback={null}>
          <DeliveryDesk
            selection={delivery}
            projects={codeProjects}
            threads={state.threads}
            onClose={() => setDelivery(undefined)}
          />
        </Suspense>
      )}
      {missionDesk && showMissions && (
        <Suspense fallback={null}>
          <MissionDesk
            selection={missionDesk}
            key={missionDesk.projectId}
            onClose={() => setMissionDesk(undefined)}
            onOpen={(id, itemId) => {
              setMissionDesk(undefined);
              if (itemId) focusItem(id, itemId);
              openThread(id);
            }}
          />
        </Suspense>
      )}
      {exportCopy && exporting && (
        <Suspense fallback={null}>
          <ShareCheck
            key={exportCopy.thread.id}
            source={[exportCopy.source]}
            dest="Fichier Markdown sur cet appareil. Si la copie change, son nom devient discussion.md."
            label={tr("downloadMarkdown")}
            onClose={() => setExportCopy(undefined)}
            onConfirm={(copies) => {
              const t = exportCopy.thread;
              const live = connection.getState();
              if (
                live.threads.some((row) => row.id === t.id && row.projectId === t.projectId) &&
                live.projects.some((p) => p.id === t.projectId && !p.locked)
              ) {
                downloadMarkdown(
                  copies[0] === exportCopy.source ? exportFileName(t.title) : "discussion.md",
                  copies[0]!,
                );
              }
              setExportCopy(undefined);
            }}
          />
        </Suspense>
      )}
      {thread && recovery === thread.id && (
        <Suspense fallback={null}>
          <RestoreSheet thread={thread} onClose={() => setRecovery(undefined)} />
        </Suspense>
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
              projectId={
                startProject({
                  projects: state.projects,
                  projectOrder: state.projectOrder,
                  looseHome: false,
                  pickedProjectId,
                })?.id
              }
              mcpServers={state.mcpServers}
              mcpSecretsError={state.mcpSecretsError}
              hermes={state.hermes}
              onPickProject={pickProject}
              onFirstSteps={() => start(true)}
            />
          </Suspense>
        </ErrorBoundary>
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
          {tr("reconnecting")}
        </div>
      )}
      <Sheet open={usageOpen} onClose={() => setUsageOpen(false)} title={tr("usage")} tall>
        <div className="sbody">
          {usageOpen && (
            <Suspense fallback={null}>
              <QuotaList agents={state.agents} first={homeAgentId} />
            </Suspense>
          )}
        </div>
      </Sheet>
      <AppLock threads={state.threads} hasPin={state.lockPin} ready={state.ready} />
      {/* The server saves nothing meanwhile: said on every page too, under no other notice. */}
      {state.status !== "closed" && state.storageError && (
        <div className="offp glass unsaved" role="alert">
          {state.storageError}
        </div>
      )}
      {state.status !== "closed" && !state.storageError && state.memoryNotice && (
        <div className="offp glass unsaved" role="status">
          {state.memoryNotice}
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
          {tr("close")}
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
  const keys = useKeymap();
  const worst = tightest(quotas.find((q) => q.agentId === props.agentId));
  const name = props.agents.find((a) => a.id === props.agentId)?.name;
  if (!worst && !props.onLock) return <TopRight />;
  return (
    <UpdCap>
      {worst && (
        <button
          aria-label={tr("usageOf", name ?? tr("agent"), Math.round(worst.usedPercent))}
          onClick={props.onUsage}
        >
          <Ring percent={worst.usedPercent} />
        </button>
      )}
      {props.onLock && (
        <button
          aria-label={tr("lockApp")}
          title={titleKey(tr("lockApp"), keys.lock)}
          aria-keyshortcuts={ariaKey(keys.lock)}
          onClick={props.onLock}
        >
          <I n="lock" s={20} />
        </button>
      )}
    </UpdCap>
  );
}

function useRenameField(
  initial: string,
  onCommit: (save: boolean, value: string) => void,
  stopPropagation = false,
) {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    onCommit(save, field.current?.value ?? initial);
  };
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  return {
    finish,
    inputProps: {
      ref: field,
      defaultValue: initial,
      autoComplete: "off" as const,
      spellCheck: false,
      enterKeyHint: "done" as const,
      onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
        const does = renameKey({ key: e.key, isComposing: e.nativeEvent.isComposing });
        if (!does) return;
        e.preventDefault();
        if (stopPropagation) e.stopPropagation();
        finish(does === "save");
      },
      onBlur: () => finish(true),
    },
  };
}

/** The project's name, become a field in the header: Enter or leaving it saves, Esc cancels. */
function ProjectRename({ project, onDone }: { project: Project; onDone: () => void }) {
  const { finish, inputProps } = useRenameField(
    project.name,
    (save, raw) => {
      const clean = raw.replace(/\s+/g, " ").trim();
      if (save && clean && clean !== project.name) {
        connection.send({ type: "project.rename", projectId: project.id, name: clean });
      }
      onDone();
    },
    true,
  );
  return (
    <label className={`phb ren${project.color ? ` pc-${project.color}` : ""}`}>
      <span className="phi">
        <ProjectIcon project={project} size={18} />
      </span>
      <input {...inputProps} aria-label={tr("projectName")} maxLength={120} />
      <button
        type="button"
        className="phok"
        aria-label={tr("saveName")}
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
  const { inputProps } = useRenameField(initial, onDone);
  return (
    <label className="ttl glass ren">
      <input id="tren" {...inputProps} aria-label={label} maxLength={200} />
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
        <Sheet open={open} onClose={onClose} label={tr("loadError")}>
          <div className="cfw" role="alertdialog" aria-label={tr("loadError")}>
            <div className="grab" />
            <h3>{tr("loadError")}</h3>
            <span className="ppill">
              {FETCH_FAILED.test(error.message) ? tr("loadWhy") : error.message}
            </span>
            <div className="cfa">
              {retried.current ? (
                <button type="button" className="b2 ink press" onClick={() => location.reload()}>
                  {tr("reload")}
                </button>
              ) : (
                <button type="button" className="b2 ink press" onClick={again}>
                  {tr("retry")}
                </button>
              )}
              <button type="button" className="b2 soft press" onClick={onClose}>
                {tr("close")}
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
