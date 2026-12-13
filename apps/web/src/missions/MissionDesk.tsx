import { tr } from "../i18n/text.ts";
import { missionsText } from "../i18n/messages/missions.ts";
import type { MissionOrder, Thread } from "@moonagentic/protocol";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { connection, newId } from "../connection.ts";
import { Criteria } from "./Criteria.tsx";
import { Files } from "./Files.tsx";
import { Budget } from "./Budget.tsx";
import { Activity } from "./Activity.tsx";
import { Journal } from "./Journal.tsx";
import { appLock } from "../app-lock.ts";
import { Sheet } from "../v2/Sheet.tsx";
import type { SelectedMission } from "./open.ts";

export default function MissionDesk({
  selection,
  onOpen,
  onClose,
}: {
  selection: SelectedMission;
  onOpen: (threadId: string, itemId?: string) => void;
  onClose: () => void;
}) {
  const state = useSyncExternalStore(connection.subscribe, connection.getState);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const threads = state.threads.filter((t) => t.projectId === selection.projectId);
  const owner = threads.find((t) => t.kind === "coordinator" && !t.archived);
  const [picked, pick] = useState(selection.threadId);
  const active = threads.find((t) => t.id === picked) ?? owner ?? threads.at(0);
  const [tab, select] = useState(
    selection.reportId
      ? "journal"
      : selection.activity || !active
        ? "activity"
        : selection.threadId && threads.find((t) => t.id === selection.threadId)?.held
          ? "order"
          : owner &&
              selection.threadId === owner.id &&
              threads.some((t) => t.openedBy === owner.id && t.held)
            ? "order"
            : "journal",
  );
  if (locked) return null;
  return (
    <Sheet
      open
      tall
      onClose={onClose}
      title={tr("trackMissions")}
      sub={state.projects.find((p) => p.id === selection.projectId)?.name}
    >
      {/* The journal can arrive mid-click. Keep the tabs in place when it fills the sheet. */}
      <div className="detail-page" style={{ scrollbarGutter: "stable" }}>
        {!active && <p>{missionsText("noMission")}</p>}
        {active && (
          <>
            <div className="detail-actions">
              {[
                ["journal", missionsText("attempts")],
                ["criteria", missionsText("criteria")],
                ["files", tr("files")],
                ["budget", missionsText("budget")],
                ["order", missionsText("order")],
                ["activity", tr("activity")],
              ].map(([id, title]) => (
                <button
                  type="button"
                  className={`b2 ${tab === id ? "ink" : "soft"} press`}
                  aria-pressed={tab === id}
                  key={id}
                  onClick={() => select(id!)}
                >
                  {title}
                </button>
              ))}
            </div>
            {tab !== "order" && tab !== "activity" && (
              <label>
                {missionsText("mission")}
                <select value={active.id} onChange={(e) => pick(e.target.value)}>
                  {threads.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.archived ? missionsText("archived") : ""}
                      {t.title} · {t.id.slice(-6)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {tab === "journal" && (
              <Journal
                thread={active}
                key={active.id}
                onOpen={onOpen}
                reportId={selection.threadId === active.id ? selection.reportId : undefined}
              />
            )}
            {tab === "budget" && <Budget thread={active} key={active.id} threads={threads} />}
            {tab === "files" && <Files thread={active} key={active.id} threads={threads} />}
            {tab === "criteria" && <Criteria thread={active} key={active.id} onOpen={onOpen} />}
          </>
        )}
        {tab === "activity" && (
          <Activity
            projectId={selection.projectId}
            threads={threads}
            plans={state.planner.filter((t) => t.projectId === selection.projectId)}
            paused={!!state.projects.find((p) => p.id === selection.projectId)?.paused}
          />
        )}
        {tab === "order" &&
          (owner ? (
            <Order key={owner.id} owner={owner} threads={threads} onOpen={onOpen} />
          ) : (
            <p>{missionsText("inactive")}</p>
          ))}
      </div>
    </Sheet>
  );
}

function Order({
  owner,
  threads,
  onOpen,
}: {
  owner: Thread;
  threads: Thread[];
  onOpen: (id: string) => void;
}) {
  const [order, setOrder] = useState<MissionOrder>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const serial = useRef(0);
  const writing = useRef(false);
  const key = threads
    .filter((t) => t.openedBy === owner.id)
    .map((t) => [t.id, t.status, !!t.held, !!t.archived])
    .join("|");
  const status = useSyncExternalStore(connection.subscribe, () => connection.getState().status);
  const id = owner.id;
  async function ask(change?: { next: string | null; expected: string }) {
    if (writing.current) return;
    const n = ++serial.current;
    if (change) {
      writing.current = true;
      setPending(true);
    }
    try {
      const { order: line } = await connection.ask({
        type: "thread.missionOrder",
        threadId: id,
        requestId: newId(),
        change,
      });
      if (serial.current === n) {
        setOrder(line);
        setError("");
      }
    } catch (e) {
      if (serial.current === n) {
        setOrder(undefined);
        setError(e instanceof Error ? e.message : missionsText("queueError"));
      }
    } finally {
      if (change) {
        writing.current = false;
        setPending(false);
      }
    }
  }
  useEffect(() => {
    if (status !== "open") return;
    void ask();
    const interval = setInterval(() => {
      if (!document.hidden) void ask();
    }, 15000);
    return () => {
      clearInterval(interval);
      if (!writing.current) serial.current++;
    };
  }, [key, id, status]);
  const online = status === "open";
  const unavailable = !!(
    order?.next && !threads.some((t) => t.id === order.next && t.held && !t.archived)
  );
  return (
    <section className="detail-card">
      <strong>{missionsText("queue")}</strong>
      {(!online || error) && <p role="alert">{online ? error : missionsText("disconnected")}</p>}
      {order && online && (
        <>
          <p>
            {order.active} / {order.limit} {missionsText("occupied")} {order.order.length}{" "}
            {missionsText("pending")}
          </p>
          <p>{missionsText("once")}</p>
          {order.note && <p role="status">{order.note}</p>}
          {unavailable && <p>{missionsText("gone")}</p>}
          {order.order.map((key, i) => {
            const t = threads.find((t) => t.id === key && t.held && !t.archived);
            if (!t) return null;
            const picked = order.next === key;
            return (
              <div key={key} className="detail-actions">
                <button className="detail-link" type="button" onClick={() => onOpen(key)}>
                  {i + 1}. {t.title}
                </button>
                <button
                  className="b2 soft press"
                  type="button"
                  disabled={pending || unavailable}
                  onClick={() => void ask({ next: picked ? null : key, expected: order.revision })}
                >
                  {picked ? missionsText("cancelPriority") : missionsText("next")}
                </button>
              </div>
            );
          })}
        </>
      )}
      <button
        type="button"
        className="b2 soft press"
        disabled={!online || pending}
        onClick={() => void ask()}
      >
        {missionsText("refreshQueue")}
      </button>
    </section>
  );
}
