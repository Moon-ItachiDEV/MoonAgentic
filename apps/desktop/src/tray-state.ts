/** The desktop never needs project names, prompts or human content for these rows. */
export interface TrayData {
  moon: "activity";
  pending: number;
  working: number;
  active: boolean;
  decision?: string;
  work?: string;
  next?: number;
}
export function activityOf(o: Record<string, unknown>): TrayData | undefined {
  const count = (n: unknown): n is number =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000;
  const id = (s: unknown): s is string =>
    typeof s === "string" && /^[a-zA-Z0-9_][\w.:-]{0,199}$/.test(s);
  if (!count(o.pending) || !count(o.working) || typeof o.active !== "boolean") return;
  if (
    o.next !== undefined &&
    (typeof o.next !== "number" || !Number.isSafeInteger(o.next) || o.next < 0 || o.next > 8.64e15)
  )
    return;
  return {
    moon: "activity",
    pending: o.pending,
    working: o.working,
    active: o.active,
    ...(o.pending && id(o.decision) ? { decision: o.decision } : {}),
    ...(o.working && id(o.work) ? { work: o.work } : {}),
    ...(typeof o.next === "number" ? { next: o.next } : {}),
  };
}

export function trayRows(data: TrayData | undefined, locked: boolean) {
  if (!data) return [];
  if (locked) return [{ label: "Session verrouillée", target: undefined }];
  const rows = [
    { label: "Décisions en attente · " + data.pending, target: data.decision },
    { label: "Travaux en cours · " + data.working, target: data.work },
  ];
  rows.push({
    label: data.next
      ? "Prochaine échéance · " +
        new Date(data.next).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })
      : "Aucune échéance prévue",
    target: data.next ? "/planner" : undefined,
  });
  return rows;
}
