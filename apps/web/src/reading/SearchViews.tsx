import { tr, count } from "../i18n/text.ts";
import { readingText } from "../i18n/messages/reading.ts";
import type { Project, Thread } from "@moonagentic/protocol";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { appLock } from "../app-lock.ts";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
import {
  allowed,
  decodeView,
  encodeView,
  initial,
  matches,
  prefix,
  savedViews,
  states,
  type Criteria,
  type SavedView,
} from "./views.ts";

function load() {
  try {
    return savedViews(localStorage);
  } catch {
    return [];
  }
}
function distinct(values: string[]) {
  return [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
export function SearchViews({
  projects,
  threads,
  onClose,
  onOpen,
}: {
  projects: Project[];
  threads: Thread[];
  onClose: () => void;
  onOpen: (threadId: string) => void;
}) {
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [saved, refresh] = useState(load);
  const [c, update] = useState(initial);
  const [id, pick] = useState("");
  const [name, title] = useState("");
  const [code, setCode] = useState("");
  const [status, tell] = useState("");
  const [limit, more] = useState(30);
  const visible = useMemo(() => allowed(threads, projects), [threads, projects]);
  const agents = useMemo(() => distinct(visible.map((t) => t.agentId)), [visible]);
  const branches = useMemo(
    () => distinct(visible.map((t) => t.workspace?.branch ?? "")),
    [visible],
  );
  const rows = useMemo(() => matches(visible, c), [visible, c]);
  useEffect(() => {
    const reload = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith(prefix)) refresh(load());
    };
    window.addEventListener("storage", reload);
    return () => window.removeEventListener("storage", reload);
  }, []);
  if (locked) return null;
  const edit = (change: Partial<Criteria>) => {
    update({ ...c, ...change });
    more(30);
    tell("");
    setCode("");
  };
  const apply = (v?: SavedView) => {
    pick(v?.id ?? "");
    title(v?.name ?? "");
    update(v?.criteria ?? initial);
    setCode("");
    more(30);
    tell("");
  };
  const store = (remove = false) => {
    try {
      if (remove) {
        if (!id) return;
        localStorage.removeItem(prefix + id);
        apply();
      } else {
        const entry: SavedView = { id: id || newId(), name: name.trim(), criteria: c };
        if (!entry.name) {
          tell(readingText("nameNeeded"));
          return;
        }
        localStorage.setItem(prefix + entry.id, JSON.stringify(entry));
        apply(entry);
      }
      refresh(load());
      tell(remove ? readingText("viewRemoved") : readingText("viewSaved"));
    } catch {
      tell(readingText("noStorage"));
    }
  };
  const share = async () => {
    try {
      const value = await encodeView(c);
      setCode(value);
      tell(readingText("ready"));
    } catch {
      tell(readingText("secure"));
    }
  };
  const receive = async () => {
    try {
      const criteria = await decodeView(code, visible);
      const live = connection.getState();
      const fresh = allowed(live.threads, live.projects);
      if (
        appLock.locked() ||
        !live.ready ||
        live.status !== "open" ||
        (criteria.agent && !fresh.some((t) => t.agentId === criteria.agent)) ||
        (criteria.branch && !fresh.some((t) => t.workspace?.branch === criteria.branch))
      )
        throw new Error();
      apply();
      update(criteria);
      tell(readingText("imported"));
    } catch {
      tell(readingText("badView"));
    }
  };
  const unavailable =
    (c.agent && !agents.includes(c.agent)) || (c.branch && !branches.includes(c.branch));
  return (
    <Sheet
      open
      tall
      onClose={onClose}
      title={readingText("searchViews")}
      sub={readingText("device")}
    >
      <div className="detail-page">
        <section className="detail-card">
          <label>
            {readingText("savedView")}
            <select value={id} onChange={(e) => apply(saved.find((v) => v.id === e.target.value))}>
              <option value="">{readingText("newView")}</option>
              {saved.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <div className="view-filters">
            <label>
              {tr("agent")}
              <select value={c.agent} onChange={(e) => edit({ agent: e.target.value })}>
                <option value="">{tr("all")}</option>
                {c.agent && !agents.includes(c.agent) && (
                  <option value={c.agent}>{readingText("missing")}</option>
                )}
                {agents.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {readingText("status")}
              <select
                value={c.status}
                onChange={(e) => edit({ status: e.target.value as Criteria["status"] })}
              >
                {Object.entries(states).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            {tr("branch")}
            <select value={c.branch} onChange={(e) => edit({ branch: e.target.value })}>
              <option value="">{readingText("all")}</option>
              {c.branch && !branches.includes(c.branch) && (
                <option value={c.branch}>{readingText("missing")}</option>
              )}
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          <label>
            {readingText("terms")}
            <input
              type="search"
              value={c.words}
              maxLength={200}
              onChange={(e) => edit({ words: e.target.value })}
            />
          </label>
          <label>
            {readingText("viewName")}
            <input value={name} maxLength={60} onChange={(e) => title(e.target.value)} />
          </label>
          <div className="detail-actions">
            <button className="b2 ink press" disabled={!name.trim()} onClick={() => store()}>
              {id ? readingText("update") : readingText("save")}
            </button>
            {id && (
              <button className="b2 soft press" onClick={() => store(true)}>
                {tr("remove")}
              </button>
            )}
            <button className="b2 soft press" onClick={() => apply()}>
              {readingText("reset")}
            </button>
          </div>
          <details>
            <summary>{readingText("sendView")}</summary>
            <small>{readingText("viewDetails")}</small>
            <label>
              {readingText("code")}
              <textarea
                value={code}
                spellCheck={false}
                onChange={(e) => {
                  setCode(e.target.value);
                  tell("");
                }}
                maxLength={250}
                onFocus={(e) => e.target.select()}
              />
            </label>
            <div className="detail-actions">
              <button
                className="b2 soft press"
                disabled={!!unavailable}
                onClick={() => void share()}
              >
                {readingText("create")}
              </button>
              <button className="b2 soft press" disabled={!code} onClick={() => void receive()}>
                {readingText("importView")}
              </button>
            </div>
          </details>
          {status && <p role="status">{status}</p>}
        </section>
        <h3>{count("discussions", rows.length)}</h3>
        {unavailable && <p>{readingText("unavailableFilter")}</p>}
        {rows.slice(0, limit).map((t) => (
          <button key={t.id} className="b2 soft press" onClick={() => onOpen(t.id)}>
            {t.title} · {states[t.archived ? "archived" : t.status]}
          </button>
        ))}
        {rows.length > limit && (
          <button className="b2 soft press" onClick={() => more((v) => v + 30)}>
            {readingText("moreResults")}
          </button>
        )}
      </div>
    </Sheet>
  );
}
