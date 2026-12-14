import type { ReviewFile } from "@moonagentic/protocol";
import type { State } from "./state.ts";

export interface ReviewView {
  tab: "files" | "changes";
  shown?: string;
  selected: string[];
  incomplete?: boolean;
  reader?: boolean;
}
export interface WindowView {
  thread?: string;
  project?: string;
  overview: boolean;
  pane: boolean;
  side?: string;
  plan: boolean;
  settings?: "general" | "memory" | "env" | "usage" | "advanced";
  review?: ReviewView;
  threadSettings?: boolean;
}
type Current = Pick<State, "projects" | "threads" | "requests" | "questions">;
export interface Before extends WindowView {
  at: number;
  running: number;
  pending: number;
  uncertain: number;
}
export interface Restored {
  view?: WindowView;
  message: string;
}
const totals = (s: Current) => ({
  running: s.threads.filter((t) => t.status === "running").length,
  pending: s.requests.length + s.questions.length,
});
export function checkpoint(
  s: Current,
  view: WindowView,
  uncertain: number,
  at = Date.now(),
): Before {
  return { ...view, ...totals(s), at, uncertain };
}
const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const key = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 200;
const digest = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
// Only manual batches are kept in this tab, independently for each thread.
// The same fingerprints as desktop resume exclude changed or renamed files.
// No file names, code, message or authority to push are persisted.
const batchKey = (thread: string) => "moonagentic.commit-batch." + thread;
const emptyBatch = (): ReviewView => ({ tab: "changes", selected: [], incomplete: true });
export function readCommitBatch(thread: string): ReviewView | undefined {
  try {
    const raw = sessionStorage.getItem(batchKey(thread));
    if (raw === null) return;
    if (raw.length > 40000) return emptyBatch();
    const batch = JSON.parse(raw);
    if (
      !Array.isArray(batch?.selected) ||
      batch.selected.length > 500 ||
      !batch.selected.every(digest)
    )
      return emptyBatch();
    return { tab: "changes", selected: batch.selected, incomplete: batch.incomplete === true };
  } catch {
    // When storage is blocked do not silently select everything.
    return emptyBatch();
  }
}
export function writeCommitBatch(thread: string, batch?: ReviewView) {
  try {
    if (!batch) sessionStorage.removeItem(batchKey(thread));
    else
      sessionStorage.setItem(
        batchKey(thread),
        JSON.stringify({
          selected: batch.selected.filter(digest).slice(0, 500),
          incomplete: !!batch.incomplete,
        }),
      );
  } catch {
    // Never leave an older, larger batch in storage if this write failed.
    try {
      sessionStorage.setItem(batchKey(thread), "[]");
    } catch {
      /* Storage is disabled. */
    }
  }
}

