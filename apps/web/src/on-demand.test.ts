import { createElement, Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { onDemand } from "./on-demand.tsx";

/** What a drawing gives: the markup, or the error it threw. */
function drawn(Screen: ReturnType<typeof onDemand<object>>): string {
  try {
    return renderToStaticMarkup(
      createElement(Suspense, { fallback: "attente" }, createElement(Screen)),
    );
  } catch (error) {
    return `erreur : ${(error as Error).message}`;
  }
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("onDemand", () => {
  it("loads its screen once, at the first drawing", async () => {
    let loads = 0;
    const Screen = onDemand(async () => {
      loads++;
      return () => createElement("p", null, "Écran");
    });
    expect(loads).toBe(0);
    expect(drawn(Screen)).not.toContain("Écran");
    await settled();
    expect(drawn(Screen)).toBe("<p>Écran</p>");
    expect(drawn(Screen)).toBe("<p>Écran</p>");
    expect(loads).toBe(1);
  });

  it("keeps a failed load until retry(), then loads again", async () => {
    let loads = 0;
    let there = false;
    const Screen = onDemand(async () => {
      loads++;
      if (!there) throw new Error("fichier absent");
      return () => createElement("p", null, "Écran");
    });
    drawn(Screen);
    await settled();
    // Drawn again and again, the failed screen fetches nothing more.
    expect(drawn(Screen)).not.toContain("Écran");
    expect(drawn(Screen)).not.toContain("Écran");
    expect(loads).toBe(1);
    // Asked again while the file is still missing: one more load, no more.
    Screen.retry();
    drawn(Screen);
    await settled();
    drawn(Screen);
    expect(loads).toBe(2);
    there = true;
    Screen.retry();
    drawn(Screen);
    await settled();
    expect(drawn(Screen)).toBe("<p>Écran</p>");
    expect(loads).toBe(3);
    // Nothing to forget once the screen is there.
    Screen.retry();
    expect(drawn(Screen)).toBe("<p>Écran</p>");
    expect(loads).toBe(3);
  });
});
