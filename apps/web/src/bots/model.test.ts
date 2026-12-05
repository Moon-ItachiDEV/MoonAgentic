import type { Bot, Item, Thread } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import {
  botList,
  chatEntries,
  dayLabel,
  fileSize,
  firstLine,
  fold,
  nextRun,
  openedFrom,
  routinesLine,
  rowLine,
  rowTime,
  tabBots,
  uniqueName,
  unreadBotsCount,
  unreadBotsLabel,
} from "./model.ts";

const bot = (over: Partial<Bot> & { id: string }): Bot => ({
  name: over.id,
  shape: "rond",
  color: "bleu",
  profile: over.id,
  threadId: `t-${over.id}`,
  personality: "",
  accesses: [],
  notify: true,
  createdAt: 1,
  ...over,
});

const thread = (id: string, updatedAt: number, over: Partial<Thread> = {}): Thread => ({
  id,
  projectId: "discussions",
  title: id,
  agentId: "hermes",
  status: "idle",
  permissionMode: "supervised",
  createdAt: 1,
  updatedAt,
  ...over,
});

// Monday 30 November 2026, 16:40, in the time zone the tests run in.
const NOW = new Date(2026, 10, 30, 16, 40).getTime();
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).getTime();

describe("the bots' list", () => {
  const hermes = bot({ id: "hermes", name: "Hermes", main: true, pinned: true, createdAt: 5 });
  const nova = bot({ id: "nova", name: "Nova", pinned: true, createdAt: 2 });
  const zephyr = bot({ id: "zephyr", name: "Zéphyr" });
  const atlas = bot({ id: "atlas", name: "Atlas", section: "Travail" });
  const echo = bot({ id: "echo", name: "Écho", section: "Maison" });
  const ombre = bot({ id: "ombre", name: "Ombre", hidden: true, pinned: true });
  const bots = [hermes, nova, zephyr, atlas, echo, ombre];
  const threads = [
    thread("t-zephyr", 10),
    thread("t-atlas", 30),
    thread("t-echo", 20),
    thread("t-ombre", 40),
  ];

  it("pins Hermes first, then the others in the order they were made", () => {
    const list = botList(bots, threads);
    expect(list.pins.map((r) => r.bot.id)).toEqual(["hermes", "nova"]);
  });

  it("lists the others by their last activity, those of a section under its name", () => {
    const list = botList(bots, threads);
    expect(list.free.map((r) => r.bot.id)).toEqual(["zephyr"]);
    expect(list.sections.map((s) => [s.name, s.rows.map((r) => r.bot.id)])).toEqual([
      ["Maison", ["echo"]],
      ["Travail", ["atlas"]],
    ]);
  });

  it("keeps the hidden ones apart, even pinned", () => {
    const list = botList(bots, threads);
    expect(list.hidden.map((r) => r.bot.id)).toEqual(["ombre"]);
    expect(list.pins.some((r) => r.bot.id === "ombre")).toBe(false);
  });

  it("finds a bot by its name, pinned or not, without accents nor capitals", () => {
    const list = botList(bots, threads, "  zeph ");
    expect(list.free.map((r) => r.bot.id)).toEqual(["zephyr"]);
    expect(list.pins).toEqual([]);
    expect(list.hidden).toEqual([]);
    expect(botList(bots, threads, "herm").free.map((r) => r.bot.id)).toEqual(["hermes"]);
    // A hidden bot is not found from the list: it is on its own page.
    expect(botList(bots, threads, "ombre").free).toEqual([]);
  });

  it("orders a bot that never spoke by when it was made", () => {
    const fresh = bot({ id: "fresh", createdAt: 25 });
    const list = botList([zephyr, fresh, atlas], threads);
    expect(list.free.map((r) => r.bot.id)).toEqual(["fresh", "zephyr"]);
  });

  it("counts only visible bots with unread, non-archived conversations", () => {
    expect(unreadBotsCount(bots, threads)).toBe(0);
    const withUnread = [
      thread("t-hermes", 50, { unread: true }),
      thread("t-zephyr", 10, { unread: true }),
      thread("t-atlas", 30, { unread: true, archived: true }),
      thread("t-echo", 20, { unread: false }),
      thread("t-ombre", 40, { unread: true }),
    ];
    // Hermes (pinned) and Zéphyr (free) count; Atlas (archived), Écho (read) and Ombre (hidden) do not.
    expect(unreadBotsCount(bots, withUnread)).toBe(2);
    // Unhiding Ombre brings its unread conversation into the badge count.
    const unhidden = bots.map(({ hidden, ...rest }) =>
      rest.id === "ombre" ? rest : { ...rest, ...(hidden ? { hidden } : {}) },
    );
    expect(unreadBotsCount(unhidden, withUnread)).toBe(3);
    // Once every visible bot is read, the count drops to 0.
    expect(
      unreadBotsCount(
        bots,
        withUnread.map((t) => ({ ...t, unread: false })),
      ),
    ).toBe(0);
    expect(unreadBotsLabel(1)).toBe("1 message non lu");
    expect(unreadBotsLabel(2)).toBe("2 messages non lus");
  });

  it("shows above the phone's « Bots » tab the pinned ones, then the latest active, hidden left out", () => {
    // Pinned first (Hermes, Nova), then by activity whatever the section: Atlas 30, Écho 20, Zéphyr 10.
    expect(tabBots(bots, threads).map((r) => r.bot.id)).toEqual([
      "hermes",
      "nova",
      "atlas",
      "echo",
    ]);
    expect(tabBots(bots, threads, 1).map((r) => r.bot.id)).toEqual(["hermes"]);
    expect(tabBots(bots, threads, 6).map((r) => r.bot.id)).toEqual([
      "hermes",
      "nova",
      "atlas",
      "echo",
      "zephyr",
    ]);
    expect(tabBots([], threads)).toEqual([]);
  });

  it("says under a bot's name what it is doing, or its last message", () => {
    const row = (over: Partial<Thread>, botOver: Partial<Bot> = {}) => ({
      bot: { ...zephyr, ...botOver },
      thread: thread("t-zephyr", 10, over),
    });
    expect(rowLine(row({ summary: "Veille rangée" }))).toEqual({ text: "Veille rangée" });
    expect(rowLine(row({ status: "running", summary: "Ancien" }))).toEqual({
      text: "Au travail…",
      quiet: true,
    });
    expect(rowLine(row({ status: "waiting", summary: "Ancien" }))).toEqual({
      text: "T'attend",
      quiet: true,
    });
    expect(rowLine(row({ status: "running" }, { setup: { state: "making" } }))).toEqual({
      text: "Se prépare sur le PC…",
      quiet: true,
    });
    expect(
      rowLine(row({ status: "waiting" }, { setup: { state: "failed", error: "boom" } })),
    ).toEqual({ text: "Pas prêt", quiet: true });
    expect(rowLine({ bot: zephyr, thread: undefined })).toEqual({ text: "" });
  });
});

