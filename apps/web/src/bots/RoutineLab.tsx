import { botsText } from "../i18n/messages/bots.ts";
import { tr } from "../i18n/text.ts";
import { region } from "../i18n/locale.ts";
import type { BotRoutine } from "@moonagentic/protocol";
import { useState } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { cachedRoutines, loadRoutines, setRoutineActive } from "./data.ts";
import type { BotsEnv } from "./env.ts";
import { localDay, simulateWeek, type ScenarioJob } from "./simulation.ts";

const keyOf = (botId: string, id: string) => JSON.stringify([botId, id]);
type Base = { env: BotsEnv; botId: string };
type Target = { routine: BotRoutine };

function collect(env: BotsEnv, activate?: string) {
  const jobs: ScenarioJob[] = [],
    missing: string[] = [];
  for (const bot of env.bots) {
    const rows = bot.setup ? undefined : cachedRoutines(bot.id, env.routinesRev[bot.id] ?? 0);
    if (!rows) {
      missing.push(bot.name);
      continue;
    }
    for (const r of rows) {
      const key = keyOf(bot.id, r.id);
      jobs.push({
        key,
        owner: bot.name,
        name: r.name,
        active: r.active || key === activate,
        schedule: r.schedule,
        next: r.next,
        recipient: botsText("threadOf", bot.name),
        output: botsText("fictitiousOutput") + r.name,
      });
    }
  }
  return { jobs, missing };
}

