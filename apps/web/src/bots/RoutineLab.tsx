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
        recipient: "Fil de " + bot.name,
        output: "Sortie fictive · " + r.name,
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
        Simuler sept jours hors ligne
      </button>
      <button className="bzra" disabled={busy} onClick={readOthers}>
        {busy
          ? "Lecture…"
          : read
            ? "Relire les horaires dans Hermes"
            : "Lire les horaires de tous les profils dans Hermes"}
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
      title="Simulation des routines"
      sub={routine?.name ?? "Copie locale · sept jours"}
    >
      <div className="detail-page">
        <p>
          Les horaires sont projetés dans le fuseau de cet appareil ({zone}). Les sorties,
          destinataires et enchaînements sont fictifs et modifiables pour cet essai. Aucun appel de
          bot ni envoi. Hermes peut se comporter autrement.
        </p>
        {stale && (
          <p role="alert">
            La routine a changé ou sa version est inconnue. Relis les horaires avant de l’activer.
          </p>
        )}
        <label>
          Premier jour
          <input
            type="date"
            value={day}
            onChange={(e) => {
              reset();
              setDay(e.target.value);
            }}
          />
        </label>
        <h4>Routines chargées · {jobs.length}</h4>
        {jobs.map((j) => (
          <details key={j.key} className="detail-card" open={j.key === focus}>
            <summary>
              {j.owner} · {j.name} · {j.active ? "simulée" : "en pause"}
            </summary>
            <p>{j.schedule}</p>
            <label className="check-line">
              <input
                type="checkbox"
                checked={j.active}
                disabled={j.key === focus}
                onChange={(e) => patch(j.key, { active: e.target.checked })}
              />
              Inclure dans l’essai
            </label>
            <label>
              Destinataire fictif
              <input
                maxLength={100}
                value={j.recipient}
                onChange={(e) => patch(j.key, { recipient: e.target.value })}
              />
            </label>
            <label>
              Sortie fictive
              <input
                maxLength={160}
                value={j.output}
                onChange={(e) => patch(j.key, { output: e.target.value })}
              />
            </label>
            <label>
              Déclencher ensuite
              <select
                value={j.follow ?? ""}
                onChange={(e) => patch(j.key, { follow: e.target.value || undefined })}
              >
                <option value="">Aucune transmission</option>
                {options}
              </select>
            </label>
          </details>
        ))}
        <label>
          Événement fictif du premier jour
          <select
            value={seed}
            onChange={(e) => {
              reset();
              setSeed(e.target.value);
            }}
          >
            <option value="">Horaires uniquement</option>
            {options}
          </select>
        </label>
        {seed && (
          <label>
            Heure de l’événement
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
          Simuler sans envoi
        </button>
        {error && <p role="alert">{error}</p>}
        {report && (
          <>
            <h3 role="status">{report.rows.length} étapes fictives sur sept jours</h3>
            {report.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
            <label>
              Jour simulé
              <select
                value={selected}
                onChange={(e) => {
                  select(e.target.value);
                  more(40);
                }}
              >
                <option value="">Toute la semaine</option>
                {report.days.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </label>
            {!rows.length && <p>Aucun événement prévu sur la période choisie.</p>}
            {rows.slice(0, limit).map((r, i) => (
              <section className="detail-card" key={i}>
                <small>
                  {clock.format(r.at)} · {r.from ?? "Horaire"}
                </small>
                <h4>
                  {r.job} → {r.recipient}
                </h4>
                <p>{r.output}</p>
                {r.overlap && <p>{r.duplicate ? "Doublon potentiel" : "Chevauchement"}</p>}
              </section>
            ))}
            {rows.length > limit && (
              <button type="button" className="b2 soft press" onClick={() => more(limit + 40)}>
                Voir la suite
              </button>
            )}
            {apply && !error && !stale && !report.rows.some((r) => r.key === focus) && (
              <p role="status">
                Aucune étape sur ces sept jours pour cette routine (par exemple un rythme mensuel ou
                une date ultérieure). Tu peux ajouter un événement fictif pour tester un
                enchaînement ou confirmer l’activation.
              </p>
            )}
            {apply && !error && !stale && (
              <>
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={accept}
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  J’ai vérifié cet essai. Seule la routine réelle « {routine?.name} » sera activée
                  avec ses réglages d’origine.
                </label>
                <button type="button" className="b2 ink press" disabled={!accept} onClick={apply}>
                  Activer dans Hermes
                </button>
              </>
            )}
          </>
        )}
        <button type="button" className="b2 soft press" onClick={close}>
          Fermer sans activer
        </button>
      </div>
    </Sheet>
  );
}
