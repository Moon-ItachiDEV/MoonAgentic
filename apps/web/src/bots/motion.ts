// A mascot alive: born from a dot, it blends from one shape into another, leans, blinks, smiles
// and looks around, as in the validated mockup. It writes the SVG of its element itself, a
// frame at a time, and stops once the element leaves the page.
import type { BotShape } from "@moonagentic/protocol";
import { isPageHidden, onPageVisibility } from "../visibility.ts";
import { eyesOf, type MascotSize, pathOf, poseOf, shapeOf } from "./shapes.ts";

type Point = [number, number];

/** What a mascot does: lives quietly, is born (a new bot's sheet), or thinks (a bot at work). */
export type MascotKind = "idle" | "hero" | "think";

/** What the page can ask of a living mascot. */
export interface MascotApi {
  /** Blends into another shape, leaning and bouncing as it does. */
  set(shape: BotShape): void;
  /** Smiles (arcs for eyes), or opens its eyes again. */
  eye(smile: boolean): void;
  /** A small jump; stronger with a larger `k`. */
  hop(k?: number): void;
  /** Looks that way for a moment. */
  look(x: number, y: number, ms?: number): void;
  /** Took a new colour: bounces, turns a little, smiles. */
  tint(): void;
}

/** True when the user asked the system for less motion: the mascot stays still. */
export const calm = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A spring: where `x` goes towards `target`, with its speed `v`. */
const spring = (
  x: number,
  v: number,
  target: number,
  k: number,
  damping: number,
  dt: number,
): [number, number] => {
  const speed = v + ((target - x) * k - v * damping) * dt;
  return [x + speed * dt, speed];
};

/**
 * Brings the mascot drawn in `el` to life (see `BotMascot`): its shape, its lean and its eyes
 * are written on each frame. Returns its controls, and how to stop it.
 */
