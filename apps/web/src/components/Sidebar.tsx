import { ariaKey, titleKey, useKeymap } from "../access/keys.ts";
import { useFocusScope } from "../access/focus.ts";
import { orderProjects, type Project, type Thread } from "@moonagentic/protocol";
import { inbox } from "../decisions.ts";
import {
  useSyncExternalStore,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { focusItem } from "../focus.ts";
import { connection, type State } from "../connection.ts";
import { isDiscussionsProject } from "../default-models.ts";
import { prBoard } from "../pr-board.ts";
import { readPref, writePref } from "../prefs.ts";
import { waitingCountsByProject } from "../project-threads.ts";
import { RECENT } from "../recent.ts";
import { childrenOf as membersOf, conversationsByProject, lineStatus } from "../sidebar-tree.ts";
import { I } from "../v2/I.tsx";
import { usePullToSearch } from "../v2/pull-search.ts";
import { useThreadRowMenu } from "../v2/ThreadRowMenu.tsx";
import { BotsNavIcon } from "../bots/icons.tsx";
import { unreadBotsLabel } from "../bots/model.ts";
import { PlannerNavIcon } from "../planner/icons.tsx";
import { plannerWaitsLabel } from "../planner/model.ts";
import { Wordmark } from "./MoonMark.tsx";
import { ProjectIcon } from "./ProjectIcon.tsx";
import { fuzzyMatch, recentMatches, type QuickAction } from "../quick-actions.ts";

import { useMessageSearch } from "../use-message-search.ts";
const MAX_FOUND = 12;
const DRAG_THRESHOLD_PX = 5;

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);
const sameIdSet = (a: readonly string[], b: readonly string[]) => {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((id) => set.has(id));
};

