import type { Item, PlanEntry, Thread } from "@moonagentic/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../v2/Masc.tsx", () => ({ Masc: () => null }));
// Drawn on the server, the stores read what they hold now, as in the page.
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
// Markdown cleans its HTML with DOMPurify, which needs a page: the answers' words are enough.
vi.mock("./Markdown.tsx", () => ({
  Markdown: ({ text }: { text: string }) => text,
  onThreadLink: () => undefined,
}));
const { ThreadView } = await import("./ThreadView.tsx");

// Two turns, each a message, a finished tool and an answer.
const items: Item[] = [
  { id: "u1", kind: "user", text: "Lis le code", at: 1 },
  {
    id: "t1",
    kind: "tool",
    title: "Lire src/app.ts",
    toolKind: "read",
    status: "completed",
    content: [],
    at: 2,
  },
  { id: "a1", kind: "agent", text: "Lu.", at: 3 },
  { id: "u2", kind: "user", text: "Corrige answer", at: 4 },
  {
    id: "t2",
    kind: "tool",
    title: "Modifier src/app.ts",
    toolKind: "edit",
    status: "completed",
    content: [],
    at: 5,
  },
  { id: "a2", kind: "agent", text: "Corrigé.", at: 6 },
];
const steps: PlanEntry[] = [
  { content: "Lire le code concerné", status: "completed" },
  { content: "Modifier la valeur", status: "completed" },
];
const thread = (entries: PlanEntry[], status: Thread["status"] = "idle") =>
  ({
    id: "f1",
    projectId: "p1",
    agentId: "demo",
    title: "Corrige answer",
    status,
    plan: { from: "tool", entries },
  }) as unknown as Thread;
const draw = (t: Thread, list = items) =>
  renderToStaticMarkup(
    createElement(ThreadView, {
      thread: t,
      items: list,
      agents: [],
      threads: [],
      onOpenThread() {},
    }),
  );
const lines = (html: string) => html.match(/Voir le détail/g)?.length ?? 0;

describe("a thread's plan on a computer, in its conversation", () => {
  it("tells the last turn on its card, and leaves the earlier turns their line", () => {
    const html = draw(thread(steps));
    expect(html).toContain('class="plcard"');
    for (const s of steps) expect(html).toContain(s.content);
    expect(lines(html)).toBe(1);
  });

  it("leaves every line where there is no plan, or no message yet", () => {
    expect(lines(draw(thread([])))).toBe(2);
    const noMessage = items.filter((i) => i.kind !== "user");
    expect(lines(draw(thread(steps), noMessage))).toBeGreaterThan(0);
  });

  it("keeps the live line while no step is under way", () => {
    const html = draw(thread([{ content: "Lire le code concerné", status: "pending" }], "running"));
    expect(html).toContain("plcard");
    // The line saying what the agent does, and the first turn's, folded.
    expect(html).toContain('<div class="live" role="status">');
    expect(lines(html)).toBe(1);
  });

  it("shows what the agent is doing under the active step only while running, not while waiting", () => {
    const active: PlanEntry[] = [{ content: "Modifier la valeur", status: "in_progress" }];
    expect(draw(thread(active, "running"))).toContain('class="pldo shimmer"');
    expect(draw(thread(active, "waiting"))).not.toContain('class="pldo shimmer"');
  });

  it("shows intro shortcuts only while a loaded conversation is empty and idle", () => {
    const intro = createElement("div", { className: "pstarts" }, "Utiliser mes outils");
    const render = (opts: {
      status?: Thread["status"];
      queue?: Thread["queue"];
      items?: Item[] | undefined;
      earlier?: number;
    }) =>
      renderToStaticMarkup(
        createElement(ThreadView, {
          intro,
          thread: {
            ...thread([], opts.status ?? "idle"),
            ...(opts.queue ? { queue: opts.queue } : {}),
          },
          items: opts.items,
          ...(opts.earlier !== undefined
            ? { held: { epoch: "e1", rev: 1, first: 0, earlier: opts.earlier } }
            : {}),
          agents: [],
          threads: [],
          onOpenThread() {},
        }),
      );

    expect(render({ items: [] })).toContain("Utiliser mes outils");
    expect(render({ items: undefined })).not.toContain("Utiliser mes outils");
    expect(render({ items: [items[0]!] })).not.toContain("Utiliser mes outils");
    expect(render({ items: [], earlier: 1 })).not.toContain("Utiliser mes outils");
    expect(render({ items: [], status: "running" })).not.toContain("Utiliser mes outils");
    expect(render({ items: [], status: "waiting" })).not.toContain("Utiliser mes outils");
    expect(render({ items: [], queue: [{ id: "q1", text: "En attente", at: 1 }] })).not.toContain(
      "Utiliser mes outils",
    );
  });
});
