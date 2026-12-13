import { tr } from "../i18n/text.ts";
import { missionsText } from "../i18n/messages/missions.ts";
import { stamp } from "../i18n/locale.ts";
import type { ActivityPanel, ActivityRow, ClientMessage, Thread } from "@moonagentic/protocol";
import { useEffect, useState } from "react";
import { newId, connection } from "../connection.ts";
import { useMissionData } from "./useMissionData.ts";

const states = {
  get active() {
    return tr("ongoing");
  },
  get queued() {
    return tr("queued");
  },
  get waiting() {
    return missionsText("waiting");
  },
  get requested() {
    return missionsText("requested");
  },
  get confirmed() {
    return missionsText("confirmed");
  },
  get unknown() {
    return missionsText("unknown");
  },
};
const kinds = {
  get thread() {
    return tr("termThread");
  },
  get helper() {
    return missionsText("delegation");
  },
  get plan() {
    return tr("planner");
  },
  get external() {
    return missionsText("external");
  },
};
type Action = NonNullable<Extract<ClientMessage, { type: "project.controlActivity" }>["action"]>;
export function Activity({
  projectId,
  threads,
  paused,
}: {
  projectId: string;
  threads: Thread[];
  paused: boolean;
}) {
  const [mode, setMode] = useState<Action["mode"]>("stop");
  const [picked, pick] = useState<Record<string, string>>({});
  const [review, confirm] = useState(false);
  const [tick, refresh] = useState(0);
  const [warnings, setWarnings] = useState<string[]>([]);
  const source =
    threads
      .map((t) => [
        t.id,
        t.status,
        t.suspension?.state,
        t.queue?.length,
        t.helper,
        !!t.held,
        t.archived,
      ])
      .join("|") + tick;
  const { data, busy, online, run, error } = useMissionData<ActivityPanel, Action>(
    async (action) =>
      (
        await connection.ask({
          type: "project.controlActivity",
          projectId,
          requestId: newId(),
          action,
        })
      ).panel,
    source,
  );
  const rows = data?.rows ?? [];
  const pending = rows.some((t) => t.state === "requested");
  useEffect(() => {
    if (!online || busy || review) return;
    const timer = setTimeout(() => refresh((n) => n + 1), pending ? 1200 : 20000);
    return () => clearTimeout(timer);
  }, [online, busy, review, pending, tick]);
  useEffect(() => {
    if (!online) {
      confirm(false);
      pick({});
    }
  }, [online]);
  useEffect(() => {
    if (data?.warnings.length) setWarnings(data.warnings);
  }, [data]);
  const pausedMode = mode === "resume" && paused;
  function available(t: ActivityRow) {
    return t.action === mode && !pausedMode;
  }
  const selected = rows.filter((t) => available(t) && picked[t.id] === t.revision);
  const stale = selected.length !== Object.keys(picked).length;
  const apply = async () => {
    if (!review || busy || error || stale || !selected.length) return;
    setWarnings([]);
    const ok = await run({
      mode,
      confirm: true,
      rows: selected.map(({ id, revision }) => ({ id, revision })),
    });
    pick({});
    confirm(false);
    if (ok) refresh((n) => n + 1);
  };
  const clear = () => {
    confirm(false);
    pick({});
  };
  return (
    <>
      <p>{missionsText("scopeHelp")}</p>
      {data && (
        <span>
          {missionsText("observed")} {stamp(data.at)}
        </span>
      )}
      {pausedMode && <p>{missionsText("hold")}</p>}
      {error && <p role="alert">{error}</p>}
      {warnings.map((w, i) => (
        <p key={i} role="alert">
          {w}
        </p>
      ))}
      {!review && (
        <div className="detail-actions">
          <button
            type="button"
            className="b2 soft press"
            aria-pressed={mode === "stop"}
            onClick={() => {
              setMode("stop");
              clear();
            }}
          >
            {missionsText("suspend")}
          </button>
          <button
            type="button"
            className="b2 soft press"
            aria-pressed={mode === "resume"}
            onClick={() => {
              setMode("resume");
              clear();
            }}
          >
            {tr("resume")}
          </button>
          <button
            type="button"
            className="b2 soft press"
            disabled={busy}
            onClick={() => {
              clear();
              void run();
            }}
          >
            {tr("refresh")}
          </button>
        </div>
      )}
      {mode === "stop" && !review && (
        <button
          type="button"
          className="b2 soft press"
          disabled={busy || !!error || !rows.some(available)}
          onClick={() =>
            pick(
              Object.fromEntries(
                rows
                  .filter(available)
                  .slice(0, 100)
                  .map((t) => [t.id, t.revision]),
              ),
            )
          }
        >
          {missionsText("eligible")}
        </button>
      )}
      {review && (
        <strong>
          {missionsText(mode === "stop" ? "approvePause" : "approveResume", selected.length)}
        </strong>
      )}
      {data && !rows.length && online && <p>{missionsText("none")}</p>}
      {(review ? selected : rows).map((t) => {
        const live = threads.find((v) => v.id === t.threadId);
        const uncertain =
          !online ||
          !!error ||
          (busy && t.state === "confirmed") ||
          (t.category !== "plan" &&
            t.state === "confirmed" &&
            (!live?.suspension ||
              !!live.helper ||
              live.status === "running" ||
              live.status === "waiting"));
        return (
          <section className="detail-card" key={t.id}>
            {available(t) && !review ? (
              <label className="check-line">
                <input
                  type="checkbox"
                  disabled={busy || !!error}
                  checked={picked[t.id] === t.revision}
                  onChange={(e) => {
                    const next = { ...picked };
                    if (e.target.checked) next[t.id] = t.revision;
                    else delete next[t.id];
                    pick(next);
                  }}
                />
                {kinds[t.category]} · {t.name}
              </label>
            ) : (
              <strong>
                {kinds[t.category]} · {t.name}
              </strong>
            )}
            <span role="status">{uncertain ? states.unknown : states[t.state]}</span>
            <p>{t.detail}</p>
          </section>
        );
      })}
      {stale && <p role="alert">{missionsText("changed")}</p>}
      <div className="detail-actions">
        {(review || stale) && (
          <button type="button" className="b2 soft press" onClick={clear}>
            {tr("cancel")}
          </button>
        )}
        <button
          className="b2 ink press"
          type="button"
          disabled={!selected.length || selected.length > 100 || stale || busy || !!error}
          onClick={() => (review ? void apply() : confirm(true))}
        >
          {review
            ? mode === "stop"
              ? missionsText("confirmStop")
              : missionsText("confirmResume")
            : missionsText("check")}
        </button>
      </div>
    </>
  );
}
