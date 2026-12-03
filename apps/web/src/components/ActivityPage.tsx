import type { ActivityEntry, AgentInfo, Project } from "@moonagentic/protocol";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ACCESS_LABEL,
  ACTIVITY_FILTERS,
  type ActivityFilter,
  ago,
  byDay,
  counts,
  iconOf,
  keeps,
  matches,
  metaOf,
  sentence,
  timeOf,
  whyItCould,
} from "../activity-view.ts";
import { connection } from "../connection.ts";
import { clock } from "../duration.ts";
import { modelNameOf } from "../model-label.ts";
import { navigate } from "../router.ts";
import { useShellState } from "../use-store.ts";
import { I } from "../v2/I.tsx";
import { useExit } from "../v2/use-exit.ts";

/** Wide enough for the detail beside the list; narrower, it opens as a sheet. */
const SIDE_BY_SIDE = 820;

/** Newest first, as the server orders them: by time, then by id. */
const newestFirst = (a: ActivityEntry, b: ActivityEntry) =>
  b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/** Lines known so far, the newest page asked again over them. */
function merged(known: ActivityEntry[], page: ActivityEntry[]): ActivityEntry[] {
  const byId = new Map(known.map((e) => [e.id, e]));
  for (const e of page) byId.set(e.id, e);
  return [...byId.values()].sort(newestFirst);
}

/**
 * Réglages › Activité: what happened in MoonAgentic, by day, as the server wrote it down.
 * A filter for who did it, a search, and the detail of the line picked: beside the list when
 * there is room, otherwise in a page of its own pushed over it, as the settings' pages are.
 */
