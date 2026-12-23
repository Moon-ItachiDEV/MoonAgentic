import { tr } from "../i18n/text.ts";
import type { Project } from "@moonagentic/protocol";
import { Suspense, useEffect } from "react";
import { BotsNavIcon } from "../bots/icons.tsx";
import { unreadBotsLabel } from "../bots/model.ts";
import { onDemand } from "../on-demand.tsx";
import { PlannerNavIcon } from "../planner/icons.tsx";
import { tabProjects } from "../project-pick.ts";
import { waitingCount } from "../project-threads.ts";
import type { State } from "../state.ts";
import { I } from "../v2/I.tsx";
import { useKeyboardOpen } from "../v2/keyboard.ts";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { ProjectIcon } from "./ProjectIcon.tsx";

export type TabPop = "projects" | "bots" | "planner" | null;
const POS = { projects: 1, bots: 2, planner: 3 } as const;
const LABEL = {
  get projects() {
    return tr("projects");
  },
  get bots() {
    return tr("bots");
  },
  get planner() {
    return tr("planner");
  },
} as const;

// The bots' list comes with their mascots and styles: fetched once the tabs are in sight, and
// retried on the next tap if the chunk could not be fetched once.
const loadBotsList = () => import("../bots/BotsTabList.tsx").then((m) => m.default);
const BotsTabList = onDemand(loadBotsList);
// The same for the Planner's lines of today, with the Planner's styles.
const loadPlannerList = () => import("../planner/PlannerTabList.tsx").then((m) => m.default);
const PlannerTabList = onDemand(loadPlannerList);

/** The phone's tabs on the home page: « Nouveau », then three lists that open above their tab. */
export function TabBar(props: {
  state: Pick<State, "threads" | "requests" | "projects">;
  /** Visible bots with unread messages: a dot on « Bots ». */
  unreadBots: number;
  /** A task of today waits for the user or failed: a dot on « Planner ». */
  plannerNeeds: boolean;
  pop: TabPop;
  onPop: (pop: TabPop) => void;
}) {
  const { pop } = props;
  // With the phone's keyboard up the tabs step aside (v2/keyboard.ts): they take no touch.
  const keyboard = useKeyboardOpen();
  const waiting = props.state.requests.length > 0;
  const { unreadBots } = props;
  useEffect(() => {
    void loadBotsList().catch(() => undefined);
    void loadPlannerList().catch(() => undefined);
  }, []);
  const tab = (id: Exclude<TabPop, null>, icon: React.ReactNode) => (
    <button
      className={pop === id ? "on pop" : undefined}
      aria-expanded={pop === id}
      aria-haspopup="menu"
      onClick={() => {
        if (id === "bots" && pop !== "bots") BotsTabList.retry();
        if (id === "planner" && pop !== "planner") PlannerTabList.retry();
        props.onPop(pop === id ? null : id);
      }}
    >
      <span className="bd">
        {icon}
        {id === "projects" && waiting && <i role="img" aria-label={tr("agentWaits")} />}
        {id === "bots" && unreadBots > 0 && (
          <i role="img" aria-label={unreadBotsLabel(unreadBots)} />
        )}
        {id === "planner" && props.plannerNeeds && <i role="img" aria-label={tr("taskWaits")} />}
      </span>
      {LABEL[id]}
    </button>
  );
  return (
    <nav className="tabbar" aria-label={tr("sections")} inert={keyboard}>
      <button
        className={pop ? undefined : "on"}
        aria-current={pop ? undefined : "page"}
        onClick={() => props.onPop(null)}
      >
        <span className="bd">
          <I n="tbubble" s={24} />
        </span>
        {tr("newTask")}
      </button>
      {tab("projects", <I n="stack" s={24} />)}
      {tab("bots", <BotsNavIcon s={24} />)}
      {tab("planner", <PlannerNavIcon s={24} />)}
    </nav>
  );
}

/** What a tab lists, above it. */
export function TabPopover(props: {
  state: Pick<State, "threads" | "requests" | "projects" | "projectOrder" | "status">;
  /** The bots and every thread, theirs included: the lists' threads leave the bots' out. */
  bots: State["bots"];
  allThreads: State["threads"];
  planner: State["planner"];
  projects: State["projects"];
  pop: Exclude<TabPop, null>;
  onPickProject: (id: string) => void;
  onNewProject: () => void;
  onOpenBot: (id: string) => void;
  onOpenBots: () => void;
  onOpenPlanner: (view?: "agenda") => void;
  onOpenThread: (id: string) => void;
}) {
  const { state, pop } = props;
  const projects = tabProjects(state.projects, state.projectOrder);
  const live = state.threads.filter((t) => !t.archived);
  return (
    <div
      key={pop}
      className="tpop"
      role="menu"
      aria-label={LABEL[pop]}
      style={{ "--tp": POS[pop] } as React.CSSProperties}
    >
      {pop === "projects" && (
        <>
          {projects.map((p: Project) => (
            <button
              key={p.id}
              className="pi2"
              role="menuitem"
              onClick={() => props.onPickProject(p.id)}
            >
              <ProjectIcon project={p} size={19} />
              <span className="nm">{p.name}</span>
              {p.locked ? (
                <I n="lock" s={15} className="lk" />
              ) : (
                waitingCount(live, p.id) > 0 && (
                  <span className="ud" role="img" aria-label={tr("threadWaits")} />
                )
              )}
            </button>
          ))}
          <button className="pi2 add" role="menuitem" onClick={props.onNewProject}>
            <I n="plus" s={19} />
            <span className="nm">{tr("newProject")}</span>
          </button>
        </>
      )}
      {pop === "bots" && (
        <>
          <ErrorBoundary fallback={() => null}>
            <Suspense fallback={null}>
              <BotsTabList
                bots={props.bots}
                threads={props.allThreads}
                onOpenBot={props.onOpenBot}
              />
            </Suspense>
          </ErrorBoundary>
          <button className="pi2 add" role="menuitem" onClick={props.onOpenBots}>
            <BotsNavIcon s={19} />
            <span className="nm">{tr("allBots")}</span>
          </button>
        </>
      )}
      {pop === "planner" && (
        <>
          <ErrorBoundary fallback={() => null}>
            <Suspense fallback={null}>
              <PlannerTabList
                tasks={props.planner}
                threads={props.allThreads}
                projects={props.projects}
                onOpenThread={props.onOpenThread}
                onOpenAgenda={() => props.onOpenPlanner("agenda")}
              />
            </Suspense>
          </ErrorBoundary>
          <button className="pi2 add" role="menuitem" onClick={() => props.onOpenPlanner()}>
            <PlannerNavIcon s={19} />
            <span className="nm">{tr("allPlanner")}</span>
          </button>
        </>
      )}
    </div>
  );
}