export function animate(
  el: HTMLElement,
  kind: MascotKind,
  size: MascotSize,
  shape: BotShape,
): { api: MascotApi; stop: () => void } {
  const still = calm();
  const body = el.querySelector(".blb");
  const path = el.querySelector(".blp");
  const eyes = el.querySelector(".ble");
  const sats = [...el.querySelectorAll(".bls")];
  const rings = [...el.querySelectorAll(".blo1,.blo2")];
  const R = Math.random;
  const now = performance.now();
  const first = shapeOf(shape).points;
  const st = {
    sh: shape,
    from: first as Point[],
    to: first as Point[],
    P: first as Point[],
    mt: 1,
    m0: 0,
    rot: 0,
    rotV: 0,
    rotT: 0,
    sc: 1,
    scV: 0,
    scT: 1,
    lx: 0,
    ly: 0,
    lxT: 0,
    lyT: 0,
    eo: 1,
    eoT: 1,
    arcs: el.classList.contains("arcs"),
    swap: null as boolean | null,
    smile: 0,
    blink: 0,
    back: 0,
    next: now + 700 + R() * 900,
    mood: kind === "think" ? "think" : "idle",
    born: now,
    grown: true,
    side: 1,
  };
  const setD = (P: Point[]) => {
    const d = pathOf(P);
    path?.setAttribute("d", d);
    for (const ring of rings) ring.setAttribute("d", d);
  };
  // What the element shows may be an older shape (the same element brought to life again).
  setD(st.P);
  if (kind === "hero" && !still) {
    // Born from a dot: small, eyes shut, round, then it grows into its shape.
    st.grown = false;
    st.sc = st.scT = 0.13;
    st.eo = st.eoT = 0;
    st.from = shapeOf("rond").points;
    st.P = st.from;
    st.mt = 0;
    st.m0 = Number.MAX_SAFE_INTEGER;
    setD(st.P);
  }
  const api: MascotApi = {
    set(sh) {
      if (sh === st.sh) return;
      const t = performance.now();
      st.from = st.P;
      st.to = shapeOf(sh).points;
      st.sh = sh;
      el.dataset.sh = sh;
      st.mt = 0;
      st.m0 = t;
      st.side = R() < 0.5 ? -1 : 1;
      st.rotT = st.side * (0.2 + R() * 0.22);
      st.lxT = st.side * 0.1;
      st.scV += 3.4;
      st.back = t + 640;
      api.eye(R() < 0.35);
      if (still) {
        st.mt = 1;
        st.P = st.to;
        setD(st.P);
      }
    },
    eye(smile) {
      st.smile = smile ? performance.now() + 1300 : 0;
      if (smile === st.arcs || still) {
        el.classList.toggle("arcs", smile && !still);
        st.arcs = smile && !still;
        return;
      }
      // The eyes close, then open on the other look.
      st.swap = smile;
      st.eoT = 0.04;
    },
    hop(k) {
      st.scV += k || 2.4;
    },
    look(x, y, ms) {
      st.lxT = x;
      st.lyT = y;
      st.back = performance.now() + (ms || 700);
      st.next = st.back + 500;
    },
    tint() {
      st.scV += 2.6;
      st.rotV += (R() - 0.5) * 6;
      api.eye(true);
    },
  };
  if (still) return { api, stop: () => undefined };

  let last = now;
  let frameId = 0;
  let stopped = false;
  let onScreen = true;
  let lastBodyTransform = "";
  let lastEyesTransform = "";

  const canRun = () => !stopped && el.isConnected && onScreen && !isPageHidden();
  const schedule = () => {
    if (!frameId && canRun()) frameId = requestAnimationFrame(frame);
  };
  const pause = () => {
    if (frameId) {
      cancelAnimationFrame(frameId);
      frameId = 0;
    }
  };

  const frame = (t: number) => {
    frameId = 0;
    if (!canRun()) return;
    const elapsed = t - last;
    // Cap mascot animation at ~30 FPS (32ms) except during active birth/morph bursts.
    const active = st.mt < 1 || !st.grown || (kind === "hero" && t - st.born < 900);
    if (!active && elapsed < 32) {
      schedule();
      return;
    }
    const dt = Math.min(0.05, Math.max(0, elapsed) / 1000);
    last = t;
    const age = t - st.born;
    if (!st.grown && age > 560) {
      st.grown = true;
      st.scT = 1;
      st.scV = 5;
      st.m0 = t;
      st.eoT = 1;
      st.side = R() < 0.5 ? -1 : 1;
      st.rotT = st.side * 0.2;
      st.back = t + 760;
      st.next = t + 1700;
    }
    if (st.mt < 1 && t >= st.m0) {
      st.mt = Math.min(1, (t - st.m0) / 440);
      const e = 1 - Math.pow(1 - st.mt, 3);
      st.P = st.from.map((p, i) => {
        const q = st.to[i]!;
        return [p[0] + (q[0] - p[0]) * e, p[1] + (q[1] - p[1]) * e];
      });
      setD(st.P);
    }
    if (st.back && t > st.back) {
      st.back = 0;
      st.rotT = 0;
      st.lxT = 0;
      st.lyT = 0;
    }
    if (st.blink && t > st.blink) {
      st.blink = 0;
      st.eoT = 1;
    }
    if (st.smile && t > st.smile && st.swap === null) api.eye(false);
    if (st.grown && t > st.next) {
      const r = R();
      if (st.mood === "think") {
        // At work: it looks from one side to the other, up, as one who thinks.
        st.side = -st.side;
        st.lxT = st.side * 0.15;
        st.lyT = -0.1;
        st.rotT = st.side * 0.07;
        if (st.arcs) api.eye(false);
        st.next = t + 620 + R() * 300;
        if (r < 0.25) {
          st.eoT = 0.04;
          st.blink = t + 110;
        }
      } else {
        if (r < 0.3) {
          st.side = R() < 0.5 ? -1 : 1;
          st.rotT = st.side * (0.12 + R() * 0.2);
          st.lxT = st.side * 0.11;
          st.lyT = -0.03;
          st.back = t + 800 + R() * 500;
        } else if (r < 0.5) {
          st.eoT = 0.04;
          st.blink = t + 110;
        } else if (r < 0.66) api.eye(true);
        else if (r < 0.86) {
          st.scV += 2.4;
          st.rotV += (R() - 0.5) * 5;
        } else {
          st.lxT = (R() - 0.5) * 0.26;
          st.lyT = (R() - 0.5) * 0.14;
          st.back = t + 700;
        }
        st.next = t + 900 + R() * 1400;
      }
    }
    [st.rot, st.rotV] = spring(st.rot, st.rotV, st.rotT, 170, 13, dt);
    [st.sc, st.scV] = spring(st.sc, st.scV, st.scT, 220, 15, dt);
    const k = Math.min(1, dt * 12);
    st.lx += (st.lxT - st.lx) * k;
    st.ly += (st.lyT - st.ly) * k;
    st.eo += (st.eoT - st.eo) * Math.min(1, dt * 28);
    if (st.swap !== null && st.eo < 0.12) {
      st.arcs = st.swap;
      st.swap = null;
      el.classList.toggle("arcs", st.arcs);
      st.eoT = 1;
    }
    const nextBody = `rotate(${(st.rot * 57.3 + poseOf(st.sh, size)).toFixed(2)}) scale(${st.sc.toFixed(3)})`;
    if (nextBody !== lastBodyTransform) {
      lastBodyTransform = nextBody;
      body?.setAttribute("transform", nextBody);
    }
    const c = eyesOf(st.sh, size);
    const nextEyes = `translate(${(c[0] + st.lx).toFixed(3)} ${(c[1] + st.ly).toFixed(3)}) rotate(${c[2]}) scale(${c[3]} ${(c[3] * Math.max(0.04, st.eo)).toFixed(3)})`;
    if (nextEyes !== lastEyesTransform) {
      lastEyesTransform = nextEyes;
      eyes?.setAttribute("transform", nextEyes);
    }
    if (kind === "hero" && age < 900) {
      // Two specks circle it while it is born, then fade.
      const f = age < 560 ? 1 : Math.max(0, 1 - (age - 560) / 260);
      const a = (age / 1000) * 7.5;
      const [s0, s1] = sats;
      s0?.setAttribute("cx", (Math.cos(a) * 0.4).toFixed(3));
      s0?.setAttribute("cy", (Math.sin(a) * 0.4).toFixed(3));
      s0?.setAttribute("r", (0.05 * f).toFixed(3));
      s1?.setAttribute("cx", (Math.cos(-a * 0.7 + 2) * 0.58).toFixed(3));
      s1?.setAttribute("cy", (Math.sin(-a * 0.7 + 2) * 0.58).toFixed(3));
      s1?.setAttribute("r", (0.028 * f).toFixed(3));
    }
    schedule();
  };

  let observer: IntersectionObserver | undefined;
  if (typeof IntersectionObserver === "function") {
    observer = new IntersectionObserver(([entry]) => {
      onScreen = entry?.isIntersecting ?? true;
      if (onScreen) {
        last = performance.now();
        schedule();
      } else {
        pause();
      }
    });
    observer.observe(el);
  }
  const unwatch = onPageVisibility(() => {
    if (isPageHidden()) {
      pause();
    } else {
      last = performance.now();
      schedule();
    }
  });
  schedule();
  return {
    api,
    stop: () => {
      stopped = true;
      pause();
      observer?.disconnect();
      unwatch();
    },
  };
}
