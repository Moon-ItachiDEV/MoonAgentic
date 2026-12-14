import type { Role } from "@moonagentic/protocol";
import { useState } from "react";
import { tr } from "../i18n/text.ts";
import { number } from "../i18n/locale.ts";
import { roleNames } from "./format.ts";
import type { Replay, Row, Summary } from "./replay.ts";
import { saveJson } from "./save.ts";

const results = {
  passed: "benchPassed",
  incorrect: "benchWrong",
  timeout: "benchTimeout",
  declined: "benchDeclined",
  missing: "benchMissing",
  error: "benchFailed",
} as const;
const fmt = (n: number) => number(n, { maximumFractionDigits: 6 });
const price = (micros: number, currency: string) => `${fmt(micros / 1e6)} ${currency}`;
function Stats({
  stats,
  label,
  attempts,
  unit,
}: {
  stats: Summary["durationMs"];
  label: string;
  attempts: number;
  unit?: string;
}) {
  const value = (n: number) => (unit ? price(n, unit) : fmt(n));
  return (
    <div>
      <b>{label}</b>
      {stats ? (
        <>
          <p>
            {tr("benchTotal", value(stats.total))} · {tr("benchCovered", stats.known, attempts)}
          </p>
          <small>
            {tr("benchSpread", value(stats.median), value(stats.mad), value(stats.p95))}
          </small>
        </>
      ) : (
        <p>{tr("benchUnknown")}</p>
      )}
    </div>
  );
}
function Card({ name, stats, open }: { name: string; stats: Summary; open: boolean }) {
  const { repeatDispersion: d, attempts } = stats;
  const errors = Object.entries(stats.failures).filter(([, n]) => n > 0);
  return (
    <section className="detail-card bench-score">
      <h3>{name}</h3>
      <p>{tr("benchQuality", stats.succeeded, attempts)}</p>
      <progress
        max={attempts}
        value={stats.succeeded}
        aria-label={tr("benchQuality", stats.succeeded, attempts)}
      />
      <div>
        <b>{tr("benchFailures", stats.failed, stats.passedTests, stats.tests)}</b>
        {errors.length > 0 && (
          <ul>
            {errors.map(([kind, count]) => (
              <li key={kind}>
                {tr(results[kind as keyof Summary["failures"]])} · {count}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <p>
          {tr("benchRepeat")} · {stats.passedByRepeat.join(" / ")}
        </p>
        {d && <small>{tr("benchSpread", fmt(d.median), fmt(d.mad), fmt(d.p95))}</small>}
      </div>
      <Stats label={tr("benchCorrection")} stats={stats.corrections} attempts={attempts} />
      <small>{tr("benchAlone", stats.autonomous)}</small>
      {open && (
        <>
          <Stats label={tr("benchTime")} stats={stats.durationMs} attempts={attempts} />
          <Stats label={tr("benchTokens")} stats={stats.tokens} attempts={attempts} />
          <b>{tr("benchCosts")}</b>
          {stats.costs.map((c) => (
            <Stats
              key={c.currency}
              label={c.currency}
              stats={c.micros}
              unit={c.currency}
              attempts={attempts}
            />
          ))}
          <small>{tr("benchUnknownCost", stats.missingCosts, attempts)}</small>
        </>
      )}
    </section>
  );
}

function Details({
  row,
  slot,
  session,
  open,
}: {
  row: Row;
  slot: string;
  session: Replay;
  open: boolean;
}) {
  const task = session.corpus.missions[row.mission - 1]!;
  const answers = open ? session.review(slot, row.mission, row.repeat) : undefined;
  const fallback = tr("benchUnknown");
  return (
    <details>
      <summary>
        {tr("benchSlot", slot)} · {tr("benchRound", row.repeat)} · {tr(results[row.result])}
      </summary>
      <p>
        {tr("benchCorrection")} · {row.corrections ?? fallback}
      </p>
      {open && (
        <>
          <p>
            {tr("benchTime")} · {row.durationMs ?? fallback}
          </p>
          <p>
            {tr("benchTokens")} · {row.tokens ?? fallback}
          </p>
          <p>
            {tr("benchCosts")} ·{" "}
            {row.expense ? price(row.expense.micros, row.expense.currency) : fallback}
          </p>
        </>
      )}
      <ol>
        {task.tests.map((test, i) => (
          <li key={i}>
            <b>
              {row.tests[i] ? "✓" : "×"} {test.question}
            </b>
            <p>{tr("benchExpectation", test.expected)}</p>
            {open && <p>{tr("benchGot", answers?.[i] ?? fallback)}</p>}
          </li>
        ))}
      </ol>
    </details>
  );
}

export function Report({ session, reset }: { session: Replay; reset: () => void }) {
  const { report, roles, corpus } = session;
  const [role, pickRole] = useState<Role>(roles[0]!);
  const [selected, pickTask] = useState(1);
  const [votes, vote] = useState<Partial<Record<Role, string>>>({});
  const [identities, reveal] = useState<ReturnType<Replay["reveal"]>>();
  const tasks = corpus.missions
    .map((task, i) => ({ ...task, id: i + 1 }))
    .filter((t) => t.role === role);
  const current = tasks.find((t) => t.id === selected) ?? tasks[0]!;
  const open = !!identities;
  return (
    <>
      <b role="status">{tr(report.source === "synthetic" ? "benchSynthetic" : "benchArchive")}</b>
      <p>
        {tr("benchCurrent", report.missions, report.repetitions)}. {tr("benchCompare")}
      </p>
      <small>
        {tr("benchFingerprint")} · <code>{report.fingerprint}</code>
      </small>
      <label>
        {tr("benchRole")}
        <select
          value={role}
          onChange={(e) => {
            pickRole(e.target.value as Role);
            pickTask(0);
          }}
        >
          {roles.map((r) => (
            <option key={r} value={r}>
              {tr(roleNames[r])}
            </option>
          ))}
        </select>
      </label>
      {!open && <small>{tr("benchPrivacy")}</small>}
      <div className="bench-cards">
        {report.results.map(({ slot, byRole }, i) => (
          <Card
            key={slot}
            open={open}
            name={tr("benchSlot", slot) + (identities ? ` · ${identities[i]!.name}` : "")}
            stats={byRole.find((s) => s.role === role)!}
          />
        ))}
      </div>
      <label>
        {tr("benchVote")}
        <select
          disabled={open}
          value={votes[role] ?? ""}
          onChange={(e) => vote({ ...votes, [role]: e.target.value })}
        >
          <option value="">{tr("benchNone")}</option>
          <option value="equal">{tr("benchEqual")}</option>
          {report.results.map(({ slot }) => (
            <option key={slot} value={slot}>
              {tr("benchSlot", slot)}
            </option>
          ))}
        </select>
      </label>
      <div className="detail-actions">
        {!open && (
          <button className="b2 ink press" onClick={() => reveal(session.reveal())}>
            {tr("benchReveal")}
          </button>
        )}
        <button className="b2 soft press" onClick={() => saveJson("rapport", { ...report, votes })}>
          {tr("benchExport")}
        </button>
      </div>
      <section className="detail-card">
        <h3>{tr("benchRaw")}</h3>
        <label>
          {tr("benchPick")}
          <select value={current.id} onChange={(e) => pickTask(Number(e.target.value))}>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.id} · {t.title}
              </option>
            ))}
          </select>
        </label>
        <p>{current.initial}</p>
        {report.results.map(({ slot, rows }) =>
          rows
            .filter((r) => r.mission === current.id)
            .map((r) => (
              <Details
                key={slot + "-" + r.mission + "-" + r.repeat}
                row={r}
                session={session}
                slot={slot}
                open={open}
              />
            )),
        )}
      </section>
      <button className="b2 soft press" onClick={reset}>
        {tr("benchAgain")}
      </button>
    </>
  );
}
