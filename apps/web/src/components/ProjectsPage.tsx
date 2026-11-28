import type { Project, Thread } from "@moonagentic/protocol";
import { useRef, useState } from "react";
import { readPref, writePref } from "../prefs.ts";
import { lastActivity, PROJECT_SORTS, projectList, type ProjectSort } from "../project-list.ts";
import { shortAgo, waitingCount } from "../project-threads.ts";
import { Dropdown } from "../v2/Dropdown.tsx";
import { I } from "../v2/I.tsx";
import { useExit } from "../v2/use-exit.ts";
import { ProjectIcon } from "./ProjectIcon.tsx";

const savedSort = (): ProjectSort => {
  const saved = readPref("projectsSort");
  return PROJECT_SORTS.find((s) => s.id === saved)?.id ?? "activity";
};

/** « Projets »: every project of the user's, found by name, sorted, and where a new one starts. */
export function ProjectsPage(props: {
  projects: Project[];
  threads: Thread[];
  onPickProject: (id: string) => void;
  onNewProject: () => void;
}) {
  const [sort, setSort] = useState(savedSort);
  const [query, setQuery] = useState("");
  const [sorting, setSorting] = useState(false);
  const sortButton = useRef<HTMLButtonElement>(null);
  const drop = useExit(sorting);
  const { pinned, others } = projectList(props.projects, props.threads, sort, query);
  const now = Date.now();
  const live = props.threads.filter((t) => !t.archived);
  const any = props.projects.some((p) => pinned.includes(p) || others.includes(p)) || !!query;

  const card = (p: Project) => {
    const waiting = p.locked || p.archived ? 0 : waitingCount(live, p.id);
    return (
      <button
        key={p.id}
        className={`pjc press${p.color ? ` pc-${p.color}` : ""}${p.archived ? " arch" : ""}`}
        title={p.path}
        onClick={() => props.onPickProject(p.id)}
      >
        <ProjectIcon project={p} size={22} />
        <span className="pjt">
          <b>{p.name}</b>
          <small>
            {shortAgo(lastActivity(p, props.threads), now)}
            {p.archived ? " · Archivé" : ""}
          </small>
        </span>
        {p.locked && (
          <span className="lk" role="img" aria-label="Verrouillé">
            <I n="lock" s={16} />
          </span>
        )}
        {waiting > 0 && (
          <span className="cnt w" aria-label={`${waiting} en attente`}>
            {waiting}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="view pjv" id="view" role="region" aria-label="Projets">
      <div className="pjbar">
        <label className="pjs">
          <I n="search" s={16} />
          <input
            type="search"
            placeholder="Chercher"
            aria-label="Chercher un projet"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button
          ref={sortButton}
          className="pjsort press"
          aria-label="Trier"
          aria-haspopup="menu"
          aria-expanded={sorting}
          onClick={() => setSorting((on) => !on)}
        >
          <I n="sort" s={17} />
        </button>
        <button className="pjnew press" onClick={props.onNewProject}>
          Nouveau projet
        </button>
      </div>
      {drop.mounted && (
        <Dropdown
          anchor={sortButton}
          label="Trier par"
          className={drop.leaving ? "out" : undefined}
          onClose={() => setSorting(false)}
        >
          <div className="ddh">Trier par</div>
          {PROJECT_SORTS.map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitemradio"
              aria-checked={s.id === sort}
              onClick={() => {
                setSort(s.id);
                writePref("projectsSort", s.id);
                setSorting(false);
              }}
            >
              <span className="ddt">{s.label}</span>
              {s.id === sort && (
                <span className="ddk">
                  <I n="check" s={15} />
                </span>
              )}
            </button>
          ))}
        </Dropdown>
      )}
      {pinned.length > 0 && (
        <section className="pjg" aria-label="Épinglés">
          <h2>Épinglés</h2>
          <div className="pjgrid">{pinned.map(card)}</div>
        </section>
      )}
      {others.length > 0 && (
        <section className="pjg" aria-label={pinned.length ? "Autres projets" : "Projets"}>
          {pinned.length > 0 && <h2>Autres projets</h2>}
          <div className="pjgrid">{others.map(card)}</div>
        </section>
      )}
      {!pinned.length && !others.length && (
        <div className="empty2">
          <span className="eic n">
            <I n="folder" s={24} />
          </span>
          <b>{any ? "Aucun projet ne correspond" : "Aucun projet"}</b>
        </div>
      )}
      <div className="end" style={{ height: 40 }} />
    </div>
  );
}