export function parseView(raw: unknown): Before | undefined {
  if (typeof raw !== "string" || raw.length > 65536) return;
  try {
    const v = JSON.parse(raw);
    if (
      !v ||
      ![v.at, v.pending, v.running, v.uncertain].every(count) ||
      ![v.pane, v.overview, v.plan].every((x) => typeof x === "boolean")
    )
      return;
    if ([v.thread, v.project, v.side].some((id) => id !== undefined && !key(id))) return;
    if (
      v.settings !== undefined &&
      !["general", "memory", "env", "usage", "advanced"].includes(v.settings)
    )
      return;
    if (v.threadSettings !== undefined && typeof v.threadSettings !== "boolean") return;
    const r = v.review;
    if (
      r !== undefined &&
      (!r ||
        !["files", "changes"].includes(r.tab) ||
        !Array.isArray(r.selected) ||
        r.selected.length > 500 ||
        !r.selected.every(digest) ||
        (r.shown !== undefined && !digest(r.shown)))
    )
      return;
    return v as Before;
  } catch {
    return;
  }
}
export function restore(
  before: Before | undefined,
  s: Current,
  thread?: string,
  project?: string,
): Restored {
  const now = totals(s);
  if (!before)
    return {
      message:
        "Le contexte précédent est indisponible. Les accès ont été revérifiés. Aucune action rejouée.",
    };
  const changes = s.threads.filter((t) => t.updatedAt > before.at).length;
  const summary =
    `Fils modifiés depuis la veille · ${changes}. Travaux actifs · ${before.running} → ${now.running}. Demandes · ${before.pending} → ${now.pending}. ` +
    (before.uncertain
      ? `Opérations sans confirmation · ${before.uncertain}. Vérifie leur résultat dans le fil. `
      : "") +
    "Aucune action rejouée.";
  const missing = (reason: string) => ({ message: reason + " " + summary });
  if (before.thread !== thread || before.project !== project)
    return missing("Destination différente. Les panneaux précédents restent fermés.");
  const open = (p?: string) =>
    !!p && s.projects.some((x) => x.id === p && !x.locked && !x.archived);
  const target = s.threads.find((t) => t.id === thread && !t.archived && open(t.projectId));
  if ((thread && !target) || (project && !open(project)))
    return missing("Cible supprimée, archivée ou verrouillée. Retrouve-la dans Projets.");
  const side =
    before.side &&
    s.threads.find((t) => t.id === before.side && !t.archived && t.projectId === project);
  const reasons: string[] = [];
  if (before.side && !side)
    reasons.push("Le deuxième fil est indisponible. Choisis un fil du projet.");
  if (before.plan && !target?.plan?.entries.length) reasons.push("Ce plan n’est plus disponible.");
  if (before.review && !target?.workspace)
    reasons.push("La branche à relire n’est plus disponible.");
  return {
    view: {
      thread,
      project,
      side: side ? side.id : undefined,
      pane: before.pane,
      overview: before.overview,
      plan: !!(before.plan && target?.plan?.entries.length),
      review: target?.workspace ? before.review : undefined,
      settings: project ? before.settings : undefined,
      threadSettings: !!(target && before.threadSettings),
    },
    message: [...reasons, summary].join(" "),
  };
}

// A filename, patch or confirmation never crosses the desktop bridge. A change of the file
// invalidates its checkmark. The diff itself can reopen on a fresh copy at the same path.
const sha = async (value: string) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
export async function fileMarks(files: ReviewFile[]) {
  return Promise.all(
    files.slice(0, 500).map(async (f) => ({
      path: f.path,
      id: await sha(f.path),
      fingerprint:
        f.truncated || f.added === null
          ? undefined
          : await sha(JSON.stringify([f.path, f.from, f.status, f.patch])),
    })),
  );
}
export type Marks = Awaited<ReturnType<typeof fileMarks>>;
export function rememberReview(
  tab: ReviewView["tab"],
  shown: string | null,
  picked: ReviewFile[],
  marks: Marks,
  reading: boolean,
): ReviewView {
  const wanted = new Set(picked.map((f) => f.path));
  const selected = marks.flatMap((m) =>
    m.fingerprint && wanted.has(m.path) ? [m.fingerprint] : [],
  );
  const target = marks.find((f) => f.path === shown)?.id;
  return {
    tab,
    shown: target,
    selected,
    incomplete: !!(shown && !target) || selected.length !== wanted.size,
    reader: reading,
  };
}
export function resumeReview(v: ReviewView, marks: Marks) {
  const chosen = new Set(v.selected);
  const selection = new Set(
    marks.filter((f) => f.fingerprint && chosen.has(f.fingerprint)).map((f) => f.path),
  );
  const shown = marks.find((m) => m.id === v.shown)?.path ?? null;
  return {
    selection,
    shown,
    message:
      v.incomplete || (v.shown && !shown) || selection.size !== chosen.size
        ? "Fichier déplacé, modifié ou invérifiable. Retrouve-le dans la liste avant de l’inclure."
        : v.reader
          ? "Choisis à nouveau le fichier à lire dans le dossier."
          : undefined,
  };
}