export function ActivityPage(props: { agents: AgentInfo[]; projects: Project[] }) {
  const { historyRev, threads } = useShellState();
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [more, setMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  const root = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState(false);
  // Older pages asked for: a new line only asks the newest page again, on top of them.
  const older = useRef(false);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setSide(el.clientWidth >= SIDE_BY_SIDE);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The newest page, at once and after each new line.
  useEffect(() => {
    let live = true;
    connection
      .whenOpen()
      .then(() => connection.activity())
      .then(
        (page) => {
          if (!live) return;
          setEntries((known) => (older.current ? merged(known, page.entries) : page.entries));
          if (!older.current) setMore(page.more);
          setLoaded(true);
          setError(undefined);
          setNow(Date.now());
        },
        (e: unknown) => {
          if (!live) return;
          setLoaded(true);
          setError(e instanceof Error ? e.message : String(e));
        },
      );
    return () => {
      live = false;
    };
  }, [historyRev]);

  // A line picked beside the list does not open as a page of its own once the page narrows.
  useEffect(() => {
    if (!side) setPicked(undefined);
  }, [side]);

  // « il y a 3 min » moves on.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const loadOlder = useCallback(() => {
    const last = entries.at(-1);
    if (!last || loadingOlder) return;
    setLoadingOlder(true);
    connection.activity({ at: last.at, id: last.id }).then(
      (page) => {
        older.current = true;
        setEntries((known) => merged(known, page.entries));
        setMore(page.more);
        setLoadingOlder(false);
      },
      (e: unknown) => {
        setLoadingOlder(false);
        connection.notify(e instanceof Error ? e.message : String(e));
      },
    );
  }, [entries, loadingOlder]);

  const projectName = useCallback(
    (id: string | undefined) => props.projects.find((p) => p.id === id)?.name,
    [props.projects],
  );
  const searched = useMemo(
    () => entries.filter((e) => matches(e, query, projectName(e.projectId))),
    [entries, query, projectName],
  );
  const n = useMemo(() => counts(searched), [searched]);
  const shown = useMemo(() => searched.filter((e) => keeps(filter, e)), [searched, filter]);
  const days = useMemo(() => byDay(shown, now), [shown, now]);
  // Beside the list, a line is always open: the one picked, else the newest shown.
  const current = shown.find((e) => e.id === picked) ?? (side ? shown[0] : undefined) ?? undefined;

  // The page of a line stays drawn while it leaves.
  const lastPage = useRef<ActivityEntry>(undefined);
  if (!side && current) lastPage.current = current;
  const detailOf = (entry: ActivityEntry) => (
    <ActivityDetail
      entry={entry}
      now={now}
      agents={props.agents}
      projectName={projectName(entry.projectId)}
      threadOpen={!!threads.find((t) => t.id === entry.threadId)}
    />
  );
  const paged = lastPage.current;

  return (
    <div className="act" ref={root}>
      <div className="actbar">
        <div className="actseg" role="tablist" aria-label="Filtrer">
          {ACTIVITY_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
              <span className="actc">{n[f.id]}</span>
            </button>
          ))}
        </div>
        <label className="actsearch">
          <I n="search" s={15} />
          <input
            type="search"
            placeholder="Rechercher dans l'activité"
            aria-label="Rechercher dans l'activité"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
          />
        </label>
      </div>
      <div className={`actcols${side ? " side" : ""}`}>
        <div className="actlist">
          {!loaded ? (
            <p className="actnone">Chargement…</p>
          ) : error && !entries.length ? (
            <p className="actnone">{error}</p>
          ) : !days.length ? (
            <p className="actnone">
              {entries.length ? "Rien ne correspond." : "Rien pour l'instant."}
            </p>
          ) : (
            days.map((day) => (
              <section key={day.key} className="actday" aria-label={day.label}>
                <h2>
                  {day.label}
                  <span className="actc">{day.entries.length}</span>
                </h2>
                <div className="ins">
                  {day.entries.map((entry) => (
                    <ActivityRow
                      key={entry.id}
                      entry={entry}
                      projectName={projectName(entry.projectId)}
                      current={side && entry.id === current?.id}
                      onPick={() => setPicked(entry.id)}
                    />
                  ))}
                </div>
              </section>
            ))
          )}
          {more && loaded && (
            <button type="button" className="actmore" onClick={loadOlder} disabled={loadingOlder}>
              {loadingOlder ? "Chargement…" : "Plus ancien"}
            </button>
          )}
        </div>
        {side && <aside className="actdet">{current && detailOf(current)}</aside>}
      </div>
      {!side && paged && (
        <PushedPage
          open={!!picked && !!current}
          back="Activité"
          title={sentence(paged)}
          onBack={() => setPicked(undefined)}
        >
          <div className="actpaged">{detailOf(paged)}</div>
        </PushedPage>
      )}
    </div>
  );
}

/** How long a pushed page takes to come and go: the settings' own spring. */
const PUSH_MS = 540;

/**
 * On a phone, a line's detail as a page of its own, pushed from the right over the list as
 * every settings page is, the list stepping back behind it; « Activité » or Escape go back.
 */
