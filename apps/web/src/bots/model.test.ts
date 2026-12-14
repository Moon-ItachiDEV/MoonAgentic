import type { Bot, Item, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { makeBot, makeThread } from "../test-helpers.ts";
import * as M from "./model.ts";

const thr = (id: string, updatedAt: number, over: Partial<Thread> = {}) =>
  makeThread({ id, projectId: "discussions", title: id, agentId: "hermes", updatedAt, ...over });
const NOW = new Date(2026, 10, 30, 16, 40).getTime();
const at = (d: number, h: number, m = 0, mo = 10, y = 2026) => new Date(y, mo, d, h, m).getTime();
const ids = (rows: { bot: Bot }[]) => rows.map((r) => r.bot.id);

describe("bots list, unread counts, tab bar, and row lines", () => {
  const hermes = makeBot({ id: "hermes", name: "Hermes", main: true, pinned: true, createdAt: 5 });
  const nova = makeBot({ id: "nova", name: "Nova", pinned: true, createdAt: 2 });
  const zephyr = makeBot({ id: "zephyr", name: "Zéphyr" });
  const atlas = makeBot({ id: "atlas", name: "Atlas", section: "Travail" });
  const echo = makeBot({ id: "echo", name: "Écho", section: "Maison" });
  const ombre = makeBot({ id: "ombre", name: "Ombre", hidden: true, pinned: true });
  const bots = [hermes, nova, zephyr, atlas, echo, ombre];
  const threads = [thr("t-zephyr", 10), thr("t-atlas", 30), thr("t-echo", 20), thr("t-ombre", 40)];

  it("orders pins/sections/hidden, searches accent-insensitively, counts unreads, and builds tabBots/rowLine", () => {
    const list = M.botList(bots, threads);
    expect([ids(list.pins), ids(list.free), ids(list.hidden)]).toEqual([
      ["hermes", "nova"],
      ["zephyr"],
      ["ombre"],
    ]);
    expect(list.sections.map((s) => `${s.name}:${ids(s.rows)}`)).toEqual([
      "Maison:echo",
      "Travail:atlas",
    ]);
    expect(list.pins.some((r) => r.bot.id === "ombre")).toBe(false);
    const found = M.botList(bots, threads, "  zeph ");
    expect([ids(found.free), found.pins, found.hidden]).toEqual([["zephyr"], [], []]);
    expect(ids(M.botList(bots, threads, "herm").free)).toEqual(["hermes"]);
    expect(M.botList(bots, threads, "ombre").free).toEqual([]);
    const fresh = makeBot({ id: "fresh", createdAt: 25 });
    expect(ids(M.botList([zephyr, fresh, atlas], threads).free)).toEqual(["fresh", "zephyr"]);

    const withUnread = [
      thr("t-hermes", 50, { unread: true }),
      thr("t-zephyr", 10, { unread: true }),
      thr("t-atlas", 30, { unread: true, archived: true }),
      thr("t-echo", 20, { unread: false }),
      thr("t-ombre", 40, { unread: true }),
    ];
    const unhidden = bots.map(({ hidden, ...r }) =>
      r.id === "ombre" ? r : { ...r, ...(hidden ? { hidden } : {}) },
    );
    const allRead = withUnread.map((t) => ({ ...t, unread: false }));
    expect([M.unreadBotsCount(bots, threads), M.unreadBotsCount(bots, withUnread)]).toEqual([0, 2]);
    expect([M.unreadBotsCount(unhidden, withUnread), M.unreadBotsCount(bots, allRead)]).toEqual([
      3, 0,
    ]);
    expect([1, 2].map(M.unreadBotsLabel)).toEqual(["1 message non lu", "2 messages non lus"]);

    expect(ids(M.tabBots(bots, threads))).toEqual(["hermes", "nova", "atlas", "echo"]);
    expect(ids(M.tabBots(bots, threads, 1))).toEqual(["hermes"]);
    expect(ids(M.tabBots(bots, threads, 6))).toEqual(["hermes", "nova", "atlas", "echo", "zephyr"]);
    expect(M.tabBots([], threads)).toEqual([]);

    const cases: [Partial<Thread> | undefined, Partial<Bot>, ReturnType<typeof M.rowLine>][] = [
      [{ summary: "Veille rangée" }, {}, { text: "Veille rangée" }],
      [{ status: "running", summary: "Ancien" }, {}, { text: "Au travail…", quiet: true }],
      [{ status: "waiting", summary: "Ancien" }, {}, { text: "T'attend", quiet: true }],
      [
        { status: "running" },
        { setup: { state: "making" } },
        { text: "Se prépare sur le PC…", quiet: true },
      ],
      [
        { status: "waiting" },
        { setup: { state: "failed", error: "boom" } },
        { text: "Pas prêt", quiet: true },
      ],
      [undefined, {}, { text: "" }],
    ];
    for (const [tOver, bOver, exp] of cases) {
      const thread = tOver ? thr("t-zephyr", 10, tOver) : undefined;
      expect(M.rowLine({ bot: { ...zephyr, ...bOver }, thread })).toEqual(exp);
    }
  });
});

describe("bot conversations and page formatting", () => {
  const u = (id: string, when: number, over: Record<string, unknown> = {}) =>
    ({ id, kind: "user", text: id, at: when, ...over }) as Item;
  const a = (id: string, when: number, over: Record<string, unknown> = {}) =>
    ({ id, kind: "agent", text: id, at: when, ...over }) as Item;

  it("merges turn answers, splits routines/handoffs/gaps, filters internal items, and formats outcomes", () => {
    const merged = M.chatEntries(
      [u("u1", at(30, 9)), a("a1", at(30, 9, 1)), a("a2", at(30, 9, 2))],
      NOW,
    );
    expect(merged.map((e) => e.k)).toEqual(["day", "me", "bot"]);
    expect(merged[2]).toMatchObject({ text: "a1\n\na2", key: "a1", also: ["a2"] });
    const splitItems = [
      a("a1", at(30, 9)),
      a("a2", at(30, 9, 1), { routine: { id: "r1", name: "Veille" } }),
      a("a3", at(30, 9, 2), { sentTo: "nova" }),
    ];
    expect(
      M.chatEntries(splitItems, NOW)
        .filter((e) => e.k === "bot")
        .map((e) => e.key),
    ).toEqual(["a1", "a2", "a3"]);
    const gapped = M.chatEntries(
      [u("u1", at(30, 8)), a("a1", at(30, 8, 1)), u("u2", at(30, 10))],
      NOW,
    );
    expect(gapped.map((e) => e.k)).toEqual(["day", "me", "bot", "day", "me"]);

    const fromBot = M.chatEntries(
      [
        u("u1", at(30, 9), { from: "bot", fromBot: "nova" }),
        u("u2", at(30, 9), { byTeam: true }),
        { id: "th", kind: "thought", text: "…", at: at(30, 9) },
        a("blank", at(30, 9), { text: "  " }),
      ],
      NOW,
    );
    expect(fromBot.map((e) => e.k)).toEqual(["day", "from"]);
    expect(fromBot[1]).toMatchObject({ k: "from", botId: "nova" });
    expect(M.openedFrom(fromBot)).toBe("u1");
    const answered = M.chatEntries(
      [u("f1", at(30, 9), { from: "bot", fromBot: "nova" }), u("u1", at(30, 9, 1))],
      NOW,
    );
    expect(M.openedFrom(answered)).toBeUndefined();

    const opts = [
      { optionId: "ok", name: "Oui", kind: "allow_once" },
      { optionId: "no", name: "Non", kind: "reject_once" },
    ];
    const perm = {
      id: "p1",
      kind: "permission",
      title: "Lire le dossier",
      options: opts,
      outcome: "no",
      at: at(30, 9),
    };
    const q = {
      id: "q1",
      kind: "tool",
      title: "Question",
      status: "completed",
      form: "answered",
      answers: ["Paris", "demain"],
      at: at(30, 9),
    };
    const cancelled = { id: "c1", kind: "cancelled", at: at(30, 9) };
    const asked = M.chatEntries([perm, q, cancelled] as unknown as Item[], NOW).filter(
      (e) => e.k === "asked",
    );
    expect(asked.map((e) => (e as { text: string }).text)).toEqual([
      "Refusé : Lire le dossier",
      "Ta réponse : Paris · demain",
      "Tour arrêté",
    ]);
  });

  it("formats rowTime, dayLabel, routinesLine, nextRun, uniqueName, firstLine, fileSize, and fold", () => {
    expect([
      M.rowTime(at(30, 9, 5), NOW),
      M.rowTime(at(29, 23), NOW),
      M.rowTime(at(3, 0, 0, 0, 2025), NOW),
    ]).toEqual(["09:05", "hier", "3 janv. 2025"]);
    expect(M.rowTime(at(26, 12), NOW)).toMatch(/^jeu\.?$/);
    expect(M.rowTime(at(12, 12), NOW)).toMatch(/^12 nov\.?$/);

    const days: [number, string][] = [
      [at(30, 16, 30), "Aujourd'hui 16:30"],
      [at(29, 22), "Hier 22:00"],
      [at(26, 9, 12), "Jeudi 09:12"],
      [at(12, 8), "12 novembre 08:00"],
      [at(2, 8, 0, 4, 2025), "2 mai 2025 08:00"],
    ];
    for (const [t, exp] of days) expect(M.dayLabel(t, NOW)).toBe(exp);

    const routines: [{ active: boolean }[] | undefined, string][] = [
      [undefined, ""],
      [[], "Aucune"],
      [[{ active: false }], "En pause"],
      [[{ active: true }], "1 active"],
      [[{ active: true }, { active: true }, { active: false }], "2 actives"],
    ];
    for (const [r, exp] of routines) expect(M.routinesLine(r)).toBe(exp);

    const runs: [number | undefined, string][] = [
      [undefined, "—"],
      [at(30, 18), "aujourd'hui à 18:00"],
      [at(1, 7, 0, 11), "demain à 07:00"],
      [at(3, 7, 0, 11), "jeudi à 07:00"],
      [at(24, 7, 0, 11), "le 24 décembre à 07:00"],
    ];
    for (const [t, exp] of runs) expect(M.nextRun(t, NOW)).toBe(exp);

    const existing = [makeBot({ id: "a", name: "Nova" }), makeBot({ id: "b", name: "nova 2" })];
    expect([
      M.uniqueName("Atlas", existing),
      M.uniqueName("Nóva", existing),
      M.uniqueName("Nova", existing, "a"),
    ]).toEqual(["Atlas", "Nóva 3", "Nova"]);
    expect(M.firstLine("Je surveille les prix. Puis je préviens.")).toBe("Je surveille les prix");
    expect(M.firstLine("Une ligne\nUne autre")).toBe("Une ligne");
    expect([512, 12_400, 3_400_000].map(M.fileSize)).toEqual(["512 o", "12 ko", "3,4 Mo"]);
    expect(M.fold("Éclair")).toBe("eclair");
  });
});
