import type { Artifact, Project } from "@moonagentic/protocol";
import { Suspense, useEffect, useState } from "react";
import { artifactKey, artifactName, KIND_LABEL } from "../artifacts.ts";
import { BotsNavIcon } from "../bots/icons.tsx";
import { unreadBotsLabel } from "../bots/model.ts";
import { connection, newId } from "../connection.ts";
import { onDemand } from "../on-demand.tsx";
import { tabProjects } from "../project-pick.ts";
import { waitingCount } from "../project-threads.ts";
import { seenAgo } from "../remote.ts";
import type { State } from "../state.ts";
import { I } from "../v2/I.tsx";
import { useKeyboardOpen } from "../v2/keyboard.ts";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { ProjectIcon } from "./ProjectIcon.tsx";

export type TabPop = "projects" | "bots" | "artifacts" | null;
const POS = { projects: 1, bots: 2, artifacts: 3 } as const;
const LABEL = { projects: "Projets", bots: "Bots", artifacts: "Artefacts" } as const;
const SHOWN = 4;

// The bots' list comes with their mascots and styles: fetched once the tabs are in sight, and
// retried on the next tap if the chunk could not be fetched once.
const loadBotsList = () => import("../bots/BotsTabList.tsx").then((m) => m.default);
const BotsTabList = onDemand(loadBotsList);

/** The phone's tabs on the home page: « Nouveau », then three lists that open above their tab. */
export function TabBar(props: {
  state: Pick<State, "threads" | "requests" | "projects">;
  /** Visible bots with unread messages: a dot on « Bots ». */
  unreadBots: number;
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
  }, []);
  const tab = (id: Exclude<TabPop, null>, icon: React.ReactNode) => (
    <button
      className={pop === id ? "on pop" : undefined}
      aria-expanded={pop === id}
      aria-haspopup="menu"
      onClick={() => {
        if (id === "bots" && pop !== "bots") BotsTabList.retry();
        props.onPop(pop === id ? null : id);
      }}
    >
      <span className="bd">
        {icon}
        {id === "projects" && waiting && <i role="img" aria-label="Un agent attend ta réponse" />}
        {id === "bots" && unreadBots > 0 && (
          <i role="img" aria-label={unreadBotsLabel(unreadBots)} />
        )}
      </span>
      {LABEL[id]}
    </button>
  );
  return (
    <nav className="tabbar" aria-label="Sections" inert={keyboard}>
      <button
        className={pop ? undefined : "on"}
        aria-current={pop ? undefined : "page"}
        onClick={() => props.onPop(null)}
      >
        <span className="bd">
          <I n="tbubble" s={24} />
        </span>
        Nouveau
      </button>
      {tab("projects", <I n="stack" s={24} />)}
      {tab("bots", <BotsNavIcon s={24} />)}
      {tab("artifacts", <I n="copies" s={24} />)}
    </nav>
  );
}

/** What a tab lists, above it. */
export function TabPopover(props: {
  state: Pick<State, "threads" | "requests" | "projects" | "status">;
  /** The bots and every thread, theirs included: the lists' threads leave the bots' out. */
  bots: State["bots"];
  allThreads: State["threads"];
  pop: Exclude<TabPop, null>;
  onPickProject: (id: string) => void;
  onNewProject: () => void;
  onOpenBot: (id: string) => void;
  onOpenBots: () => void;
  onOpenArtifacts: () => void;
}) {
  const { state, pop } = props;
  const projects = tabProjects(state.projects);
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
                  <span className="ud" role="img" aria-label="Un fil t'attend" />
                )
              )}
            </button>
          ))}
          <button className="pi2 add" role="menuitem" onClick={props.onNewProject}>
            <I n="plus" s={19} />
            <span className="nm">Nouveau projet</span>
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
            <span className="nm">Tous les bots</span>
          </button>
        </>
      )}
      {pop === "artifacts" && (
        <RecentArtifacts online={state.status === "open"} onOpenArtifacts={props.onOpenArtifacts} />
      )}
    </div>
  );
}

function RecentArtifacts({
  online,
  onOpenArtifacts,
}: {
  /** Asked once the connection is open: an ask before then fails at once. */
  online: boolean;
  onOpenArtifacts: () => void;
}) {
  const [list, setList] = useState<Artifact[] | null>(null);
  useEffect(() => {
    if (!online) return;
    let current = true;
    connection
      .ask({ type: "artifacts.list", requestId: newId() })
      .then((reply) => current && setList(reply.artifacts))
      .catch(() => current && setList([]));
    return () => {
      current = false;
    };
  }, [online]);
  const now = Date.now();
  return (
    <>
      {(list ?? []).slice(0, SHOWN).map((a) => (
        <button key={artifactKey(a)} className="pi2" role="menuitem" onClick={onOpenArtifacts}>
          <I n={a.kind === "pdf" ? "file" : "image"} s={19} />
          <span className="nm">
            {artifactName(a)}
            <small>
              {KIND_LABEL[a.kind]} · {seenAgo(a.mtime, now)}
            </small>
          </span>
        </button>
      ))}
      <button className="pi2 add" role="menuitem" onClick={onOpenArtifacts}>
        <I n="copies" s={19} />
        <span className="nm">Tous les artefacts</span>
      </button>
    </>
  );
}