export function Sidebar(props: {
  /** Only what the menu reads: unrelated updates (quotas, messages, reviews) never redraw it. */
  state: Pick<State, "status" | "projects" | "projectOrder" | "threads">;
  /** Threads currently being archived or reopened, for immediate row feedback. */
  archiving?: Readonly<Record<string, boolean>>;
  /** Visible bots with unread messages. */
  unreadBots: number;
  /** The Planner's tasks that wait for the user. */
  plannerWaits: number;
  activeThreadId: string | undefined;
  /** The project whose page is shown. */
  activeProjectId: string | undefined;
  /** The page of the menu that is shown. */
  page: "projects" | "bots" | "planner" | "artifacts" | "prs" | undefined;
  /** The search replaces the menu while it is open (Ctrl K opens it too). */
  searching: boolean;
  onSearching: (on: boolean) => void;
  /** What the search offers besides the conversations. */
  onListActions: () => QuickAction[];
  onOpenProjects: () => void;
  onOpenBots: () => void;
  onOpenDecisions: () => void;
  onOpenPlanner: () => void;
  onOpenArtifacts: () => void;
  onOpenPrs: () => void;
  onNewThread: () => void;
  onNewProject: () => void;
  onPickProject: (id: string) => void;
  onOpenThread: (id: string, itemId?: string) => void;
  onTogglePin: (id: string, pinned: boolean) => void;
  onSetArchived: (id: string, archived: boolean) => void;
  /** Asks before deleting the thread. */
  onDeleteThread: (thread: Thread) => void;
  onRenameThread: (thread: Thread) => void;
  onOpenSettings: () => void;
}) {
  const unreadDecisions = useSyncExternalStore(inbox.subscribe, inbox.get).filter(
    (r) => r.active && r.unread > 0,
  ).length;
  const { state } = props;
  const [projectsOpen, setProjectsOpen] = useState(() => readPref("projectsOpen") !== "false");
  // Lists cut to their latest lines until asked, and the resolved ones folded away.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const keys = useKeymap();
  const drawerTop = useRef<HTMLDivElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const projectList = useRef<HTMLDivElement>(null);
  const onSearching = props.onSearching;
  const openSearch = useCallback(() => onSearching(true), [onSearching]);
  const toggle = (key: string) => {
    const next = new Set(unfolded);
    if (!next.delete(key)) next.add(key);
    setUnfolded(next);
  };

  // The menu of a line: a right click, or a finger held on it.
  const { bind, menu: rowMenu } = useThreadRowMenu(state.threads, props);

  const prs = useMemo(() => prBoard(state.threads), [state.threads]);
  const derived = useMemo(() => {
    const live = state.threads.filter((t) => !t.archived);
    const members = membersOf(live);
    const waitingByProject = waitingCountsByProject(live);
    // A review counts once, its reviewers behind it.
    const lines = [...conversationsByProject(live).values()]
      .flat()
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const discussions = state.projects.find(isDiscussionsProject);
    const allCode = state.projects.filter((p) => p.id !== discussions?.id);
    // An archived project is folded away under « Archivés », its threads out of the lists.
    const codeProjects = orderProjects(
      allCode.filter((p) => !p.archived),
      state.projectOrder,
    );
    const archived = allCode.filter((p) => p.archived);
    const locked = new Set(state.projects.filter((p) => p.locked || p.archived).map((p) => p.id));
    const shown = lines.filter((t) => !locked.has(t.projectId));
    const pinned = shown.filter((t) => t.pinned);
    // A project's conversations with a branch of their own are on its page (« Fils »), not
    // here: « Récents » keeps the others.
    const inCodeProject = new Set(codeProjects.map((p) => p.id));
    const recent = shown.filter(
      (t) => !t.pinned && !(t.workspace && inCodeProject.has(t.projectId)),
    );
    // A resolved review counts once too; those of a project are listed on its page.
    const resolvedLeads = new Set(state.threads.filter((t) => t.archived).map((t) => t.id));
    const resolved = state.threads
      .filter(
        (t) =>
          t.archived &&
          !(t.parentId && resolvedLeads.has(t.parentId)) &&
          (!inCodeProject.has(t.projectId) || !t.workspace) &&
          !locked.has(t.projectId),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return { members, waitingByProject, codeProjects, archived, pinned, recent, resolved };
  }, [state.threads, state.projects, state.projectOrder]);
  const { members, waitingByProject, codeProjects, archived, pinned, recent, resolved } = derived;

  // Drag-and-drop & keyboard project ordering with optimistic echo suppression.
  const savedProjectIds = useMemo(() => codeProjects.map((p) => p.id), [codeProjects]);
  const [moving, setMoving] = useState<{ id: string; ids: string[]; dy: number } | null>(null);
  const [sentOrder, setSentOrder] = useState<string[] | null>(null);
  const pendingOrder = useRef(0);
  const seenOrder = useRef({ projects: state.projects, order: state.projectOrder });
  const unlistenDrag = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const suppressTimer = useRef<number | undefined>(undefined);
  const [focusGripId, setFocusGripId] = useState<string | null>(null);

  useEffect(() => {
    if (
      seenOrder.current.projects === state.projects &&
      seenOrder.current.order === state.projectOrder
    ) {
      return;
    }
    seenOrder.current = { projects: state.projects, order: state.projectOrder };
    if (!sentOrder) return;
    if (
      !sameIdSet(savedProjectIds, sentOrder) ||
      sameIds(savedProjectIds, sentOrder) ||
      pendingOrder.current <= 1
    ) {
      pendingOrder.current = 0;
      setSentOrder(null);
      return;
    }
    pendingOrder.current -= 1;
  }, [state.projects, state.projectOrder, savedProjectIds, sentOrder]);

  useEffect(
    () => () => {
      unlistenDrag.current?.();
      clearTimeout(suppressTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!projectsOpen) unlistenDrag.current?.();
  }, [projectsOpen]);

  useEffect(() => {
    if (!focusGripId) return;
    projectList.current
      ?.querySelector<HTMLElement>(`[data-project-grip="${CSS.escape(focusGripId)}"]`)
      ?.focus();
    setFocusGripId(null);
  }, [focusGripId]);

  const shownProjects = useMemo(() => {
    const activeIds = moving?.ids ?? sentOrder ?? savedProjectIds;
    if (activeIds === savedProjectIds) return codeProjects;
    const byId = new Map(codeProjects.map((p) => [p.id, p]));
    const seen = new Set<string>();
    const out: Project[] = [];
    for (const id of activeIds) {
      const p = byId.get(id);
      if (!p || seen.has(id)) continue;
      seen.add(id);
      out.push(p);
    }
    for (const p of codeProjects) {
      if (!seen.has(p.id)) out.push(p);
    }
    return out;
  }, [moving, sentOrder, savedProjectIds, codeProjects]);

  const reorderProjects = (next: string[]) => {
    if (!connection.send({ type: "project.reorder", order: next })) {
      connection.notify("Pas de connexion au serveur MoonAgentic.");
      return;
    }
    pendingOrder.current += 1;
    setSentOrder(next);
  };

  const startProjectDrag = (event: React.PointerEvent, projectId: string, immediate: boolean) => {
    if (event.button !== 0 || shownProjects.length < 2) return;
    // On touch screens, vertical scroll belongs to the sidebar; drag starts from the grip handle.
    if (!immediate && event.pointerType === "touch") return;
    if (immediate) {
      event.stopPropagation();
      event.preventDefault();
    }
    unlistenDrag.current?.();
    const startIds = shownProjects.map((p) => p.id);
    let current = startIds;
    let dragging = immediate;
    const startX = event.clientX;
    const startY = event.clientY;
    const rowEl = projectList.current?.querySelector<HTMLElement>(
      `[data-project-id="${CSS.escape(projectId)}"]`,
    );
    const rowRect = rowEl?.getBoundingClientRect();
    const pointerOffsetY = rowRect ? startY - rowRect.top : 0;
    const rowHeight = rowRect?.height ?? 34;

    if (immediate) {
      document.documentElement.classList.add("pj-dragging");
      setMoving({ id: projectId, ids: current, dy: 0 });
    }

    const move = (e: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD_PX) return;
        dragging = true;
        document.documentElement.classList.add("pj-dragging");
      }
      const listEl = projectList.current;
      if (!listEl) return;
      const listRect = listEl.getBoundingClientRect();
      const rows = [...listEl.querySelectorAll<HTMLElement>(".pjr")];
      const from = current.indexOf(projectId);
      if (from < 0 || !rows.length) return;
      let to = from;
      rows.forEach((r, i) => {
        const middle = listRect.top + r.offsetTop + r.offsetHeight / 2;
        if (i < from && e.clientY < middle && to === from) to = i;
        if (i > from && e.clientY > middle) to = i;
      });
      if (to !== from) {
        const next = current.filter((id) => id !== projectId);
        next.splice(to, 0, projectId);
        current = next;
      }
      const targetRow = rows[to];
      const naturalTop = targetRow ? listRect.top + targetRow.offsetTop : listRect.top;
      const minTop = listRect.top - 4;
      const maxTop = Math.max(minTop, listRect.bottom - rowHeight + 4);
      const clampedTop = Math.min(maxTop, Math.max(minTop, e.clientY - pointerOffsetY));
      setMoving({ id: projectId, ids: current, dy: clampedTop - naturalTop });
    };

    const armClickSuppress = () => {
      suppressClick.current = true;
      clearTimeout(suppressTimer.current);
      suppressTimer.current = window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
    };

    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", cancel);
      document.documentElement.classList.remove("pj-dragging");
      unlistenDrag.current = null;
    };

    const drop = () => {
      stop();
      if (!dragging) return;
      armClickSuppress();
      if (!sameIds(current, startIds)) reorderProjects(current);
      setMoving(null);
    };

    const cancel = () => {
      stop();
      if (!dragging) return;
      armClickSuppress();
      setMoving(null);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      cancel();
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", cancel);
    unlistenDrag.current = cancel;
  };

  const nudgeProject = (event: React.KeyboardEvent, projectId: string, fromGrip: boolean) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    if (!fromGrip && !event.altKey) return;
    if (shownProjects.length < 2) return;
    event.preventDefault();
    const ids = shownProjects.map((p) => p.id);
    const from = ids.indexOf(projectId);
    const to = from + (event.key === "ArrowUp" ? -1 : 1);
    if (from < 0 || to < 0 || to >= ids.length) return;
    const next = ids.filter((id) => id !== projectId);
    next.splice(to, 0, projectId);
    if (fromGrip) setFocusGripId(projectId);
    reorderProjects(next);
  };

  const cut = (key: string, list: Thread[]) => {
    const all = unfolded.has(key);
    // The open conversation stays in sight, even far down the list.
    const head = list.filter((t, i) => i < RECENT || t.id === props.activeThreadId);
    return { rows: all ? list : head, more: list.length - head.length, all };
  };
  const row = (t: Thread) => {
    const busy = !!props.archiving && Object.hasOwn(props.archiving, t.id);
    return (
      <button
        key={t.id}
        className={`rc${t.id === props.activeThreadId ? " on" : ""}${t.unread ? " unread" : ""}${busy ? " busy" : ""}`}
        aria-current={t.id === props.activeThreadId ? "page" : undefined}
        aria-busy={busy || undefined}
        onClick={() => props.onOpenThread(t.id)}
        {...bind(t)}
      >
        <span className="nm">{t.title}</span>
        {lineStatus(t, members.get(t.id)) === "waiting" && (
          <i className="ud" role="img" aria-label="Attend ta réponse" />
        )}
        {t.unread && <i className="nr" role="img" aria-label="Non lu" />}
      </button>
    );
  };
  const more = (key: string, n: number, all: boolean) =>
    (n > 0 || all) && (
      <button className="rc more" aria-expanded={all} onClick={() => toggle(key)}>
        <span className="nm">{all ? "Voir moins" : `Voir plus (${n})`}</span>
      </button>
    );
  const section = (key: string, title: string, list: Thread[]) => {
    if (!list.length) return null;
    const { rows, more: n, all } = cut(key, list);
    return (
      <>
        <div className="dsec">{title}</div>
        {rows.map(row)}
        {more(key, n, all)}
      </>
    );
  };

  usePullToSearch(drawerTop, searchButton, openSearch, !props.searching);

  if (props.searching)
    return (
      <DrawerSearch
        state={state}
        actions={props.onListActions()}
        onClose={() => props.onSearching(false)}
        onOpenThread={props.onOpenThread}
        onPickProject={props.onPickProject}
      />
    );

  const resolvedOpen = unfolded.has("resolved");
  return (
    <>
      {rowMenu}
      <div className="dtop" ref={drawerTop}>
        <Wordmark />
        <button
          ref={searchButton}
          className="gb glass srch"
          aria-label="Rechercher"
          title={titleKey("Rechercher", keys.search)}
          aria-keyshortcuts={ariaKey(keys.search)}
          onClick={() => props.onSearching(true)}
        >
          <svg className="pr" viewBox="0 0 44 44" aria-hidden="true">
            <circle
              cx="22"
              cy="22"
              r="20.5"
              pathLength="1"
              strokeDasharray="1"
              strokeDashoffset="1"
            />
          </svg>
          <I n="search" s={20} />
          <span className="lb">Rechercher</span>
        </button>
      </div>
      <div className="dscroll">
        <nav className="nav" aria-label="Pages">
          {/* « Projets », and a project made from its « + », seen as the pointer comes. */}
          <div className="nip">
            <button
              className={`ni press${props.page === "projects" ? " on" : ""}`}
              aria-current={props.page === "projects" ? "page" : undefined}
              onClick={props.onOpenProjects}
            >
              <I n="folder" />
              <span>Projets</span>
            </button>
            <button
              className="niadd press"
              aria-label="Nouveau projet"
              title="Nouveau projet"
              onClick={props.onNewProject}
            >
              <I n="plus" s={18} />
            </button>
          </div>
          {/* The bots made in MoonAgentic: visible ones with unread messages are counted. */}
          <button
            className={`ni press${props.page === "bots" ? " on" : ""}`}
            aria-current={props.page === "bots" ? "page" : undefined}
            onClick={props.onOpenBots}
          >
            <BotsNavIcon />
            <span>Bots</span>
            <span className="sp" />
            {props.unreadBots > 0 && (
              <span className="cnt w" role="img" aria-label={unreadBotsLabel(props.unreadBots)}>
                {props.unreadBots}
              </span>
            )}
          </button>
          <button className="ni press" onClick={props.onOpenDecisions}>
            <I n="bell" s={18} />
            <span>Décisions</span>
            <span className="sp" />
            {unreadDecisions > 0 && (
              <span className="cnt w" aria-label={unreadDecisions + " à relire"}>
                {unreadDecisions}
              </span>
            )}
          </button>
          {/* The Planner: counted, what of today waits for him. */}
          <button
            className={`ni press${props.page === "planner" ? " on" : ""}`}
            aria-current={props.page === "planner" ? "page" : undefined}
            onClick={props.onOpenPlanner}
          >
            <PlannerNavIcon />
            <span>Planner</span>
            <span className="sp" />
            {props.plannerWaits > 0 && (
              <span className="cnt w" role="img" aria-label={plannerWaitsLabel(props.plannerWaits)}>
                {props.plannerWaits}
              </span>
            )}
          </button>
          <button
            className={`ni press${props.page === "artifacts" ? " on" : ""}`}
            aria-current={props.page === "artifacts" ? "page" : undefined}
            onClick={props.onOpenArtifacts}
          >
            <I n="image" />
            <span>Artefacts</span>
          </button>
          <button
            className={`ni press${props.page === "prs" ? " on" : ""}`}
            aria-current={props.page === "prs" ? "page" : undefined}
            onClick={props.onOpenPrs}
          >
            <I n="merge" />
            <span>Pull requests</span>
            <span className="sp" />
            {(prs.red > 0 || prs.green > 0) && (
              <span
                className="prc"
                role="img"
                aria-label={`${prs.red} en échec, ${prs.green} à fusionner`}
              >
                {prs.red > 0 && <i className="r">{prs.red}</i>}
                {prs.green > 0 && <i className="g">{prs.green}</i>}
              </span>
            )}
          </button>
        </nav>
        <button
          className="dsec"
          aria-expanded={projectsOpen}
          onClick={() => {
            setProjectsOpen(!projectsOpen);
            writePref("projectsOpen", String(!projectsOpen));
          }}
        >
          Projets
          <I n="down" s={14} />
        </button>
        <div className={`coll${projectsOpen ? "" : " shut"}${moving ? " dragging" : ""}`}>
          <div>
            <div className={`pj-list${moving ? " dragging" : ""}`} ref={projectList}>
              {shownProjects.map((p, i) => (
                <ProjectRow
                  key={p.id}
                  project={p}
                  on={p.id === props.activeProjectId}
                  waiting={p.locked ? 0 : (waitingByProject.get(p.id) ?? 0)}
                  shut={!projectsOpen}
                  onPick={() => {
                    if (suppressClick.current) {
                      suppressClick.current = false;
                      return;
                    }
                    props.onPickProject(p.id);
                  }}
                  reorder={
                    shownProjects.length > 1
                      ? {
                          index: i,
                          total: shownProjects.length,
                          dragging: moving?.id === p.id,
                          dy: moving?.id === p.id ? moving.dy : 0,
                          onRowPointerDown: (e) => startProjectDrag(e, p.id, false),
                          onGripPointerDown: (e) => startProjectDrag(e, p.id, true),
                          onRowKeyDown: (e) => nudgeProject(e, p.id, false),
                          onGripKeyDown: (e) => nudgeProject(e, p.id, true),
                        }
                      : undefined
                  }
                />
              ))}
            </div>
            {archived.length > 0 && (
              <button
                className="pj press add parc"
                aria-expanded={unfolded.has("archived")}
                tabIndex={projectsOpen ? undefined : -1}
                onClick={() => toggle("archived")}
              >
                <I n="folder" />
                <span className="nm">Archivés</span>
                <span className="cnt">{archived.length}</span>
                <I n={unfolded.has("archived") ? "down" : "right"} s={14} />
              </button>
            )}
            {unfolded.has("archived") &&
              archived.map((p) => (
                <ProjectRow
                  key={p.id}
                  project={p}
                  on={p.id === props.activeProjectId}
                  waiting={0}
                  shut={!projectsOpen}
                  onPick={() => props.onPickProject(p.id)}
                />
              ))}
          </div>
        </div>
        {section("pinned", "Épinglés", pinned)}
        {(recent.length > 0 || resolved.length > 0) && <div className="dsec">Récents</div>}
        {(() => {
          const { rows, more: n, all } = cut("recent", recent);
          return (
            <>
              {rows.map(row)}
              {more("recent", n, all)}
            </>
          );
        })()}
        {resolved.length > 0 && (
          <button
            className="rc more"
            aria-expanded={resolvedOpen}
            onClick={() => toggle("resolved")}
          >
            <span className="nm">Résolus ({resolved.length})</span>
          </button>
        )}
        {resolvedOpen && resolved.map(row)}
      </div>
      <div className="dfoot">
        <button className="me press" aria-label="Réglages" onClick={props.onOpenSettings}>
          <I n="gear" />
        </button>
        <span className="sp" />
        <button className="newd press" onClick={props.onNewThread}>
          <I n="plus" s={20} />
          Nouvelle discussion
        </button>
      </div>
    </>
  );
}