describe("when a line of the list last moved", () => {
  it("says the time today, « hier », the day this week, then the date", () => {
    expect(rowTime(at(30, 9, 5), NOW)).toBe("09:05");
    expect(rowTime(at(29, 23), NOW)).toBe("hier");
    expect(rowTime(at(26, 12), NOW)).toMatch(/^jeu\.?$/);
    expect(rowTime(at(12, 12), NOW)).toMatch(/^12 nov\.?$/);
    expect(rowTime(new Date(2025, 0, 3).getTime(), NOW)).toBe("03/01/25");
  });

  it("names the day over the messages", () => {
    expect(dayLabel(at(30, 16, 30), NOW)).toBe("Aujourd'hui 16:30");
    expect(dayLabel(at(29, 22), NOW)).toBe("Hier 22:00");
    expect(dayLabel(at(26, 9, 12), NOW)).toBe("Jeudi 09:12");
    expect(dayLabel(at(12, 8), NOW)).toBe("12 novembre 08:00");
    expect(dayLabel(new Date(2025, 4, 2, 8).getTime(), NOW)).toBe("2 mai 2025 08:00");
  });
});

describe("a bot's conversation", () => {
  const user = (id: string, when: number, over: Record<string, unknown> = {}): Item =>
    ({ id, kind: "user", text: id, at: when, ...over }) as Item;
  const agent = (id: string, when: number, over: Record<string, unknown> = {}): Item =>
    ({ id, kind: "agent", text: id, at: when, ...over }) as Item;

  it("joins one turn's answers in one bubble, where a search still finds each", () => {
    const entries = chatEntries(
      [user("u1", at(30, 9)), agent("a1", at(30, 9, 1)), agent("a2", at(30, 9, 2))],
      NOW,
    );
    expect(entries.map((e) => e.k)).toEqual(["day", "me", "bot"]);
    const answer = entries[2] as Extract<(typeof entries)[number], { k: "bot" }>;
    expect(answer.text).toBe("a1\n\na2");
    expect(answer.key).toBe("a1");
    expect(answer.also).toEqual(["a2"]);
  });

  it("keeps apart what a routine wrote and what went to another bot", () => {
    const entries = chatEntries(
      [
        agent("a1", at(30, 9)),
        agent("a2", at(30, 9, 1), { routine: { id: "r1", name: "Veille" } }),
        agent("a3", at(30, 9, 2), { sentTo: "nova" }),
      ],
      NOW,
    );
    expect(entries.filter((e) => e.k === "bot").map((e) => e.key)).toEqual(["a1", "a2", "a3"]);
  });

  it("starts a new day line after an hour of silence", () => {
    const entries = chatEntries(
      [user("u1", at(30, 8)), agent("a1", at(30, 8, 1)), user("u2", at(30, 10))],
      NOW,
    );
    expect(entries.map((e) => e.k)).toEqual(["day", "me", "bot", "day", "me"]);
  });

  it("shows another bot's message as its own, and leaves MoonAgentic's and the steps out", () => {
    const entries = chatEntries(
      [
        user("u1", at(30, 9), { from: "bot", fromBot: "nova" }),
        user("u2", at(30, 9), { byTeam: true }),
        { id: "th", kind: "thought", text: "…", at: at(30, 9) },
        agent("blank", at(30, 9), { text: "  " }),
      ],
      NOW,
    );
    expect(entries.map((e) => e.k)).toEqual(["day", "from"]);
    expect(entries[1]).toMatchObject({ k: "from", botId: "nova" });
  });

  it("says in a line what was allowed or answered", () => {
    const entries = chatEntries(
      [
        {
          id: "p1",
          kind: "permission",
          title: "Lire le dossier",
          options: [
            { optionId: "ok", name: "Oui", kind: "allow_once" },
            { optionId: "no", name: "Non", kind: "reject_once" },
          ],
          outcome: "no",
          at: at(30, 9),
        } as unknown as Item,
        {
          id: "q1",
          kind: "tool",
          title: "Question",
          status: "completed",
          form: "answered",
          answers: ["Paris", "demain"],
          at: at(30, 9),
        } as unknown as Item,
      ],
      NOW,
    );
    expect(entries.filter((e) => e.k === "asked").map((e) => (e as { text: string }).text)).toEqual(
      ["Refusé : Lire le dossier", "Ta réponse : Paris · demain"],
    );
  });

  it("opens by itself the latest message from another bot, unless the user wrote after it", () => {
    const from = chatEntries([user("f1", at(30, 9), { from: "bot", fromBot: "nova" })], NOW);
    expect(openedFrom(from)).toBe("f1");
    const answered = chatEntries(
      [user("f1", at(30, 9), { from: "bot", fromBot: "nova" }), user("u1", at(30, 9, 1))],
      NOW,
    );
    expect(openedFrom(answered)).toBeUndefined();
  });
});

