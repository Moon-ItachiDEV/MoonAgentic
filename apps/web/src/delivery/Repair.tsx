import { stamp } from "../i18n/locale.ts";
import { tr } from "../i18n/text.ts";
import { deliveryText } from "../i18n/messages/delivery.ts";
import type { RepairCase, ReleaseSummary } from "@moonagentic/protocol/delivery";
import { useState } from "react";
import { connection, newId } from "../connection.ts";
import { assemble, type Evidence, type Change } from "./planner.ts";
import { Link, Synthesis } from "./Record.tsx";

const empty = { sha: "", url: "", when: "" };
function TestRecord({
  title,
  value,
  onEdit,
}: {
  title: string;
  value: Evidence;
  onEdit: (v: Evidence) => void;
}) {
  return (
    <section className="detail-card">
      <h4>{title}</h4>
      <label>
        {deliveryText("logRevision")}
        <input
          autoCapitalize="off"
          placeholder={deliveryText("sha")}
          value={value.sha}
          onChange={(e) => onEdit({ ...value, sha: e.target.value })}
        />
      </label>
      <label>
        {deliveryText("log")}
        <input
          type="url"
          placeholder="https://…"
          value={value.url}
          onChange={(e) => onEdit({ ...value, url: e.target.value })}
        />
      </label>
      <label>
        {deliveryText("localTime")}
        <input
          type="datetime-local"
          step="1"
          value={value.when}
          onChange={(e) => onEdit({ ...value, when: e.target.value })}
        />
      </label>
    </section>
  );
}
function EvidenceForm({
  issue,
  change,
  projectId,
}: {
  issue: RepairCase;
  change?: Change;
  projectId?: string;
}) {
  const [before, setBefore] = useState(empty),
    [after, setAfter] = useState(empty);
  const [test, setTest] = useState(""),
    [repro, setRepro] = useState("");
  const [number, setNumber] = useState(""),
    [tag, setTag] = useState("");
  const [release, setRelease] = useState<ReleaseSummary>();
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const verify = async () => {
    if (!projectId || !change?.merge) return;
    setBusy(true);
    setError("");
    setRelease(undefined);
    try {
      const { record } = await connection.ask({
        type: "project.delivery",
        projectId,
        requestId: newId(),
        query: { view: "release", number: Number(number), tag, includes: change.merge },
      });
      if (record.view !== "release" || record.repo.toLowerCase() !== issue.repo.toLowerCase())
        throw new Error(deliveryText("differentRepo"));
      setRelease(record);
    } catch (e) {
      setError(e instanceof Error ? e.message : deliveryText("noAccess"));
    } finally {
      setBusy(false);
    }
  };
  const { gaps, summary } = assemble(issue, change, { before, after, test, repro }, release);
  return (
    <>
      {change && (
        <>
          <section className="detail-card">
            <Link url={change.url}>{deliveryText("examine")}</Link>
            <p>Base · {change.base || deliveryText("missing")}</p>
            <p>
              {deliveryText("change")} {change.head || deliveryText("absent")}
            </p>
            <p>
              {deliveryText("latest")}{" "}
              {change.changedAt ? stamp(change.changedAt) : deliveryText("noDate")}
            </p>
            <p>
              {deliveryText("merge")} {change.merge || deliveryText("missing")}
            </p>
            <label>
              {deliveryText("repro")}
              <textarea value={repro} onChange={(e) => setRepro(e.target.value)} />
            </label>
            <label>
              {deliveryText("testName")}
              <input value={test} onChange={(e) => setTest(e.target.value)} />
            </label>
            <small>{deliveryText("manual")}</small>
          </section>
          <TestRecord title={deliveryText("red")} value={before} onEdit={setBefore} />
          <TestRecord title={deliveryText("green")} value={after} onEdit={setAfter} />
          {projectId && change.merge && (
            <section className="detail-card">
              <h4>{deliveryText("compare")}</h4>
              <label>
                {deliveryText("releasePr")}
                <input
                  disabled={busy}
                  inputMode="numeric"
                  value={number}
                  onChange={(e) => {
                    setNumber(e.target.value);
                    setRelease(undefined);
                  }}
                />
              </label>
              <label>
                {deliveryText("tag")}
                <input
                  disabled={busy}
                  value={tag}
                  onChange={(e) => {
                    setTag(e.target.value.trim());
                    setRelease(undefined);
                  }}
                />
              </label>
              <button
                className="b2 soft press"
                disabled={
                  busy ||
                  !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(tag) ||
                  !/^[1-9]\d{0,8}$/.test(number)
                }
                onClick={verify}
              >
                {busy ? tr("checking") : deliveryText("verifyRelease")}
              </button>
              {error && <p role="alert">{error}</p>}
              {release && (
                <p>
                  {release.includes === change.merge
                    ? deliveryText("included")
                    : deliveryText("unconfirmed")}{" "}
                  · {release.commit ?? deliveryText("noTag")}
                </p>
              )}
            </section>
          )}
        </>
      )}
      <article className="detail-card" aria-live="polite">
        {gaps.length ? (
          <>
            <h4>
              {deliveryText("gaps")} {gaps.length}
            </h4>
            <ul>
              {gaps.map((gap) => (
                <li key={gap}>{gap}</li>
              ))}
            </ul>
          </>
        ) : (
          <h4>{deliveryText("filled")}</h4>
        )}
      </article>
      <small>{deliveryText("recalculated")}</small>
      <Synthesis text={summary} key={summary} />
    </>
  );
}
export function Repair({ issue, projectId }: { issue: RepairCase; projectId?: string }) {
  const [url, setUrl] = useState("");
  const change = issue.changes.find((c) => c.url === url);
  return (
    <>
      <details className="detail-card">
        <summary>
          {issue.closed ? deliveryText("closed") + stamp(issue.closed) : deliveryText("noClosure")}
        </summary>
        <pre>{issue.body}</pre>
      </details>
      <label>
        {deliveryText("associate")}
        <select value={url} onChange={(e) => setUrl(e.target.value)}>
          <option value="">{deliveryText("unlinked")}</option>
          {issue.changes.map((c) => (
            <option key={c.url} value={c.url}>
              {c.number ? "#" + c.number + " · " + c.title : c.head}
            </option>
          ))}
        </select>
      </label>
      <small>
        {issue.changes.length ? deliveryText("suggested") : deliveryText("none")}{" "}
        {deliveryText("temporary")}
      </small>
      <EvidenceForm key={url} issue={issue} projectId={projectId} change={change} />
    </>
  );
}
