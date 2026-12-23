import { activityText } from "../i18n/messages/server.ts";
import { usageText } from "../i18n/messages/usage.ts";
import { tr } from "../i18n/text.ts";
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
import { useTick } from "../use-tick.ts";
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
import "../v2/activite.css";
import { navigate } from "../router.ts";
import { useShellState } from "../use-store.ts";
import { I } from "../v2/I.tsx";
import { Sheet } from "../v2/Sheet.tsx";
import { useExit } from "../v2/use-exit.ts";
import { useScreen } from "../v2/use-screen.ts";

/** Wide enough for the detail beside the list; narrower, it opens as a sheet or pushed page. */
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
 * there is room, in a sheet on narrow desktop windows, or pushed over the list on phones.
 */
export function ActivityPage(props: { agents: AgentInfo[]; projects: Project[] }) {
  const { historyRev, status, threads } = useShellState();
  const { wide } = useScreen();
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
  // Incremented when lock state changes so stale in-flight pagination responses are ignored.
  const reqGen = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const lockedIds = useMemo(
    () =>
      props.projects
        .filter((p) => p.locked)
        .map((p) => p.id)
        .sort(),
    [props.projects],
  );
  const lockedKey = lockedIds.join(",");
  const lockedSet = useMemo(() => new Set(lockedIds), [lockedIds]);
  // The page of a line stays drawn while it leaves.
  const lastPage = useRef<ActivityEntry>(undefined);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setSide(el.clientWidth >= SIDE_BY_SIDE);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Immediately drop any cached locked entries and reset pagination when lock state changes.
  const prevLockedKey = useRef(lockedKey);
  useEffect(() => {
    if (prevLockedKey.current === lockedKey) return;
    prevLockedKey.current = lockedKey;
    reqGen.current += 1;
    older.current = false;
    lastPage.current = undefined;
    setLoadingOlder(false);
    setEntries((known) => known.filter((e) => !e.projectId || !lockedSet.has(e.projectId)));
    setPicked(undefined);
  }, [lockedKey, lockedSet]);

  // The newest page, at once, after each new line, and whenever locks or connection change.
  const open = status === "open";
  useEffect(() => {
    if (!open) return;
    let live = true;
    const gen = reqGen.current;
    connection.activity().then(
      (page) => {
        if (!live || gen !== reqGen.current) return;
        setEntries((known) => (older.current ? merged(known, page.entries) : page.entries));
        if (!older.current) setMore(page.more);
        setLoaded(true);
        setError(undefined);
        setNow(Date.now());
      },
      (e: unknown) => {
        if (!live || gen !== reqGen.current) return;
        setLoaded(true);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [historyRev, lockedKey, open]);

  // A line picked beside the list does not open as a page/sheet once the layout narrows.
  useEffect(() => {
    if (!side) setPicked(undefined);
  }, [side]);

  // « il y a 3 min » moves on.
  const tickNow = useTick(30_000);
  useEffect(() => {
    setNow(tickNow);
  }, [tickNow]);

  const loadOlder = useCallback(() => {
    const last = entries.at(-1);
    if (!last || loadingOlder) return;
    const gen = reqGen.current;
    setLoadingOlder(true);
    connection.activity({ at: last.at, id: last.id }).then(
      (page) => {
        if (!mounted.current || gen !== reqGen.current) return;
        older.current = true;
        setEntries((known) => merged(known, page.entries));
        setMore(page.more);
        setLoadingOlder(false);
      },
      (e: unknown) => {
        if (!mounted.current || gen !== reqGen.current) return;
        setLoadingOlder(false);
        connection.notify(e instanceof Error ? e.message : String(e));
      },
    );
  }, [entries, loadingOlder]);

  const projectName = useCallback(
    (id: string | undefined) => props.projects.find((p) => p.id === id)?.name,
    [props.projects],
  );
  const visible = useMemo(
    () => entries.filter((e) => !e.projectId || !lockedSet.has(e.projectId)),
    [entries, lockedSet],
  );
  const searched = useMemo(
    () => visible.filter((e) => matches(e, query, projectName(e.projectId))),
    [visible, query, projectName],
  );
  const n = useMemo(() => counts(searched), [searched]);
  const shown = useMemo(() => searched.filter((e) => keeps(filter, e)), [searched, filter]);
  const days = useMemo(() => byDay(shown, now), [shown, now]);
  // Beside the list, a line is always open: the one picked, else the newest shown.
  const current = shown.find((e) => e.id === picked) ?? (side ? shown[0] : undefined) ?? undefined;

  if (!side && current) lastPage.current = current;
  else if (lastPage.current?.projectId && lockedSet.has(lastPage.current.projectId)) {
    lastPage.current = undefined;
  }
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
        <div className="actseg" role="tablist" aria-label={tr("filter")}>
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
            placeholder={usageText("searchActivity")}
            aria-label={usageText("searchActivity")}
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
            <p className="actnone">{tr("loading")}</p>
          ) : error && !visible.length ? (
            <p className="actnone">{error}</p>
          ) : !days.length ? (
            <p className="actnone">
              {visible.length ? usageText("nothingMatches") : usageText("nothingYet")}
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
              {loadingOlder ? tr("loading") : usageText("older")}
            </button>
          )}
        </div>
        {side && current && <aside className="actdet">{detailOf(current)}</aside>}
      </div>
      {!side && wide && paged && (
        <Sheet
          open={!!picked && !!current}
          title={tr("activity")}
          onClose={() => setPicked(undefined)}
        >
          <div className="sbody actpaged">{detailOf(paged)}</div>
        </Sheet>
      )}
      {!side && !wide && paged && (
        <PushedPage
          open={!!picked && !!current}
          entryId={paged.id}
          back={tr("activity")}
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
  entryId: string;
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
  useEffect(() => {
    setScrolled(false);
  }, [props.open, props.entryId]);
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
  // Escape goes back to the list, before the settings hear it, unless a lock or sheet sits above.
  useEffect(() => {
    if (!props.open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector(".lockl.on, .sheet.on, .sheet:not([inert])")) return;
      event.preventDefault();
      event.stopPropagation();
      onBack.current();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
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
          aria-label={usageText("back", props.back)}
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
          <span className="actpill">{tr("cancelled")}</span>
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
    [usageText("when"), `${timeOf(entry.at)} · ${ago(entry.at, props.now)}`],
    ...(props.projectName ? ([[tr("project"), props.projectName]] as [string, string][]) : []),
    ...(agent || entry.agentId
      ? ([["Agent", [agent?.name ?? entry.agentId, model].filter(Boolean).join(" · ")]] as [
          string,
          string,
        ][])
      : []),
    ...(entry.ms !== undefined
      ? ([[usageText("duration"), clock(entry.ms)]] as [string, string][])
      : []),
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
            {entry.undone && usageText("cancelled")}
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
            <dt>{tr("termThread")}</dt>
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
          <h4>{usageText("whatHappened")}</h4>
          <div className="ins actcard">
            {entry.text && <p className="acttext">{activityText(entry.text)}</p>}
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
          <h4>{usageText("whyAllowed")}</h4>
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
