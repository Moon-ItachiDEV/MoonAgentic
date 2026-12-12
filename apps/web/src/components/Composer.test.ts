import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ownsDropTarget } from "./Composer.tsx";

vi.mock("react", async (actual) => {
  const react = await actual<typeof import("react")>();
  return {
    ...react,
    useSyncExternalStore: <T>(
      sub: (cb: () => void) => () => void,
      get: () => T,
      server?: () => T,
    ) => react.useSyncExternalStore(sub, get, server ?? get),
  };
});

const { CoordinatorStart } = await import("./ProjectPage.tsx");

function fakeNode(opts: { inPane?: boolean; inert?: boolean; paneHasComposer?: boolean } = {}) {
  const doc = {
    querySelector: (sel: string) =>
      sel === "#rpan:not([inert]) .cmp" && opts.paneHasComposer ? {} : null,
  };
  return {
    closest: (sel: string) => {
      if (sel === "[inert]") return opts.inert ? {} : null;
      if (sel === "#rpan") return opts.inPane ? {} : null;
      return null;
    },
    ownerDocument: doc,
  };
}

describe("ownsDropTarget (split-view file drop scoping, #380)", () => {
  it("routes drops to the hovered pane only when two composers are mounted", () => {
    const leftCard = fakeNode({ inPane: false, paneHasComposer: true });
    const rightCard = fakeNode({ inPane: true, paneHasComposer: true });
    const leftTarget = fakeNode({ inPane: false }) as unknown as EventTarget;
    const rightTarget = fakeNode({ inPane: true }) as unknown as EventTarget;
    const textInsideRight = {
      parentElement: fakeNode({ inPane: true }),
    } as unknown as EventTarget;

    // Dropping on the left half goes ONLY to the left (coordinator) composer.
    expect(ownsDropTarget(leftCard, leftTarget)).toBe(true);
    expect(ownsDropTarget(rightCard, leftTarget)).toBe(false);

    // Dropping on the right half (#rpan) goes ONLY to the right pane's composer.
    expect(ownsDropTarget(leftCard, rightTarget)).toBe(false);
    expect(ownsDropTarget(rightCard, rightTarget)).toBe(true);
    expect(ownsDropTarget(leftCard, textInsideRight)).toBe(false);
    expect(ownsDropTarget(rightCard, textInsideRight)).toBe(true);
  });

  it("never accepts drops in a closed (inert) pane and lets a single composer accept drops anywhere", () => {
    const leftWithOverview = fakeNode({ inPane: false, paneHasComposer: false });
    const closedRightCard = fakeNode({ inPane: true, inert: true, paneHasComposer: false });
    const rightTarget = fakeNode({ inPane: true }) as unknown as EventTarget;

    expect(ownsDropTarget(closedRightCard, rightTarget)).toBe(false);
    expect(ownsDropTarget(leftWithOverview, rightTarget)).toBe(true);
    expect(ownsDropTarget(null, rightTarget)).toBe(false);
  });
});

describe("CoordinatorStart offline fallback (#390)", () => {
  it("keeps the manual « Activer le coordinateur » button visible when opened offline even with an auto-orchestrator available", () => {
    const html = renderToStaticMarkup(
      createElement(CoordinatorStart, {
        project: {
          id: "p1",
          name: "Projet",
          path: "/tmp/p1",
          createdAt: 1,
        },
        agents: [
          {
            id: "claude",
            name: "Claude",
            short: "Claude",
            available: true,
            models: [{ id: "claude-opus-4-6", name: "Claude Opus" }],
          },
        ],
        favorites: {},
        ready: true,
        online: false,
        onStart: async () => undefined,
        onOpenConnections: () => undefined,
      }),
    );
    expect(html).toContain("Activer le coordinateur");
  });
});
