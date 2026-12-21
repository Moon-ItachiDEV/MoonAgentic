/** No Hermes/connection imports. Outputs and links belong to the scenario, never
 * extracted as executable instructions from a prompt. Local civil dates handle DST. */
export interface ScenarioJob {
  key: string;
  name: string;
  owner: string;
  active: boolean;
  schedule: string;
  next?: number;
  recipient: string;
  output: string;
  follow?: string;
}
export interface Projection {
  key: string;
  at: number;
  job: string;
  from?: string;
  recipient: string;
  output: string;
  overlap?: boolean;
  duplicate?: boolean;
}
export const MAX_STEPS = 6;
const MAX_EVENTS = 12000;
const CRON_MACROS: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
};
const MONTH_NAMES: Record<string, string> = {
  jan: "1",
  feb: "2",
  mar: "3",
  apr: "4",
  may: "5",
  jun: "6",
  jul: "7",
  aug: "8",
  sep: "9",
  oct: "10",
  nov: "11",
  dec: "12",
};
const WEEK_NAMES: Record<string, string> = {
  sun: "0",
  mon: "1",
  tue: "2",
  wed: "3",
  thu: "4",
  fri: "5",
  sat: "6",
};
function field(s: string, lo: number, hi: number, names?: Record<string, string>) {
  const result = new Set<number>();
  for (const rawPart of s.split(",")) {
    const part = names
      ? rawPart.replace(/[a-z]{3}/gi, (m) => names[m.toLowerCase()] ?? m)
      : rawPart;
    const spec = /^(\*|\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(part);
    if (!spec || (spec[1] === "*" && spec[2])) return;
    const from = spec[1] === "*" ? lo : Number(spec[1]);
    const to = spec[2] ? Number(spec[2]) : spec[1] === "*" || spec[3] ? hi : from;
    const step = Number(spec[3] ?? 1);
    if (!step || from < lo || to > hi || from > to) return;
    for (let n = from; n <= to; n += step) result.add(n);
  }
  return result;
}
const minute = 60_000;

// Date.parse normalizes 31 February and nonexistent local clock readings.
// Only project a one-shot if its declared calendar date and time are real.
function instant(raw: string) {
  const match =
    /^(\d{4}-\d\d-\d\d)[t ]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(z|[+-]\d\d:?\d\d)?$/.exec(
      raw,
    );
  if (!match) return;
  const at = new Date(raw.replace(" ", "t"));
  if (!Number.isFinite(at.getTime())) return;
  const date = new Date(match[1] + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]) return;
  if (
    !match[4] &&
    (localDay(at) !== match[1] ||
      at.getHours() !== Number(match[2]) ||
      at.getMinutes() !== Number(match[3]))
  )
    return;
  return at.getTime();
}
function times(job: ScenarioJob, start: number, stop: number, warn: (s: string) => void) {
  const raw = job.schedule.trim().toLowerCase();
  const every = /^(?:every\s+)?(\d{1,6})\s*(m|min|mins|minutes?|h|hrs?|hours?|d|days?)$/.exec(raw);
  const when: number[] = [];
  if (every && Number(every[1]) > 0) {
    const stride = Number(every[1]) * minute * ({ h: 60, d: 1440 }[every[2]![0]!] ?? 1);
    const anchor = job.next ?? start;
    if (!job.next) warn("Intervalle sans origine connue, calculé depuis minuit.");
    for (
      let at = anchor + Math.max(0, Math.ceil((start - anchor) / stride)) * stride;
      at < stop;
      at += stride
    )
      when.push(at);
    return when;
  }
  const at = instant(raw);
  if (at !== undefined) return at >= start && at < stop ? [at] : [];
  const expanded = CRON_MACROS[raw] ?? raw;
  const fields = expanded.length <= 128 ? expanded.split(/\s+/) : [];
  if (fields.length === 5) {
    const fieldNames = [undefined, undefined, undefined, MONTH_NAMES, WEEK_NAMES];
    const [mins, hours, days, months, weeks] = fields.map((f, i) =>
      field(f, [0, 0, 1, 1, 0][i]!, [59, 23, 31, 12, 7][i]!, fieldNames[i]),
    );
    if (mins && hours && days && months && weeks) {
      // Test each real minute, including the repeated hour when the clock goes back.
      for (let at = start; at < stop; at += minute) {
        const d = new Date(at);
        if (!mins.has(d.getMinutes()) || !hours.has(d.getHours()) || !months.has(d.getMonth() + 1))
          continue;
        const week = weeks.has(d.getDay()) || (d.getDay() === 0 && weeks.has(7));
        const day = days.has(d.getDate());
        if (fields[2] === "*" || fields[4] === "*" ? week && day : week || day) when.push(at);
      }
      if (!job.next) warn("Prochaine exécution non confirmée par Hermes, horaire extrapolé.");
      return when;
    }
  }
  warn("Horaire non interprété. Seule la prochaine date connue peut être simulée.");
  return job.next && job.next >= start && job.next < stop ? [job.next] : [];
}
export function localDay(date: Date) {
  return (
    date.getFullYear() +
    "-" +
    String(date.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(date.getDate()).padStart(2, "0")
  );
}
export function simulateWeek(
  jobs: ScenarioJob[],
  day: string,
  missing: string[] = [],
  seed?: { key: string; time: string },
) {
  const start = new Date(day + "T00:00:00");
  if (!Number.isFinite(start.getTime()) || localDay(start) !== day)
    throw new Error("Choisis un jour de départ valide.");
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    return localDay(d);
  });
  const warnings = new Set(
    missing.map(
      (label) => label + " · Profil absent ou horaires non chargés. Aucun événement supposé.",
    ),
  );
  if (start.getTimezoneOffset() !== end.getTimezoneOffset())
    warnings.add(
      "Changement d’heure cette semaine. Une heure locale peut être absente ou se répéter. Vérifie le décalage UTC indiqué.",
    );
  const indexed = new Map(jobs.map((job) => [job.key, job]));
  const rows: Projection[] = [];
  const label = (job: ScenarioJob) => job.owner + " · " + job.name;
  let truncated = false;
  const emit = (first: ScenarioJob, at: number, trigger?: string) => {
    const visited = new Set<string>();
    let job: ScenarioJob | undefined = first;
    let from = trigger;
    while (job) {
      if (visited.has(job.key)) {
        warnings.add(
          label(first) + " · Boucle arrêtée avant une deuxième visite de " + label(job) + ".",
        );
        return;
      }
      if (visited.size >= MAX_STEPS) {
        warnings.add(label(first) + " · Enchaînement limité à " + MAX_STEPS + " étapes.");
        return;
      }
      if (!job.active) {
        warnings.add(label(job) + " · Routine en pause, transmission fictive interrompue.");
        return;
      }
      if (rows.length >= MAX_EVENTS) {
        truncated = true;
        return;
      }
      visited.add(job.key);
      rows.push({
        key: job.key,
        at,
        job: label(job),
        from,
        recipient: job.recipient,
        output: job.output,
      });
      if (!job.follow) return;
      const target = indexed.get(job.follow);
      if (!target) {
        warnings.add(label(job) + " · Routine destinataire absente.");
        return;
      }
      from = label(job);
      job = target;
    }
  };
  if (seed) {
    const chosen = indexed.get(seed.key);
    const at = instant(day + "t" + seed.time);
    if (!chosen || !/^\d\d:\d\d$/.test(seed.time)) throw new Error("Vérifie l’événement fictif.");
    if (at === undefined)
      throw new Error("Cette heure n’existe pas ce jour-là dans le fuseau de l’appareil.");
    emit(chosen, at, "Événement fictif");
  }
  for (const job of jobs.slice(0, 120)) {
    if (!job.active) continue;
    const schedule = times(job, start.getTime(), end.getTime(), (s) =>
      warnings.add(label(job) + " · " + s),
    );
    for (const at of schedule) {
      emit(job, at);
      if (truncated) break;
    }
    if (truncated) break;
  }
  if (truncated || jobs.length > 120)
    warnings.add("Résultats partiels · maximum 120 routines et 12 000 étapes.");
  rows.sort((a, b) => a.at - b.at);
  const slots = new Map<number, Projection>();
  const deliveries = new Map<string, Projection>();
  for (const row of rows) {
    const slot = Math.floor(row.at / minute);
    const same = slots.get(slot);
    if (same) {
      row.overlap = same.overlap = true;
    }
    slots.set(slot, row);
    const key = JSON.stringify([slot, row.recipient, row.output.trim().toLowerCase()]);
    const previous = deliveries.get(key);
    if (previous) {
      row.duplicate = previous.duplicate = true;
    }
    deliveries.set(key, row);
  }
  if (rows.some((r) => r.overlap))
    warnings.add("Chevauchement · plusieurs étapes dans la même minute, transmissions comprises.");
  if (rows.some((r) => r.duplicate))
    warnings.add(
      "Doublon potentiel · même sortie fictive pour le même destinataire dans la même minute.",
    );
  return { rows, days, warnings: [...warnings], truncated: truncated || jobs.length > 120 };
}
