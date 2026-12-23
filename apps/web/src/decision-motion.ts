import { reducedMotion } from "./access/reading.ts";
/*
 * The decision card's motion that CSS alone cannot draw: the grey bar that slides from row to
 * row, the copy of the card that shows the tick of an answer then folds away, and the card
 * that grows or shrinks into its next shape (next question, another request, « Plus tard »).
 * The card itself answers at once: only the copy waits, so no answer is ever held back.
 */

const POP = "cubic-bezier(0.2, 0.9, 0.3, 1.1)";
const SPRING = "cubic-bezier(0.32, 0.72, 0, 1)";
const OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
/** How long the tick shows on the copy before the card moves on. */
export const TICK_MS = 360;

export const still = (): boolean => typeof matchMedia !== "function" || reducedMotion();

const canAnimate = (el: Element | null): el is HTMLElement =>
  !!el && typeof (el as HTMLElement).animate === "function" && !still();

/** Puts the bar under row `index` of `rows`; `glide` false jumps there (first paint, resize). */
export function placeBar(rows: HTMLElement | null, index: number, glide: boolean): void {
  const bar = rows?.querySelector<HTMLElement>(":scope > .dcbar");
  const row = rows?.querySelectorAll<HTMLElement>(":scope > .opt")[index];
  if (!bar) return;
  if (!row) {
    bar.style.opacity = "0";
    return;
  }
  if (!glide) bar.style.transition = "none";
  bar.style.opacity = "";
  bar.style.transform = `translateY(${row.offsetTop}px)`;
  bar.style.height = `${row.offsetHeight}px`;
  if (!glide) {
    void bar.offsetWidth;
    bar.style.transition = "";
  }
}

const TICK =
  '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.5l2.6 2.5L12 5.5" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg>';

/**
 * Called as an answer goes out. A copy of the card takes its place: the row picked (`index`,
 * or none with -1) turns into a tick and the others fade. Then, if the card is still on the
 * page (a next question or request), it comes back in its new shape; if not, the copy folds
 * away and the composer glides down into the room it leaves.
 */
export function leave(card: HTMLElement | null, index: number): void {
  if (!canAnimate(card) || !card.parentNode || card.style.display === "none") return;
  const parent = card.parentNode;
  const ghost = card.cloneNode(true) as HTMLElement;
  // Not a .dc: what reads the card (keys, tests) never finds the copy.
  ghost.className = card.className.replace(/\bdc\b/, "dcg");
  ghost.removeAttribute("aria-label");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.querySelectorAll<HTMLElement>(".rows > .opt, .tiles > .tile").forEach((row, i) => {
    row.classList.toggle("hl", i === index);
    row.classList.add(i === index ? "picked" : "dim");
    row.style.animation = "none";
  });
  const tick = ghost.querySelectorAll<HTMLElement>(".rows > .opt, .tiles > .tile")[index];
  const cap = tick?.querySelector<HTMLElement>(".k");
  if (cap) {
    cap.innerHTML = TICK;
    cap.querySelector("path")?.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], {
      duration: 240,
      delay: 60,
      easing: OUT,
      fill: "forwards",
    });
  }
  parent.insertBefore(ghost, card.nextSibling);
  card.style.display = "none";
  // The bar goes to the row picked, wherever the mouse left it.
  placeBar(ghost.querySelector<HTMLElement>(".rows"), index, true);
  const from = ghost.offsetHeight;
  window.setTimeout(() => {
    if (card.isConnected) {
      card.style.display = "";
      ghost.remove();
      reshape(card, from, 1);
      return;
    }
    // The room between the card and the composer goes with it.
    const host = ghost.parentElement;
    const gap = host ? parseFloat(getComputedStyle(host).rowGap) || 0 : 0;
    ghost.style.overflow = "clip";
    ghost
      .animate(
        [
          {
            height: `${from}px`,
            marginBottom: "0px",
            opacity: 1,
            filter: "blur(0)",
            transform: "none",
          },
          {
            height: "0px",
            marginBottom: `${-gap}px`,
            opacity: 0,
            filter: "blur(6px)",
            transform: "translateY(6px) scale(0.98)",
            paddingTop: "0px",
            paddingBottom: "0px",
            borderWidth: "0px",
          },
        ],
        { duration: 320, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" },
      )
      .finished.then(
        () => ghost.remove(),
        () => ghost.remove(),
      );
  }, TICK_MS);
}

/**
 * The card (or its folded line) was `from` px high a moment ago: it grows or shrinks to its
 * height now, its content coming in from the side (`dir` 1 or -1) or in place (0).
 */
export function reshape(el: HTMLElement | null, from: number, dir: number): void {
  if (!canAnimate(el) || !from) return;
  const to = el.offsetHeight;
  el.getAnimations().forEach((a) => {
    if (a instanceof CSSAnimation && a.animationName === "dcIn") a.cancel();
  });
  if (Math.abs(to - from) > 1) {
    el.style.overflow = "clip";
    el.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: 380,
      easing: SPRING,
    }).finished.then(
      () => (el.style.overflow = ""),
      () => (el.style.overflow = ""),
    );
  }
  const content = el.querySelector<HTMLElement>(":scope > .dcb") ?? el;
  const parts = content === el ? [...el.children] : [content];
  for (const part of parts)
    part.animate(
      [
        {
          opacity: 0,
          transform: dir ? `translateX(${14 * dir}px)` : "scale(0.98)",
          filter: "blur(4px)",
        },
        { opacity: 1, transform: "none", filter: "blur(0)" },
      ],
      { duration: 260, delay: 60, easing: dir ? OUT : POP, fill: "backwards" },
    );
}
