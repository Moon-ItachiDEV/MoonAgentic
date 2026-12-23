import { botsText } from "../i18n/messages/bots.ts";
// The bots' mascots: full shapes made of circles joined by their tangents (straight sides,
// round corners), all of the same area. Each shape ends as 120 points around its centre, so
// two shapes blend point by point when a bot changes look. Ported from the validated mockup.
import type { BotColor, BotShape } from "@moonagentic/protocol";

type Point = [number, number];
/** A circle: its centre and its radius. */
type Circle = [number, number, number];

const POINTS = 120;
const TAU = Math.PI * 2;

/** The outline around circles: for each direction, the farthest tangent point. */
function hull(circles: Circle[]): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < 360; i++) {
    const a = (i / 360) * TAU;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    let best = circles[0]!;
    let reach = -9;
    for (const c of circles) {
      const v = c[0] * dx + c[1] * dy + c[2];
      if (v > reach) {
        reach = v;
        best = c;
      }
    }
    points.push([best[0] + best[2] * dx, best[1] + best[2] * dy]);
  }
  return points;
}

const ring = (n: number, d: number, r: number, a0 = 0): Circle[] =>
  Array.from({ length: n }, (_, i) => {
    const a = a0 + (i / n) * TAU;
    return [d * Math.sin(a), -d * Math.cos(a), r];
  });
const dots = (circles: Circle[]): Point[][] => circles.map((c) => hull([c]));

/** How far from the centre the outline is, in direction `t`. */
function cast(polys: Point[][], t: number): number {
  const dx = Math.sin(t);
  const dy = -Math.cos(t);
  let best = 0;
  for (const P of polys) {
    for (let i = 0, n = P.length; i < n; i++) {
      const a = P[i]!;
      const b = P[(i + 1) % n]!;
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-9) continue;
      const s = (a[0] * ey - a[1] * ex) / den;
      const u = (a[0] * dy - a[1] * dx) / den;
      if (s > best && u >= -1e-7 && u <= 1 + 1e-7) best = s;
    }
  }
  return best;
}

/** The shape as 120 points, centred, smoothed `smooth` times, of the area of a unit circle. */
function build(polys: Point[][], smooth: number): Point[] {
  const M = 360;
  let r: number[] = [];
  for (let i = 0; i < M; i++) r.push(cast(polys, (i / M) * TAU));
  for (let k = 0; k < smooth; k++) {
    r = r.map((v, i) => (r[(i + M - 1) % M]! + 2 * v + r[(i + 1) % M]!) / 4);
  }
  let Q: Point[] = r.map((v, i) => {
    const t = (i / M) * TAU;
    return [v * Math.sin(t), -v * Math.cos(t)];
  });
  let x0 = 9;
  let x1 = -9;
  let y0 = 9;
  let y1 = -9;
  let area = 0;
  Q.forEach(([x, y], i) => {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
    const q = Q[(i + 1) % M]!;
    area += x * q[1] - q[0] * y;
  });
  const s = Math.sqrt(Math.PI / Math.abs(area / 2));
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  Q = Q.map(([x, y]) => [(x - cx) * s, (y - cy) * s]);
  const P: Point[] = [];
  for (let i = 0; i < POINTS; i++) {
    const t = (i / POINTS) * TAU;
    const v = cast([Q], t);
    P.push([v * Math.sin(t), -v * Math.cos(t)]);
  }
  return P;
}

/** A smooth closed path through the points (Catmull-Rom as cubic Béziers). */
export function pathOf(P: readonly Point[]): string {
  const n = P.length;
  const f = (v: number) => v.toFixed(3);
  let d = `M${f(P[0]![0])} ${f(P[0]![1])}`;
  for (let i = 0; i < n; i++) {
    const a = P[(i + n - 1) % n]!;
    const b = P[i]!;
    const c = P[(i + 1) % n]!;
    const e = P[(i + 2) % n]!;
    d += `C${f(b[0] + (c[0] - a[0]) / 6)} ${f(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)} ${f(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])} ${f(c[1])}`;
  }
  return `${d}Z`;
}

const star = (n: number, outer: number, inner: number): Point[][] => {
  const P: Point[] = [];
  for (let k = 0; k < n * 2; k++) {
    const a = (k / (n * 2)) * TAU;
    const r = k % 2 ? inner : outer;
    P.push([r * Math.sin(a), -r * Math.cos(a)]);
  }
  return [P];
};

