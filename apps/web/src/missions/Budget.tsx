import { tr } from "../i18n/text.ts";
import { missionsText } from "../i18n/messages/missions.ts";
import { count } from "../i18n/text.ts";
import { region, stamp } from "../i18n/locale.ts";
import {
  missionScope,
  type MissionBudget,
  type MissionBudgetRule,
  type Thread,
} from "@moonagentic/protocol";
import { useState } from "react";
import { connection, newId } from "../connection.ts";
import { useMissionData } from "./useMissionData.ts";

const fmt = (n: number) => n.toLocaleString(region(), { maximumFractionDigits: 8 });
const date = (v: number) => stamp(v);
type Draft = Omit<MissionBudgetRule, "limit"> & { value: string; expected: string };
type Change = { expected: string; rule: MissionBudgetRule | null };
const tag = (unit: string) => (unit === "tokens" ? missionsText("tokens") : unit);
export function Budget({ thread, threads }: { thread: Thread; threads: Thread[] }) {
  const source = threads.map((t) => [t.id, t.status, t.openedBy, t.parentId]).join("|");
  const { data, run, busy, error } = useMissionData<MissionBudget, Change>(
    async (change) =>
      (
        await connection.ask({
          type: "thread.missionBudget",
          threadId: thread.id,
          requestId: newId(),
          change,
        })
      ).budget,
    source,
  );
  const [edit, setEdit] = useState<Draft>();
  const [filter, search] = useState("");
  const [size, showMore] = useState(25);
  const [confirmation, setConfirmation] = useState("");
  const rule = data?.rule;
  const stale = !!edit && !!data && edit.expected !== data.revision;
  const draft = edit ?? {
    expected: data?.revision ?? "",
    value: rule ? String(rule.limit) : "",
    unit: rule?.unit ?? "tokens",
    include: rule?.include ?? [],
    exclude: rule?.exclude ?? [],
    descendants: rule?.descendants ?? true,
  };
  const scope = missionScope(threads, thread.id, draft);
  const limit = Number(draft.value.replace(",", "."));
  const valid =
    limit > 0 &&
    limit <= 1e15 &&
    (draft.unit !== "tokens" || Number.isInteger(limit)) &&
    draft.include.length <= 500 &&
    draft.exclude.length <= 500;
  function patch(delta: Partial<Draft>) {
    setEdit({ ...draft, ...delta });
    setConfirmation("");
  }
  const save = async (remove = false) => {
    if (!data || stale || busy) return;
    const { value: _value, expected, ...pick } = draft;
    if (await run({ expected, rule: remove ? null : { ...pick, limit } })) {
      setEdit(undefined);
      setConfirmation(remove ? missionsText("removed") : missionsText("saved"));
    }
  };
  const candidates = threads.filter(
    (t) =>
      t.id !== thread.id && (t.title + " " + t.id).toLowerCase().includes(filter.toLowerCase()),
  );
  const used =
    rule?.unit === "tokens" && data?.records
      ? data.tokens
      : data?.costs.find((c) => c.currency === rule?.unit)?.amount;
  return (
    <>
      <section className="detail-card">
        <strong>
          {missionsText("title")} {data ? count("threads", data.ids.length) : "…"}
        </strong>
        <p>{missionsText("budgetHelp")}</p>
        {data && (
          <>
            <p>
              {missionsText("checked")} {date(data.at)} ·{" "}
              {data.last ? missionsText("latest", date(data.last)) : missionsText("empty")}
            </p>
            <p>
              {data.records
                ? count("tokens", data.tokens) + " · " + count("records", data.records)
                : missionsText("unknownTokens")}
            </p>
            {data.costs.map((c) => (
              <span key={c.currency}>
                {fmt(c.amount)} {c.currency} · {count("records", c.records)}
              </span>
            ))}
            <p>
              {data.records
                ? missionsText(
                    "priced",
                    fmt(data.records - data.unpriced),
                    count("records", data.records),
                  ) + " "
                : ""}
              {(!data.records || !!data.unpriced) && missionsText("missing")}
            </p>
            {rule && (
              <strong>
                {missionsText("cap")} {fmt(rule.limit)} {tag(rule.unit)} ·{" "}
                {used === undefined
                  ? missionsText("usage")
                  : missionsText("measured", fmt((100 * used) / rule.limit))}
              </strong>
            )}
            {data.crossed.length > 0 && (
              <p role="status">
                {missionsText("thresholds")}{" "}
                {data.crossed.map((n) => tr("percent", n)).join(missionsText("and"))}
              </p>
            )}
            <details>
              <summary>{missionsText("counted")}</summary>
              {threads
                .filter((t) => data.ids.includes(t.id))
                .map((t) => (
                  <p key={t.id}>
                    {t.title} · {t.id.slice(-6)}
                  </p>
                ))}
            </details>
          </>
        )}
        <button className="b2 soft press" type="button" disabled={busy} onClick={() => void run()}>
          {missionsText("refreshUsage")}
        </button>
      </section>
      {error && <p role="alert">{error}</p>}
      {confirmation && !stale && <p role="status">{confirmation}</p>}
      {stale && data && (
        <section className="detail-card">
          <p role="alert">{missionsText("changedBudget")}</p>
          <div className="detail-actions">
            <button
              type="button"
              className="b2 soft press"
              disabled={busy}
              onClick={() => setEdit(undefined)}
            >
              {missionsText("takeLatest")}
            </button>
            <button
              type="button"
              className="b2 soft press"
              disabled={busy}
              onClick={() => patch({ expected: data.revision })}
            >
              {missionsText("keepDraft")}
            </button>
          </div>
        </section>
      )}
      <section className="detail-card">
        <strong>{missionsText("define")}</strong>
        <label>
          {missionsText("unit")}
          <select
            disabled={!data || busy}
            value={draft.unit}
            onChange={(e) => patch({ unit: e.target.value })}
          >
            {[
              ...new Set([
                "tokens",
                "EUR",
                "USD",
                draft.unit,
                ...(data?.costs.map((c) => c.currency) ?? []),
              ]),
            ].map((unit) => (
              <option key={unit} value={unit}>
                {tag(unit)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {missionsText("limit")}
          <input
            type="text"
            inputMode="decimal"
            disabled={!data || busy}
            maxLength={22}
            value={draft.value}
            onChange={(e) => patch({ value: e.target.value })}
          />
        </label>
        <label className="check-line">
          <input
            type="checkbox"
            disabled={!data || busy}
            checked={draft.descendants}
            onChange={(e) => patch({ descendants: e.target.checked })}
          />
          {missionsText("delegates")}
        </label>
        <p>{missionsText("scope", count("threads", scope.length))}</p>
        <details>
          <summary>{missionsText("editScope")}</summary>
          <label>
            {missionsText("search")}
            <input value={filter} onChange={(e) => search(e.target.value)} />
          </label>
          {candidates.slice(0, size).map((t) => (
            <label key={t.id} className="check-line">
              <input
                type="checkbox"
                disabled={!data || busy}
                checked={scope.includes(t.id)}
                onChange={(e) =>
                  patch({
                    include: e.target.checked
                      ? [...draft.include, t.id]
                      : draft.include.filter((id) => id !== t.id),
                    exclude: e.target.checked
                      ? draft.exclude.filter((id) => id !== t.id)
                      : [...draft.exclude, t.id],
                  })
                }
              />
              {t.title} · {t.id.slice(-6)}
            </label>
          ))}
          {candidates.length > size && (
            <button type="button" className="b2 soft press" onClick={() => showMore(size + 25)}>
              {missionsText("more")}
            </button>
          )}
        </details>
        {!valid && !!draft.value && <p>{missionsText("positive")}</p>}
        <div className="detail-actions">
          <button
            type="button"
            className="b2 ink press"
            disabled={!data || !valid || busy || stale}
            onClick={() => void save()}
          >
            {missionsText("save")}
          </button>
          {rule && (
            <button
              type="button"
              className="b2 soft press"
              disabled={busy || stale}
              onClick={() => void save(true)}
            >
              {missionsText("remove")}
            </button>
          )}
        </div>
      </section>
    </>
  );
}