function ProjectRow(props: {
  project: Project;
  on: boolean;
  waiting: number;
  shut: boolean;
  onPick: () => void;
  reorder?: {
    index: number;
    total: number;
    dragging: boolean;
    dy: number;
    onRowPointerDown: (e: React.PointerEvent) => void;
    onGripPointerDown: (e: React.PointerEvent) => void;
    onRowKeyDown: (e: React.KeyboardEvent) => void;
    onGripKeyDown: (e: React.KeyboardEvent) => void;
  };
}) {
  const p = props.project;
  const r = props.reorder;
  const button = (
    <button
      className={`pj press${props.on ? " on" : ""}`}
      aria-current={props.on ? "page" : undefined}
      title={p.path}
      draggable={false}
      tabIndex={props.shut ? -1 : undefined}
      onPointerDown={r?.onRowPointerDown}
      onKeyDown={r?.onRowKeyDown}
      onClick={props.onPick}
    >
      <ProjectIcon project={p} size={22} />
      <span className="nm">{p.name}</span>
      {p.locked && (
        <span className="lk" role="img" aria-label="Verrouillé">
          <I n="lock" s={16} />
        </span>
      )}
      {props.waiting > 0 && (
        <span className="cnt w" aria-label={`${props.waiting} en attente`}>
          {props.waiting}
        </span>
      )}
    </button>
  );
  if (!r) return button;
  return (
    <div
      className={`pjr${props.on ? " on" : ""}${r.dragging ? " drag" : ""}`}
      data-project-id={p.id}
      style={r.dragging && r.dy ? { transform: `translateY(${r.dy}px)` } : undefined}
    >
      {button}
      <button
        type="button"
        className="pj-grip"
        data-project-grip={p.id}
        tabIndex={props.shut ? -1 : undefined}
        aria-label={`Déplacer ${p.name}, rang ${r.index + 1} sur ${r.total}. Flèches haut et bas pour le déplacer.`}
        onPointerDown={r.onGripPointerDown}
        onKeyDown={r.onGripKeyDown}
      >
        <I n="grip" s={15} />
      </button>
    </div>
  );
}

