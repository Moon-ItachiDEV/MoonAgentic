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
// The width the conversation is drawn at: a computer, unless a test says a phone.
const screen = vi.hoisted(() => ({ roomy: true }));
vi.mock("../v2/use-screen.ts", async (actual) => {
  const real = await actual<typeof import("../v2/use-screen.ts")>();
  const at = (roomy: boolean) => ({ roomy, wide: roomy, sp: roomy, xl: roomy });
  return { ...real, useScreen: () => at(screen.roomy) };
});
const { ThreadView } = await import("./ThreadView.tsx");

const tool = (id: string, title: string, status: "completed" | "in_progress" = "completed") =>
  ({ id, kind: "tool", title, toolKind: "read", status, content: [], at: 0 }) as Item;
const done = (content: string): PlanEntry => ({ content, status: "completed" });
const planOne = [done("Lire le code concerné"), done("Proposer la modification")];
const planTwo = [done("Modifier la valeur"), done("Lancer les tests")];
// Two turns, each a message, a finished tool, its plan and an answer.
const items: Item[] = [
  { id: "u1", kind: "user", text: "Lis le code", at: 1 },
  tool("t1", "Lire src/app.ts"),
  { id: "p1", kind: "plan", entries: planOne, at: 2 },
  { id: "a1", kind: "agent", text: "Lu.", at: 3 },
  { id: "u2", kind: "user", text: "Peux-tu corriger", at: 4 },
  tool("t2", "Modifier src/app.ts"),
  { id: "p2", kind: "plan", entries: planTwo, at: 5 },
  { id: "a2", kind: "agent", text: "Corrigé.", at: 6 },
];
const thread = (plan?: Thread["plan"], status: Thread["status"] = "idle") =>
  ({
    id: "f1",
    projectId: "p1",
    agentId: "demo",
    title: "Corrige answer",
    status,
    ...(plan ? { plan } : {}),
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
const count = (html: string, text: string) => html.split(text).length - 1;
const lines = (html: string) => count(html, "Voir le détail");
const at = (html: string, text: string) => html.indexOf(text);

describe("a thread's plans on a computer, in its conversation", () => {
  it("keeps each turn's card where the turn ended, the new one under the new messages", () => {
    const html = draw(thread({ from: "agent", entries: planTwo, item: "p2" }));
    expect(count(html, 'class="plcard"')).toBe(2);
    // The first card after the first answer, before the next message; the second one last.
    expect(at(html, "Lu.")).toBeLessThan(at(html, "Proposer la modification"));
    expect(at(html, "Proposer la modification")).toBeLessThan(at(html, "Peux-tu corriger"));
    expect(at(html, "Corrigé.")).toBeLessThan(at(html, "Lancer les tests"));
    // Both turns are told by their cards: no line, and no plan drawn where it was given.
    expect(lines(html)).toBe(0);
    expect(html).not.toContain('class="plan ap"');
  });

  it("leaves a turn without a plan its line, and draws no card for it", () => {
    const list = items.filter((i) => i.id !== "p2");
    const html = draw(thread({ from: "agent", entries: planOne, item: "p1" }), list);
    expect(count(html, 'class="plcard"')).toBe(1);
    expect(at(html, "Proposer la modification")).toBeLessThan(at(html, "Peux-tu corriger"));
    expect(lines(html)).toBe(1);
  });

  it("leaves every line where there is no plan, or no message yet", () => {
    const bare = items.filter((i) => i.kind !== "plan");
    expect(lines(draw(thread(), bare))).toBe(2);
    const noMessage = items.filter((i) => i.kind !== "user");
    expect(lines(draw(thread(), noMessage))).toBeGreaterThan(0);
  });

  it("keeps the live line while no step is under way", () => {
    const list: Item[] = [
      ...items.slice(0, 5),
      { id: "p2", kind: "plan", entries: [{ content: "Modifier", status: "pending" }], at: 5 },
      { id: "a2", kind: "agent", text: "Je regarde.", at: 6 },
    ];
    const html = draw(thread(undefined, "running"), list);
    expect(html).toContain('<div class="live" role="status">');
    expect(count(html, 'class="plcard"')).toBe(2);
  });

  it("shows a plan kept before plans had their place only while it is not over", () => {
    const bare = items.filter((i) => i.kind !== "plan");
    const going = [done("Lire"), { content: "Corriger", status: "in_progress" as const }];
    expect(count(draw(thread({ from: "tool", entries: going }), bare), "plcard")).toBe(1);
    expect(count(draw(thread({ from: "tool", entries: planTwo }), bare), "plcard")).toBe(0);
  });

  it("shows what the agent is doing under the active step only while running, not while waiting", () => {
    const active: PlanEntry[] = [{ content: "Modifier la valeur", status: "in_progress" }];
    const list = items.map((i) => (i.id === "p2" ? { ...i, entries: active } : i));
    const plan = { from: "tool" as const, entries: active, item: "p2" };
    expect(draw(thread(plan, "running"), list)).toContain('class="pldo shimmer"');
    expect(draw(thread(plan, "waiting"), list)).not.toContain('class="pldo shimmer"');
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
            ...thread(undefined, opts.status ?? "idle"),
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

  it("does not resurrect a paged-out modern plan on a later turn without a plan", () => {
    const newerTurn: Item[] = [
      { id: "u9", kind: "user", text: "Autre question", at: 9 },
      tool("t9", "Lire README.md"),
      { id: "a9", kind: "agent", text: "Voici.", at: 10 },
    ];
    const pagedOut = {
      from: "tool" as const,
      item: "plan:tool:old-turn",
      entries: [done("Lire"), { content: "Reste", status: "in_progress" as const }],
    };
    const html = renderToStaticMarkup(
      createElement(ThreadView, {
        thread: thread(pagedOut),
        items: newerTurn,
        held: { epoch: "e1", rev: 10, first: 6, earlier: 6 },
        agents: [],
        threads: [],
        onOpenThread() {},
      }),
    );
    expect(count(html, 'class="plcard"')).toBe(0);
    expect(lines(html)).toBe(1);
  });

  it("keeps a coordinator's own ACP plan inline instead of turning it into a plan card", () => {
    const coord = { ...thread(), kind: "coordinator" as const };
    const html = draw(coord);
    expect(count(html, 'class="plcard"')).toBe(0);
    expect(count(html, 'class="plan ap"')).toBe(2);
  });
});

describe("a thread's plans on a phone", () => {
  it("leaves the coordinator's plans to the pill, and the agent's where they were given", () => {
    screen.roomy = false;
    try {
      const fromTool = items.map((i) => (i.kind === "plan" ? { ...i, from: "tool" as const } : i));
      const plan = { from: "tool" as const, entries: planTwo, item: "p2" };
      const html = draw(thread(plan), fromTool);
      expect(count(html, 'class="plan ap"')).toBe(0);
      expect(count(html, "plcard")).toBe(0);
      expect(html).not.toContain("Proposer la modification");
      // An agent's own plan of an earlier turn stays in the conversation, as before.
      const agent = draw(thread({ from: "agent", entries: planTwo, item: "p2" }));
      expect(count(agent, 'class="plan ap"')).toBe(1);
      expect(agent).toContain("Proposer la modification");
    } finally {
      screen.roomy = true;
    }
  });
});