describe("a bot's pages say", () => {
  it("how many routines are on", () => {
    expect(routinesLine(undefined)).toBe("");
    expect(routinesLine([])).toBe("Aucune");
    expect(routinesLine([{ active: false }])).toBe("En pause");
    expect(routinesLine([{ active: true }])).toBe("1 active");
    expect(routinesLine([{ active: true }, { active: true }, { active: false }])).toBe("2 actives");
  });

  it("when a routine runs next", () => {
    expect(nextRun(undefined, NOW)).toBe("—");
    expect(nextRun(at(30, 18), NOW)).toBe("aujourd'hui à 18:00");
    expect(nextRun(new Date(2026, 11, 1, 7).getTime(), NOW)).toBe("demain à 07:00");
    expect(nextRun(new Date(2026, 11, 3, 7).getTime(), NOW)).toBe("jeudi à 07:00");
    expect(nextRun(new Date(2026, 11, 24, 7).getTime(), NOW)).toBe("le 24 décembre à 07:00");
  });

  it("a name not taken, whatever its accents", () => {
    const bots = [bot({ id: "a", name: "Nova" }), bot({ id: "b", name: "nova 2" })];
    expect(uniqueName("Atlas", bots)).toBe("Atlas");
    expect(uniqueName("Nóva", bots)).toBe("Nóva 3");
    // Its own name is not taken from itself.
    expect(uniqueName("Nova", bots, "a")).toBe("Nova");
  });

  it("the first sentence of a personality, and a file's size", () => {
    expect(firstLine("Je surveille les prix. Puis je préviens.")).toBe("Je surveille les prix");
    expect(firstLine("Une ligne\nUne autre")).toBe("Une ligne");
    expect(fileSize(512)).toBe("512 o");
    expect(fileSize(12_400)).toBe("12 ko");
    expect(fileSize(3_400_000)).toBe("3,4 Mo");
    expect(fold("Éclair")).toBe("eclair");
  });
});