/** The search, in place of the menu: conversations, projects, actions, and every message. */
const SearchViews = lazy(() =>
  import("../reading/SearchViews.tsx").then((m) => ({ default: m.SearchViews })),
);
const ResumeReading = lazy(() =>
  import("../reading/ResumeReading.tsx").then((m) => ({ default: m.ResumeReading })),
);
function DrawerSearch(props: {
  state: Pick<State, "status" | "projects" | "threads">;
  actions: QuickAction[];
  onClose: () => void;
  onOpenThread: (id: string, itemId?: string) => void;
  onPickProject: (id: string) => void;
}) {
  const { state } = props;
  const [views, showViews] = useState(false);
  const [relays, showRelays] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const { q, online, tooLong, messageQuery, failed, hits, pending, retry, indexing } =
    useMessageSearch(query);
  const projectName = (id: string) => state.projects.find((p) => p.id === id)?.name ?? "";
  const threadTitle = (id: string) => state.threads.find((t) => t.id === id)?.title ?? "";
  const threads = q
    ? recentMatches(state.threads, q, MAX_FOUND)
    : state.threads
        .filter((t) => !t.archived && !t.parentId)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 8);
  const entries: {
    key: string;
    group: string;
    label: string;
    detail?: string;
    icon: React.ReactNode;
    run: () => void;
  }[] = [
    ...threads.map((t) => ({
      key: `thread:${t.id}`,
      group: q ? "Discussions" : "Récents",
      label: t.title,
      detail: t.archived ? `${projectName(t.projectId)} · Résolu` : projectName(t.projectId),
      icon: <I n={t.pinned ? "star" : "bubble"} s={18} className="ic2" />,
      run: () => props.onOpenThread(t.id),
    })),
    ...state.projects
      .filter((p) => q && !isDiscussionsProject(p) && fuzzyMatch(q, p.name))
      .map((p) => ({
        key: `project:${p.id}`,
        group: "Projets",
        label: p.name,
        detail: p.path,
        icon: <I n="folder" s={18} className="ic2" />,
        run: () => props.onPickProject(p.id),
      })),
    ...props.actions
      .filter((a) => q && fuzzyMatch(q, a.label))
      .map((a, i) => ({
        key: `action:${i}`,
        group: "Actions",
        label: a.label,
        icon: <I n="right" s={18} className="ic2" />,
        run: a.run,
      })),
    ...(hits ?? []).map((h) => ({
      key: `hit:${h.threadId}:${h.itemId}`,
      group: "Messages",
      label: h.snippet,
      detail: `${h.kind === "user" ? "Toi" : "Agent"} · ${threadTitle(h.threadId)}`,
      icon: <I n="bubble" s={18} className="ic2" />,
      run: () => props.onOpenThread(h.threadId, h.itemId),
    })),
  ];
  const highlighted = Math.min(active, Math.max(0, entries.length - 1));
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>(`[data-index="${highlighted}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);
  const choose = (entry: (typeof entries)[number] | undefined) => {
    if (!entry) return;
    props.onClose();
    entry.run();
  };

  const root = useRef<HTMLDivElement>(null);
  useFocusScope(root, true, { fallback: "#drawer button.srch", initial: "input" });
  let group = "";
  return (
    <div
      ref={root}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !e.nativeEvent.isComposing &&
          !e.defaultPrevented &&
          !(e.target as HTMLElement).closest(".sheet,.ddm")
        ) {
          e.preventDefault();
          e.stopPropagation();
          props.onClose();
        }
      }}
      className="dsearch rise"
      role="dialog"
      aria-label="Recherche"
    >
      <div className="sfield">
        <label className="in glass">
          <I n="search" s={18} />
          <input
            autoFocus
            value={query}
            placeholder="Rechercher des discussions…"
            aria-label="Rechercher"
            role="combobox"
            aria-expanded
            aria-controls="ds-list"
            aria-activedescendant={entries.length ? `ds-${highlighted}` : undefined}
            autoComplete="off"
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive(entries.length ? (highlighted + 1) % entries.length : 0);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive(entries.length ? (highlighted - 1 + entries.length) % entries.length : 0);
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(entries[highlighted]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                props.onClose();
              }
            }}
          />
        </label>
        <button className="gb glass press" aria-label="Fermer la recherche" onClick={props.onClose}>
          <I n="x" s={18} />
        </button>
      </div>
      <div className="search-tools">
        <button className="press" onClick={() => showRelays(true)}>
          Reprendre une lecture
        </button>
        <button className="press" onClick={() => showViews(true)}>
          Vues filtrées
        </button>
        {views && (
          <Suspense fallback={null}>
            <SearchViews
              projects={state.projects}
              threads={state.threads}
              onClose={() => showViews(false)}
              onOpen={(id) => {
                props.onClose();
                props.onOpenThread(id);
              }}
            />
          </Suspense>
        )}
        {relays && (
          <Suspense fallback={null}>
            <ResumeReading
              onClose={() => showRelays(false)}
              onOpen={(id, itemId, section) => {
                focusItem(id, itemId, section);
                props.onClose();
                props.onOpenThread(id);
              }}
            />
          </Suspense>
        )}
      </div>
      {tooLong ? (
        <p className="nores" role="status">
          Pour chercher dans les messages, raccourcis la recherche à 200 caractères maximum.
        </p>
      ) : messageQuery && !online ? (
        <p className="nores" role="status">
          Hors ligne. La recherche dans les messages reprendra à la reconnexion.
        </p>
      ) : indexing ? (
        <div className="evt" role="status">
          Indexation en cours · résultats partiels{" "}
          <button type="button" className="press" onClick={retry}>
            Actualiser
          </button>
        </div>
      ) : failed ? (
        <div className="nores" role="status">
          La recherche dans les messages a échoué.{" "}
          <button type="button" className="press" onClick={retry}>
            Réessayer
          </button>
        </div>
      ) : null}
      <div className="dscroll" id="ds-list" role="listbox" ref={list}>
        {entries.length === 0 && !tooLong && !failed && !indexing && (!messageQuery || online) && (
          <div className="nores">
            {pending
              ? "Je cherche…"
              : q
                ? `Aucune discussion ne contient « ${q} ».`
                : "Aucune discussion."}
          </div>
        )}
        {entries.map((entry, i) => {
          const heading = entry.group !== group ? (group = entry.group) : null;
          return (
            <div key={entry.key} role="presentation">
              {heading && <div className="dsec">{heading}</div>}
              <button
                id={`ds-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === highlighted}
                className={`rc${i === highlighted && q ? " on" : ""}`}
                onMouseMove={() => i !== highlighted && setActive(i)}
                onClick={() => choose(entry)}
              >
                {entry.icon}
                <span className="nm">
                  {entry.label}
                  {entry.detail && <small>{entry.detail}</small>}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