/** Id, name, outline, smoothing, eyes when big [x, y], pose when small [angle, x, y]. */
const DEFINITIONS: [
  BotShape,
  () => string,
  () => Point[][],
  number,
  Point,
  [number, number, number],
][] = [
  ["rond", () => botsText("shapeRound"), () => dots([[0, 0, 1]]), 0, [0, 0], [-26, 0.44, -0.26]],
  [
    "nuage",
    () => botsText("shapeCloud"),
    () =>
      dots([
        [-0.5, 0.2, 0.52],
        [0.52, 0.24, 0.48],
        [-0.14, -0.3, 0.6],
        [0.4, -0.16, 0.44],
        [0, 0.28, 0.56],
      ]),
    10,
    [0, 0.04],
    [-12, 0.28, -0.2],
  ],
  [
    "carre",
    () => botsText("shapeSquare"),
    () => [
      hull([
        [-0.72, -0.72, 0.28],
        [0.72, -0.72, 0.28],
        [-0.72, 0.72, 0.28],
        [0.72, 0.72, 0.28],
      ]),
    ],
    0,
    [0, 0],
    [-22, 0.22, -0.1],
  ],
  [
    "etoile4",
    () => botsText("shapeStar"),
    () => [
      hull([
        [0, -0.84, 0.27],
        [0, 0.84, 0.27],
        [-0.34, 0, 0.38],
        [0.34, 0, 0.38],
      ]),
      hull([
        [-0.84, 0, 0.27],
        [0.84, 0, 0.27],
        [0, -0.34, 0.38],
        [0, 0.34, 0.38],
      ]),
    ],
    30,
    [0, 0],
    [-14, 0.1, -0.05],
  ],
  [
    "trefle",
    () => botsText("shapeClover"),
    () => dots(ring(4, 0.47, 0.52, 0.785)),
    8,
    [0, 0],
    [-22, 0.16, -0.12],
  ],
  [
    "galet",
    () => botsText("shapeHeart"),
    () => [
      hull([
        [-0.42, -0.25, 0.52],
        [0, 0.7, 0.22],
      ]),
      hull([
        [0.42, -0.25, 0.52],
        [0, 0.7, 0.22],
      ]),
    ],
    6,
    [0, -0.12],
    [-24, 0.2, -0.22],
  ],
  [
    "fleur",
    () => botsText("shapeFlower"),
    () => dots([...ring(5, 0.56, 0.44), [0, 0, 0.5]]),
    8,
    [0, 0],
    [-18, 0.14, -0.08],
  ],
  [
    "goutte",
    () => botsText("shapeDrop"),
    () => [
      hull([
        [0, 0.28, 0.86],
        [0, -0.76, 0.15],
      ]),
    ],
    0,
    [0, 0.22],
    [-24, 0.2, 0.12],
  ],
  [
    "pilule",
    () => botsText("shapePill"),
    () => [
      hull([
        [-0.42, 0, 0.66],
        [0.42, 0, 0.66],
      ]),
    ],
    0,
    [0, 0],
    [-16, 0.36, -0.12],
  ],
  ["triangle", () => "Triangle", () => [hull(ring(3, 0.76, 0.36))], 0, [0, 0.2], [-28, 0.1, 0.1]],
  [
    "maison",
    () => botsText("shapeHouse"),
    () => [
      hull([
        [-0.6, 0.66, 0.24],
        [0.6, 0.66, 0.24],
        [-0.6, -0.1, 0.24],
        [0.6, -0.1, 0.24],
        [0, -0.76, 0.24],
      ]),
    ],
    0,
    [0, 0.14],
    [-20, 0.12, 0.12],
  ],
  ["soleil", () => botsText("shapeSun"), () => star(8, 1.1, 0.8), 40, [0, 0], [-14, 0.1, -0.05]],
  [
    "hexa",
    () => botsText("shapeHexagon"),
    () => [hull(ring(6, 0.8, 0.24))],
    0,
    [0, 0],
    [-16, 0.12, -0.05],
  ],
];

export interface ShapeInfo {
  id: BotShape;
  label: () => string;
  /** Its 120 points, for blending into another shape. */
  points: Point[];
  /** Its path, as SVG draws it. */
  d: string;
  /** Where its eyes are when it is big. */
  eye: Point;
  /** How it leans and where it looks when small: [angle, x, y]. */
  pose: [number, number, number];
}

let built: Map<BotShape, ShapeInfo> | undefined;

/** Every shape, in the order the « Créer un nouveau bot » sheet lists them. Built once. */
export function shapes(): ShapeInfo[] {
  built ??= new Map(
    DEFINITIONS.map(([id, label, polys, smooth, eye, pose]) => {
      const points = build(polys(), smooth);
      return [id, { id, label, points, d: pathOf(points), eye, pose }];
    }),
  );
  return [...built.values()];
}

export function shapeOf(id: BotShape | undefined): ShapeInfo {
  shapes();
  return built!.get(id ?? "rond") ?? built!.get("rond")!;
}

export const COLORS: [BotColor, () => string][] = [
  ["noir", () => botsText("colorBlack")],
  ["brun", () => botsText("colorBrown")],
  ["rouge", () => botsText("colorRed")],
  ["orange", () => botsText("colorOrange")],
  ["ambre", () => botsText("colorAmber")],
  ["jaune", () => botsText("colorYellow")],
  ["vert", () => botsText("colorGreen")],
  ["menthe", () => botsText("colorMint")],
  ["bleu", () => botsText("colorBlue")],
  ["violet", () => botsText("colorPurple")],
  ["rose", () => botsText("colorPink")],
  ["gris", () => botsText("colorGrey")],
];

/** How big a mascot is drawn: big (centred, straight eyes), an icon in a grid, a small face. */
export type MascotSize = "big" | "ic" | "av";

/** Where the eyes are: centred and straight when big; small, it leans and looks up right. */
export function eyesOf(shape: BotShape, size: MascotSize): [number, number, number, number] {
  const s = shapeOf(shape);
  return size === "big" ? [s.eye[0], s.eye[1], 0, 1.32] : [s.pose[1], s.pose[2], -3, 1.3];
}

export function poseOf(shape: BotShape, size: MascotSize): number {
  return size === "big" ? 0 : shapeOf(shape).pose[0];
}

/** The bot's colour, as the mascot and its page take it. */
export const tintOf = (color: BotColor): Record<string, string> => ({
  "--bc": `var(--bk-${color})`,
  "--be": `var(--bke-${color},#fff)`,
});