export function RoutineSwitch({ env, botId, routine, label }: Base & Target & { label: string }) {
  const [trial, open] = useState(false);
  return (
    <>
      <button
        className="bzsw"
        role="switch"
        aria-checked={routine.active}
        aria-label={label}
        onClick={() => {
          navigator.vibrate?.(5);
          if (routine.active) setRoutineActive(botId, routine.id, false);
          else open(true);
        }}
      />
      {trial && !routine.active && (
        <RoutineLab
          env={env}
          botId={botId}
          routine={routine}
          close={() => open(false)}
          apply={() => {
            open(false);
            setRoutineActive(botId, routine.id, true, routine.revision);
          }}
        />
      )}
    </>
  );
}
export function RoutinePreview({ env, botId }: Base) {
  const [trial, open] = useState(false),
    [busy, setBusy] = useState(false),
    [read, setRead] = useState(false);
  async function readOthers() {
    setBusy(true);
    try {
      for (const bot of env.bots)
        if (!bot.setup) await loadRoutines(bot.id, env.routinesRev[bot.id] ?? 0);
      setRead(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bzcard rl">
      <button className="bzra blue" disabled={busy} onClick={() => open(true)}>
        {botsText("simulateSevenDaysOffline")}
      </button>
      <button className="bzra" disabled={busy} onClick={readOthers}>
        {busy
          ? botsText("reading")
          : read
            ? botsText("readSchedulesHermesAgain")
            : botsText("readSchedulesEveryProfileHermes")}
      </button>
      {trial && <RoutineLab env={env} botId={botId} close={() => open(false)} />}
    </div>
  );
}

function RoutineLab({
  env,
  botId,
  routine,
  close,
  apply,
}: Base & Partial<Target> & { close: () => void; apply?: () => void }) {
  const focus = routine ? keyOf(botId, routine.id) : undefined;
  const [snapshot] = useState(() => ({ ...collect(env, focus), rev: routine?.revision }));
  const [jobs, edit] = useState(snapshot.jobs);
  const [day, setDay] = useState(() => localDay(new Date()));
  const [seed, setSeed] = useState(""),
    [time, setTime] = useState("08:00");
  const [accept, confirm] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<ReturnType<typeof simulateWeek>>();
  const [selected, select] = useState("");
  const [limit, more] = useState(40);
  const reset = () => {
    setReport(undefined);
    setError("");
    confirm(false);
  };
  const patch = (key: string, change: Partial<ScenarioJob>) => {
    reset();
    edit(jobs.map((j) => (j.key === key ? { ...j, ...change } : j)));
  };
  function run() {
    reset();
    select("");
    more(40);
    try {
      setReport(simulateWeek(jobs, day, snapshot.missing, seed ? { key: seed, time } : undefined));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const rows = report?.rows.filter((r) => !selected || localDay(new Date(r.at)) === selected) ?? [];
  const missing = focus && !jobs.some((j) => j.key === focus);
  const stale = focus && (!snapshot.rev || snapshot.rev !== routine?.revision || missing);
  const options = jobs.map((j) => (
    <option key={j.key} value={j.key}>
      {j.owner} · {j.name}
    </option>
  ));
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const clock = new Intl.DateTimeFormat(region(), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "shortOffset",
  });
  return (
    <Sheet
      open
      tall
      onClose={close}
      title={botsText("routineSimulation")}
      sub={routine?.name ?? botsText("localCopySevenDays")}
    >
      <div className="detail-page">
        <p>{botsText("schedulesProjectedDevicesTimeZone", zone)}</p>
        {stale && <p role="alert">{botsText("routineHasChangedVersionUnknown")}</p>}
        <label>
          {botsText("firstDay")}
          <input
            type="date"
            value={day}
            onChange={(e) => {
              reset();
              setDay(e.target.value);
            }}
          />
        </label>
        <h4>{botsText("routinesLoaded", jobs.length)}</h4>
        {jobs.map((j) => (
          <details key={j.key} className="detail-card" open={j.key === focus}>
            <summary>
              {j.owner} · {j.name} · {j.active ? botsText("simulated") : botsText("paused")}
            </summary>
            <p>{j.schedule}</p>
            <label className="check-line">
              <input
                type="checkbox"
                checked={j.active}
                disabled={j.key === focus}
                onChange={(e) => patch(j.key, { active: e.target.checked })}
              />
              {botsText("includeTrial")}
            </label>
            <label>
              {botsText("fictitiousRecipient")}
              <input
                maxLength={100}
                value={j.recipient}
                onChange={(e) => patch(j.key, { recipient: e.target.value })}
              />
            </label>
            <label>
              {botsText("fictitiousOutput2")}
              <input
                maxLength={160}
                value={j.output}
                onChange={(e) => patch(j.key, { output: e.target.value })}
              />
            </label>
            <label>
              {botsText("triggerNext")}
              <select
                value={j.follow ?? ""}
                onChange={(e) => patch(j.key, { follow: e.target.value || undefined })}
              >
                <option value="">{botsText("noHandOff")}</option>
                {options}
              </select>
            </label>
          </details>
        ))}
        <label>
          {botsText("fictitiousEventFirstDay")}
          <select
            value={seed}
            onChange={(e) => {
              reset();
              setSeed(e.target.value);
            }}
          >
            <option value="">{botsText("schedulesOnly")}</option>
            {options}
          </select>
        </label>
        {seed && (
          <label>
            {botsText("eventTime")}
            <input
              type="time"
              value={time}
              onChange={(e) => {
                reset();
                setTime(e.target.value);
              }}
            />
          </label>
        )}
        <button type="button" className="b2 ink press" disabled={!day} onClick={run}>
          {botsText("simulateWithoutSending")}
        </button>
        {error && <p role="alert">{error}</p>}
        {report && (
          <>
            <h3 role="status">{botsText("fictitiousStepsOverSevenDays", report.rows.length)}</h3>
            {report.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
            <label>
              {botsText("simulatedDay")}
              <select
                value={selected}
                onChange={(e) => {
                  select(e.target.value);
                  more(40);
                }}
              >
                <option value="">{botsText("wholeWeek")}</option>
                {report.days.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </label>
            {!rows.length && <p>{botsText("noEventPlannedChosenPeriod")}</p>}
            {rows.slice(0, limit).map((r, i) => (
              <section className="detail-card" key={i}>
                <small>
                  {clock.format(r.at)} · {r.from ?? botsText("schedule")}
                </small>
                <h4>
                  {r.job} → {r.recipient}
                </h4>
                <p>{r.output}</p>
                {r.overlap && (
                  <p>{r.duplicate ? botsText("possibleDuplicate") : botsText("overlap")}</p>
                )}
              </section>
            ))}
            {rows.length > limit && (
              <button type="button" className="b2 soft press" onClick={() => more(limit + 40)}>
                {tr("decisionMore")}
              </button>
            )}
            {apply && !error && !stale && !report.rows.some((r) => r.key === focus) && (
              <p role="status">{botsText("noStepOverTheseSeven")}</p>
            )}
            {apply && !error && !stale && (
              <>
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={accept}
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  {botsText("iCheckedTrialOnlyReal", routine?.name)}
                </label>
                <button type="button" className="b2 ink press" disabled={!accept} onClick={apply}>
                  {botsText("turnHermes")}
                </button>
              </>
            )}
          </>
        )}
        <button type="button" className="b2 soft press" onClick={close}>
          {botsText("closeWithoutTurning")}
        </button>
      </div>
    </Sheet>
  );
}
