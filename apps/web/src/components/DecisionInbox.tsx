import { tr, count } from "../i18n/text.ts";
import { stamp, number } from "../i18n/locale.ts";
import { useState, useSyncExternalStore } from "react";
import { appLock } from "../app-lock.ts";
import { connection } from "../connection.ts";
import { inbox, visibleDecisions, type DecisionRow } from "../decisions.ts";
import { projectMuted } from "../notifications.ts";
import { Sheet } from "../v2/Sheet.tsx";

const label = {
  request: "decisionPermissions",
  question: "question",
  waiting: "needsAnswer",
  pr: "decisionPr",
  failed: "failure",
} as const;

export function DecisionInbox({
  close,
  go,
}: {
  close: () => void;
  go: (threadId: string, itemId?: string) => void;
}) {
  const all = useSyncExternalStore(inbox.subscribe, inbox.get);
  const state = useSyncExternalStore(connection.subscribe, connection.getState);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [past, setPast] = useState(false),
    [unread, filter] = useState(false);
  const [limit, more] = useState(40);
  const ready = state.ready && state.status === "open" && !locked;
  const [feedback, tell] = useState("");
  const items = all.filter((row) => row.active !== past && (!unread || !!row.unread));
  function open(row: DecisionRow) {
    const current = connection.getState();
    if (appLock.locked() || !current.ready || current.status !== "open") return;
    const live = visibleDecisions(current, projectMuted).active.get(row.key);
    if (!live || live.stamp !== row.stamp) {
      tell(tr("decisionStale"));
      return;
    }
    inbox.read(row.key);
    close();
    go(live.threadId, live.itemId);
  }
  if (locked) return null;
  return (
    <Sheet open tall onClose={close} title={tr("decisionCenter")} sub={tr("decisionSub")}>
      <div className="detail-page">
        {!ready ? (
          <p role="status">{tr("decisionWaiting")}</p>
        ) : (
          <>
            <p>{tr("decisionExplain")}</p>
            <div className="detail-actions">
              <button
                className="b2 soft press"
                aria-pressed={!past}
                onClick={() => {
                  setPast(false);
                  tell("");
                }}
              >
                {tr("decisionActive", number(all.filter((r) => r.active).length))}
              </button>
              <button
                className="b2 soft press"
                aria-pressed={past}
                onClick={() => {
                  setPast(true);
                  tell("");
                }}
              >
                {tr("decisionHistory", number(all.filter((r) => !r.active).length))}
              </button>
            </div>
            <label className="check-line">
              <input type="checkbox" checked={unread} onChange={(e) => filter(e.target.checked)} />
              {tr("decisionUnread")}
            </label>
            <div className="detail-actions">
              <button
                type="button"
                className="detail-link"
                disabled={!all.some((x) => x.unread)}
                onClick={() => inbox.read()}
              >
                {tr("markAllRead")}
              </button>
              {past && (
                <button type="button" className="detail-link" onClick={() => inbox.forgetRead()}>
                  {tr("decisionReset")}
                </button>
              )}
            </div>
            <p role="status">
              {feedback ||
                (!items.length ? tr("decisionEmpty") : count("decisionEntries", items.length))}
            </p>
            {items.slice(0, limit).map((r) => {
              const thread = state.threads.find((t) => t.id === r.threadId);
              if (
                !thread ||
                state.projects.some((p) => p.id === thread.projectId && p.locked) ||
                (!thread.bot && projectMuted(thread.projectId))
              )
                return null;
              return (
                <article className="detail-card" key={r.key}>
                  <h4>
                    {tr(label[r.kind])} · {thread.title}
                  </h4>
                  <small>
                    {r.active ? tr("ongoing") : tr("decisionDone")} · {stamp(r.at)}
                  </small>
                  {r.unread > 0 && (
                    <p>
                      {count("decisionChanges", r.unread)} ·{" "}
                      {r.unread > r.changes.length && tr("decisionRecent") + " · "}
                      {r.changes.map((c) => tr(c)).join(" → ")}
                    </p>
                  )}
                  {r.active && (
                    <div className="detail-actions">
                      <button type="button" className="b2 ink press" onClick={() => open(r)}>
                        {r.itemId ? tr("decisionView") : tr("openThread")}
                      </button>
                      {!!r.unread && (
                        <button
                          type="button"
                          className="detail-link"
                          onClick={() => inbox.read(r.key)}
                        >
                          {tr("markRead")}
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
            {items.length > limit && (
              <button type="button" className="b2 soft press" onClick={() => more(limit + 40)}>
                {tr("decisionMore")}
              </button>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
