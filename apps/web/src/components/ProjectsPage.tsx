import { tr } from "../i18n/text.ts";
import type { Project, Thread } from "@moonagentic/protocol";
import { useMemo, useRef, useState } from "react";
import { projectFocus, PROJECT_FILTERS, type ProjectFilter } from "../project-focus.ts";
import { readPref, writePref } from "../prefs.ts";
import { projectIndex, PROJECT_SORTS, projectList, type ProjectSort } from "../project-list.ts";
import { shortAgo } from "../project-threads.ts";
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
  filter: ProjectFilter;
  onFilter: (filter: ProjectFilter) => void;
  onOpenThread: (id: string) => void;
  onPickProject: (id: string) => void;
  onNewProject: () => void;
}) {
  const [sort, setSort] = useState(savedSort);
  const [query, setQuery] = useState("");
  const [sorting, setSorting] = useState(false);
  const sortButton = useRef<HTMLButtonElement>(null);
  const drop = useExit(sorting);
  const { activity, waiting } = useMemo(
    () => projectIndex(props.projects, props.threads),
    [props.projects, props.threads],
  );
  const { pinned, others } = projectList(props.projects, activity, sort, query);
  const now = Date.now();
  const [limit, setLimit] = useState(40);
  const filtered = props.filter !== "all";
  const rows =
    props.filter === "all" ? [] : projectFocus([...pinned, ...others], props.threads, props.filter);
  const setFilter = (filter: ProjectFilter) => {
    props.onFilter(filter);
    setLimit(40);
    setSorting(false);
    sortButton.current?.focus({ preventScroll: true });
  };

  const card = (p: Project) => {
    const count = p.locked || p.archived ? 0 : (waiting.get(p.id) ?? 0);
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
            {shortAgo(activity.get(p.id) ?? p.createdAt, now)}
            {p.archived ? tr("archivedSuffix") : ""}
          </small>
        </span>
        {p.locked && (
          <span className="lk" role="img" aria-label={tr("locked")}>
            <I n="lock" s={16} />
          </span>
        )}
        {count > 0 && (
          <span className="cnt w" aria-label={tr("waitingCount", count)}>
            {count}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="view pjv" id="view" role="region" aria-label={tr("projects")}>
      <div className="pjbar">
        <label className="pjs">
          <I n="search" s={16} />
          <input
            type="search"
            placeholder={tr("find")}
            aria-label={tr("findProject")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(40);
            }}
          />
        </label>
        <button
          ref={sortButton}
          className="pjsort press"
          aria-label={tr("sort")}
          aria-description={tr("sortProjects")}
          title={tr("sortProjects")}
          aria-haspopup="menu"
          aria-expanded={sorting}
          onClick={() => setSorting((on) => !on)}
        >
          <I n="sort" s={17} />
        </button>
        <button className="pjnew press" onClick={props.onNewProject}>
          {tr("newProject")}
        </button>
      </div>
      {drop.mounted && (
        <Dropdown
          anchor={sortButton}
          label={tr("sortFilter")}
          className={drop.leaving ? "out" : undefined}
          onClose={() => setSorting(false)}
        >
          <div role="group" aria-label={tr("sortBy")}>
            <div className="ddh">{tr("sortBy")}</div>
            {PROJECT_SORTS.map((s) => (
              <button
                key={s.id}
                type="button"
                role="menuitemradio"
                aria-checked={s.id === sort}
                onClick={() => {
                  setSort(s.id);
                  writePref("projectsSort", s.id);
                  sortButton.current?.focus({ preventScroll: true });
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
          </div>
          <div role="group" aria-label={tr("show")}>
            <div className="ddh">{tr("show")}</div>
            {PROJECT_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="menuitemradio"
                aria-checked={props.filter === f.id}
                onClick={() => setFilter(f.id)}
              >
                <span className="ddt">{f.label}</span>
                {props.filter === f.id && (
                  <span className="ddk">
                    <I n="check" s={15} />
                  </span>
                )}
              </button>
            ))}
          </div>
        </Dropdown>
      )}
      {filtered ? (
        <section className="pjg pjfocuslist" aria-label={tr("filteredThreads")}>
          <div className="pjfocus">
            <h2>
              <span role="status">
                {PROJECT_FILTERS.find((f) => f.id === props.filter)?.label} · {rows.length}
              </span>
            </h2>
            <button type="button" className="press" onClick={() => setFilter("all")}>
              {tr("clearFilter")}
            </button>
          </div>
          {rows.length === 0 && (
            <div className="empty2">
              <b>{query.trim() ? tr("noSearchThread") : tr("noFilterThread")}</b>
            </div>
          )}
          {rows.slice(0, limit).map(({ project, thread, reason }) => (
            <button
              type="button"
              className={`pjc pjrow press${project.color ? ` pc-${project.color}` : ""}`}
              key={thread.id}
              onClick={() => props.onOpenThread(thread.id)}
            >
              <ProjectIcon project={project} size={22} />
              <span className="pjt">
                <small>{project.name}</small>
                <b>{thread.title}</b>
                <small>
                  {reason} · {shortAgo(thread.updatedAt, now)}
                </small>
              </span>
            </button>
          ))}
          {limit < rows.length && (
            <button className="pjmore press" type="button" onClick={() => setLimit((n) => n + 40)}>
              {tr("moreThreads")}
            </button>
          )}
        </section>
      ) : (
        <>
          {pinned.length > 0 && (
            <section className="pjg" aria-label={tr("pinnedGroup")}>
              <h2>{tr("pinnedGroup")}</h2>
              <div className="pjgrid">{pinned.map(card)}</div>
            </section>
          )}
          {others.length > 0 && (
            <section className="pjg" aria-label={pinned.length ? tr("otherProjects") : undefined}>
              {pinned.length > 0 && <h2>{tr("otherProjects")}</h2>}
              <div className="pjgrid">{others.map(card)}</div>
            </section>
          )}
          {!pinned.length && !others.length && (
            <div className="empty2">
              <span className="eic n">
                <I n="folder" s={24} />
              </span>
              <b>{query ? tr("projectNoMatch") : tr("noProject")}</b>
            </div>
          )}
        </>
      )}
      <div className="end" style={{ height: 40 }} />
    </div>
  );
}
