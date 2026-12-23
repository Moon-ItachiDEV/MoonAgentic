import { studioText } from "../i18n/messages/studio.ts";
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface TextArea {
  label: string;
  lines: Rect[];
}
export interface Frame {
  id: string;
  asset: string;
  threadId: string;
  version: string;
  name: string;
  source: string;
  width: number;
  height: number;
  theme: "clair" | "sombre";
  environment: string;
  state: string;
  at: number;
  digest: string;
  png: Blob;
  text?: TextArea[];
  overflow?: number;
}
/** The theme a capture was drawn in, in the language of the interface. */
export const themeText = (theme: Frame["theme"]) =>
  studioText(theme === "clair" ? "light" : "dark");
export interface Pin {
  id: string;
  frame: string;
  area: Rect;
  note: string;
  at: number;
  /** A new confirmed observation on another version. Originals never move. */
  prior?: string;
}
export interface Ballot {
  who: string;
  order: string[];
  picks: (string | null)[];
  winner: string | null;
  at: number;
}
export interface Trial {
  id: string;
  frames: string[];
  criteria: string[];
  votes: Ballot[];
  decision?: { frame: string; note: string; at: number };
}
export interface Board {
  revision: number;
  frames: Frame[];
  pins: Pin[];
  trials: Trial[];
}
export function emptyBoard(): Board {
  return { revision: 0, frames: [], pins: [], trials: [] };
}
export function format(f: Frame) {
  return [f.width + " × " + f.height, themeText(f.theme), f.environment, f.state].join(" · ");
}
export function comparable(a: Frame, b: Frame) {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.environment === b.environment &&
    a.state === b.state &&
    a.theme === b.theme
  );
}
function intersection(a: Rect, b: Rect) {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x,
    height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0.5 && height > 0.5 ? { x, y, width, height } : undefined;
}
export function collisions(zones: TextArea[]) {
  const pairs: { first: string; second: string; area: Rect }[] = [];
  for (const [i, a] of zones.entries())
    for (let j = i + 1; j < zones.length; j++) {
      const b = zones[j]!;
      let overlap;
      for (const left of a.lines) {
        for (const right of b.lines) {
          overlap = intersection(left, right);
          if (overlap) break;
        }
        if (overlap) break;
      }
      if (overlap) pairs.push({ first: a.label, second: b.label, area: overlap });
    }
  return pairs;
}
export function addPin(board: Board, pin: Pin, confirmed = false) {
  const f = board.frames.find((f) => f.id === pin.frame);
  const { x, y, width, height } = pin.area;
  if (
    !f ||
    !pin.note.trim() ||
    pin.note.length > 2000 ||
    ![x, y, width, height].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    x + width > f.width ||
    y + height > f.height ||
    board.pins.some((p) => p.id === pin.id)
  )
    throw Error(studioText("checkAreaComment"));
  if (pin.prior) {
    const before = board.pins.find((p) => p.id === pin.prior),
      source = board.frames.find((f) => f.id === before?.frame);
    if (!confirmed || !source || source.asset !== f.asset || source.id === f.id)
      throw Error(studioText("confirmNewPositionTargetCapture"));
  }
  return { ...board, pins: [...board.pins, pin] };
}
export function noteText(board: Board, chosen: ReadonlySet<string>, threadId: string) {
  return board.pins
    .flatMap((p) => {
      const f = board.frames.find((f) => f.id === p.frame);
      if (!chosen.has(p.id) || !f || f.threadId !== threadId) return [];
      const a = p.area;
      return [
        `${f.name} · ${f.version} · ${format(f)}\nCapture ${f.digest.slice(0, 12)} · zone (${a.x}, ${a.y}) ${a.width} × ${a.height} px\n${p.note}`,
      ];
    })
    .join("\n\n");
}
export function shuffle(
  ids: string[],
  random = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 4294967296,
) {
  const result = [...ids];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const item = result[j]!;
    result[j] = result[i]!;
    result[i] = item;
  }
  return result;
}
export function createTrial(id: string, frames: Frame[], criteria: string[]): Trial {
  const labels = criteria.map((t) => t.trim()).filter(Boolean);
  if (
    frames.length < 2 ||
    frames.length > 4 ||
    new Set(frames.map((f) => f.id)).size !== frames.length ||
    frames.some((f) => !comparable(f, frames[0]!))
  )
    throw Error(studioText("select24VariantsSame"));
  if (!labels.length || labels.length > 12 || new Set(labels).size !== labels.length)
    throw Error(studioText("enter112DifferentTasks"));
  return { id, frames: frames.map((f) => f.id), criteria: labels, votes: [] };
}
export function cast(trial: Trial, vote: Ballot): Trial {
  if (
    trial.decision ||
    !vote.who.trim() ||
    trial.votes.some((v) => v.who.trim().toLowerCase() === vote.who.trim().toLowerCase()) ||
    vote.picks.length !== trial.criteria.length ||
    vote.order.length !== trial.frames.length ||
    trial.frames.some((f) => !vote.order.includes(f)) ||
    [...vote.picks, vote.winner].some((n) => n !== null && !trial.frames.includes(n))
  )
    throw Error(studioText("checkPseudonymEachAnswerOne"));
  return { ...trial, votes: [...trial.votes, vote] };
}
export function tally(trial: Trial) {
  return [...trial.criteria, studioText("overallPreference")].map((label, i) => {
    const values = trial.votes.map((v) => (i === trial.criteria.length ? v.winner : v.picks[i]!));
    const counts = trial.frames.map((frame) => ({
      frame,
      votes: values.filter((f) => f === frame).length,
    }));
    return {
      label,
      counts,
      abstentions: values.filter((f) => f === null).length,
      disputed: counts.filter((c) => c.votes > 0).length > 1,
    };
  });
}
