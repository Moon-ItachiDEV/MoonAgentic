import { useState, useSyncExternalStore } from "react";
import { connection } from "../connection.ts";
import { downloadDiagnosticText } from "../diagnostics.ts";
import { tr } from "../i18n/text.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { conclusion, excerpt, localStages, stages, type Trace } from "./analysis.ts";

const reasons = {
  invalid: "pathInvalid",
  offline: "pathLost",
  expired: "pathExpired",
  full: "pathFull",
  stopped: "pathEnded",
  unavailable: "pathLost",
} as const;
function Timeline({ trace }: { trace: Trace }) {
  const rows = [
    ...trace.local.map(({ stage, ms }) => ({
      at: ms,
      time: tr("pathSource", ms),
      name: tr(localStages[stage]),
      render: undefined,
    })),
    ...trace.server.map(({ stage, ms, noticed, renderMs }) => ({
      at: noticed,
      time: tr("pathHost", ms),
      name: tr(stages[stage]),
      render: renderMs,
    })),
  ].sort((a, b) => a.at - b.at);
  return (
    <>
      <div className="detail-card">
        <strong role="status">{tr(conclusion(trace))}</strong>
        <small>{tr("pathClock")}</small>
      </div>
      <ol className="path-events">
        {rows.map(({ time, name, render }, i) => (
          <li key={i}>
            <small>
              {time}
              {render === undefined ? "" : ` · ${tr("pathRender", render)}`}
            </small>
            <div>{name}</div>
          </li>
        ))}
      </ol>
      <details>
        <summary>{tr("pathPreview")}</summary>
        <pre>{excerpt(trace)}</pre>
      </details>
      <button className="b2 ink press" onClick={() => downloadDiagnosticText(excerpt(trace))}>
        {tr("pathExport")}
      </button>
    </>
  );
}

export default function Viewer({ onClose }: { onClose: () => void }) {
  const client = connection.journey;
  const trace = useSyncExternalStore(client.subscribe, client.get);
  const [input, setInput] = useState("");
  const { mode, code, reason } = trace;
  const idle = mode === "off" || mode === "ended";
  const normalized = input.toUpperCase().replace(/[\s-]/g, "");
  const valid = /^[0-9A-F]{12}$/.test(normalized);
  return (
    <Sheet open onClose={onClose} title={tr("pathTitle")} sub={tr("diagnostics")}>
      <div className="detail-page journey-view">
        {idle ? (
          <>
            {reason && <p role="status">{tr(reasons[reason])}</p>}
            <p>{tr("pathExplain")}</p>
            <small>{tr("pathPrivacy")}</small>
            <button className="b2 soft press" onClick={() => client.enable()}>
              {tr("pathWatch")}
            </button>
            <form
              className="detail-card"
              onSubmit={(e) => {
                e.preventDefault();
                if (valid) {
                  setInput("");
                  client.enable(normalized);
                }
              }}
            >
              <label>
                {tr("pathCode")}
                <input
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  value={input}
                  placeholder="ABCD E123 45F6"
                  maxLength={24}
                  onChange={(e) => setInput(e.target.value)}
                />
              </label>
              <button className="b2 ink press" disabled={!valid}>
                {tr("pathPair")}
              </button>
            </form>
          </>
        ) : (
          <>
            {mode === "listening" && (
              <div className="detail-card" role="status">
                <p>{tr("pathGiveCode")}</p>
                <strong className="path-code">{code?.match(/.{4}/g)?.join(" ")}</strong>
              </div>
            )}
            {mode === "pending" && <p role="status">{tr("pathPending")}</p>}
            {mode === "paired" && <p role="status">{tr("pathPeer")}</p>}
            {mode === "armed" && <p role="status">{tr("pathReady")}</p>}
            {mode === "tracking" && <Timeline trace={trace} />}
            <button className="b2 soft press" onClick={() => client.clear()}>
              {tr("pathStop")}
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}