function PushedPage(props: {
  open: boolean;
  back: string;
  title: string;
  onBack: () => void;
  children: ReactNode;
}) {
  const { mounted } = useExit(props.open, PUSH_MS + 20);
  const [shown, setShown] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const onBack = useRef(props.onBack);
  useLayoutEffect(() => {
    onBack.current = props.onBack;
  });
  // Drawn once out of sight, then it comes in.
  useEffect(() => {
    if (!props.open) return setShown(false);
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setShown(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [props.open]);
  // Escape goes back to the list, before the settings hear it.
  useEffect(() => {
    if (!props.open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      onBack.current();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [props.open]);
  const host = document.getElementById("setl");
  if (!mounted || !host) return null;
  return createPortal(
    <div
      className={`spg sub actpage${shown ? " in" : ""}${scrolled ? " sc" : ""}`}
      role="region"
      aria-label={props.title}
      inert={!props.open}
    >
      <div className="shdr">
        <button
          type="button"
          className="bk glass press"
          aria-label={`Retour : ${props.back}`}
          onClick={props.onBack}
        >
          <I n="back" s={20} />
          <span>{props.back}</span>
        </button>
        <b className="stitle">{props.title}</b>
        <span className="sph" />
      </div>
      <div className="sscroll" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 34)}>
        {props.children}
        <div style={{ height: 40 }} />
      </div>
    </div>,
    host,
  );
}

function ActivityRow(props: {
  entry: ActivityEntry;
  projectName: string | undefined;
  current: boolean;
  onPick: () => void;
}) {
  const { entry } = props;
  return (
    <button
      type="button"
      className={`it actrow${entry.undone ? " undone" : ""}`}
      aria-current={props.current || undefined}
      onClick={props.onPick}
    >
      <span className="acttime">{timeOf(entry.at)}</span>
      <span className="acti">
        <I n={iconOf(entry)} s={15} />
      </span>
      <span className="tx">
        <span className="acts">{sentence(entry)}</span>
        <small>
          <i className={`actdot ${entry.by}`} aria-hidden />
          {metaOf(entry, props.projectName).join(" · ")}
        </small>
      </span>
      <span className="rt">
        {entry.undone ? (
          <span className="actpill">Annulé</span>
        ) : entry.ms !== undefined ? (
          clock(entry.ms)
        ) : null}
      </span>
    </button>
  );
}

function ActivityDetail(props: {
  entry: ActivityEntry;
  now: number;
  agents: AgentInfo[];
  projectName: string | undefined;
  threadOpen: boolean;
}) {
  const { entry } = props;
  const agent = props.agents.find((a) => a.id === entry.agentId);
  const model = entry.model && (modelNameOf(agent?.models, entry.model) ?? entry.model);
  const why = whyItCould(entry);
  const facts: [string, string][] = [
    ["Quand", `${timeOf(entry.at)} · ${ago(entry.at, props.now)}`],
    ...(props.projectName ? ([["Projet", props.projectName]] as [string, string][]) : []),
    ...(agent || entry.agentId
      ? ([["Agent", [agent?.name ?? entry.agentId, model].filter(Boolean).join(" · ")]] as [
          string,
          string,
        ][])
      : []),
    ...(entry.ms !== undefined ? ([["Durée", clock(entry.ms)]] as [string, string][]) : []),
  ];
  return (
    <div className="actd">
      <div className="actdh">
        <span className="acti">
          <I n={iconOf(entry)} s={16} />
        </span>
        <div>
          <h3>{sentence(entry)}</h3>
          <p>
            <i className={`actdot ${entry.by}`} aria-hidden />
            {metaOf(entry, props.projectName)[0]}
            {entry.undone && " · Annulé"}
          </p>
        </div>
      </div>
      <dl className="actfacts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
        {entry.threadTitle && (
          <div>
            <dt>Fil</dt>
            <dd>
              {props.threadOpen && entry.threadId ? (
                <button
                  type="button"
                  className="actlink"
                  onClick={() => navigate({ name: "thread", threadId: entry.threadId! })}
                >
                  {entry.threadTitle}
                  <I n="right" s={13} />
                </button>
              ) : (
                entry.threadTitle
              )}
            </dd>
          </div>
        )}
      </dl>
      {(entry.text || entry.url) && (
        <>
          <h4>Ce qui s'est passé</h4>
          <div className="ins actcard">
            {entry.text && <p className="acttext">{entry.text}</p>}
            {entry.url && (
              <a className="it actgo" href={entry.url} target="_blank" rel="noreferrer">
                <I n="gh" s={15} />
                <span className="tx">{entry.url.replace(/^https:\/\/github\.com\//, "")}</span>
                <I n="ext" s={14} />
              </a>
            )}
          </div>
        </>
      )}
      {why && (
        <>
          <h4>Pourquoi il a pu</h4>
          <div className="ins actcard">
            <div className="it actwhy">
              <i className={`actdot ${entry.by}`} aria-hidden />
              <span className="tx">{why}</span>
              {entry.access && entry.by === "approuve" && (
                <span className="rt">{ACCESS_LABEL[entry.access]}</span>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
