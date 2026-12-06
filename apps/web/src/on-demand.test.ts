import { createElement as h, Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { onDemand } from "./on-demand.tsx";

const drawn = (Screen: ReturnType<typeof onDemand<object>>) => {
  try {
    return renderToStaticMarkup(h(Suspense, { fallback: "attente" }, h(Screen)));
  } catch (error) {
    return `erreur : ${(error as Error).message}`;
  }
};
const settled = () => new Promise((r) => setTimeout(r, 0));

describe("onDemand", () => {
  it("loads once on first render and caches failures until retry()", async () => {
    let okLoads = 0;
    const Ok = onDemand(async () => (++okLoads, () => h("p", null, "Écran")));
    expect(okLoads).toBe(0);
    expect(drawn(Ok)).not.toContain("Écran");
    await settled();
    expect([drawn(Ok), drawn(Ok), okLoads]).toEqual(["<p>Écran</p>", "<p>Écran</p>", 1]);

    let [loads, there] = [0, false];
    const Retry = onDemand(async () => {
      loads++;
      if (!there) throw new Error("fichier absent");
      return () => h("p", null, "Écran");
    });
    drawn(Retry);
    await settled();
    expect(drawn(Retry)).not.toContain("Écran");
    expect(drawn(Retry)).not.toContain("Écran");
    expect(loads).toBe(1);
    Retry.retry();
    drawn(Retry);
    await settled();
    drawn(Retry);
    expect(loads).toBe(2);
    there = true;
    Retry.retry();
    drawn(Retry);
    await settled();
    expect([drawn(Retry), loads]).toEqual(["<p>Écran</p>", 3]);
    Retry.retry();
    expect([drawn(Retry), loads]).toEqual(["<p>Écran</p>", 3]);
  });
});
