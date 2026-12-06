// The iPhone widgets' script (public/widget-iphone.js), run against a stand-in for Scriptable.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type Phone, runScript } from "./scriptable.ts";

const SCRIPT = path.join(import.meta.dirname, "../public/widget-iphone.js");
const [URL, KEY] = ["https://mini.example.ts.net", "moonagentic.widget"];
const [NOW, MIN, HOUR] = [new Date(2026, 10, 26, 18, 42).getTime(), 60_000, 3_600_000];
const at = (h: number, m: number, day = 26) => new Date(2026, 10, day, h, m).getTime();
const win = (label: string, short: string, used: number, resetsAt: number) => ({
  label,
  short,
  used,
  resetsAt,
});
const thr = (title: string, project: string, by: string, state: string, mins?: number) => ({
  title,
  project,
  by,
  state,
  ...(mins !== undefined ? { since: NOW - mins * MIN } : {}),
});
const q = (id: string, name: string, tight: number, windows: ReturnType<typeof win>[]) => ({
  id,
  name,
  tight,
  windows,
});

export const sample = (hermes: Record<string, unknown> = {}) => ({
  at: NOW,
  quotas: [
    q("claude", "Claude Code", 0, [
      win("Session de 5 h", "5 h", 86, at(20, 40)),
      win("Semaine, tous modèles", "semaine", 31, at(9, 0, 30)),
    ]),
    q("codex", "Codex", 1, [
      win("Session de 5 h", "5 h", 12, at(21, 15)),
      win("Semaine", "semaine", 44, at(14, 20, 28)),
    ]),
    q("antigravity", "Antigravity", 0, [
      win("Session de 5 h, Gemini", "5 h", 22, at(19, 55)),
      win("Semaine, Gemini", "semaine", 9, at(8, 0, 1)),
    ]),
  ],
  waiting: 1,
  running: 3,
  threads: [
    thr("Autoriser git push", "MoonAgentic", "Opus 5.5", "waiting", 4),
    thr("Concevoir les widgets iPhone", "MoonAgentic", "Fable 5.2", "running", 12),
    thr("Revue de la PR 174", "MoonAgentic", "Gemini 4 Neon", "running", 31),
    thr("Résumer les mails du jour", "Discussions", "Hermes", "running", 6),
    thr("Un cinquième fil", "MoonAgentic", "Codex", "running"),
  ],
  hermes: {
    state: "working",
    title: "Résumer les mails du jour",
    project: "Discussions",
    at: NOW - 6 * MIN,
    log: [
      { what: "Message au coordinateur", project: "MoonAgentic", at: at(18, 40) },
      { what: "Autorisation répondue · Déploiement", project: "MoonAgentic", at: at(18, 12) },
      { what: "Message au fil · Revue de la PR 174", project: "MoonAgentic", at: at(17, 58) },
    ],
    ...hermes,
  },
});

const linked = (discord = "", url = URL, token = "jeton") =>
  new Map([[KEY, JSON.stringify({ url, token, discordText: "", discord })]]);
export const phone = (data: unknown = sample(), more: Partial<Phone> = {}): Phone => ({
  keychain: linked(),
  answer: (url, req) =>
    url === `${URL}/api/widget`
      ? req.headers.authorization === "Bearer jeton"
        ? { status: 200, body: JSON.stringify(data) }
        : { status: 401 }
      : { status: url === `${URL}/hermes-avatar.jpg` ? 200 : 404 },
  ...more,
});
const run = (p: Phone, opt?: Parameters<typeof runScript>[2]) => runScript(SCRIPT, p, opt);
const show = async (family: string, parameter?: string, data: unknown = sample(), more = {}) =>
  (await run(phone(data, more), { family, ...(parameter ? { parameter } : {}) })).widget!;
const txt = async (f: string, p?: string, d?: unknown, m?: Partial<Phone>) =>
  (await show(f, p, d, m)).texts();
const paired = () => ({ status: 200, body: JSON.stringify({ token: "jeton" }) });
const savedOf = (r: { keychain: Map<string, string> }) => JSON.parse(r.keychain.get(KEY)!);
const runPair = (fields?: string[], more: Partial<Phone> = {}) =>
  run({
    alerts: [{ pick: 0 }, { pick: 0, ...(fields ? { fields } : {}) }],
    answer: paired,
    ...more,
  });
const statusOf = (status: number) => () => ({ status });

describe("home, lock screen, and Hermes widgets", () => {
  it("renders small, medium, large, and lock-screen families with expected texts and refresh", async () => {
    const medExp =
      "Abonnements|86|Claude|5 h · 20:40|44|Codex|Semaine · sam.|22|Antigravity|5 h · 19:55";
    const cases: [string, string | undefined, string, unknown?][] = [
      ["small", "claude", "Claude|86|5 h|20:40|31|Semaine|lun. 09:00"],
      ["small", "fils", "Fils|1|t'attend|3|au travail|Autoriser git push"],
      ["medium", undefined, medExp],
      ["accessoryInline", undefined, "Claude 86 % · 1 t'attend"],
      ["accessoryInline", undefined, "Claude 86 % · 3 au travail", { ...sample(), waiting: 0 }],
      [
        "accessoryInline",
        "hermes",
        "Hermes t'attend · 18:31",
        sample({ state: "waiting", at: at(18, 31) }),
      ],
      ["accessoryRectangular", undefined, "Claude|86|Codex|44|Antigravity|22"],
      ["accessoryRectangular", "hermes", "Hermes|Au travail|Résumer les mails du jour"],
      ["accessoryCircular", undefined, "86|Claude"],
      ["accessoryCircular", "codex", "12|Codex"],
      ["accessoryCircular", "fils", "1|t'attend"],
      ["accessoryCircular", "fils", "2|t'attendent", { ...sample(), waiting: 2 }],
      ["accessoryCircular", "hermes", "0|Hermes"],
    ];
    for (const [f, p, exp, d] of cases) expect((await txt(f, p, d)).join("|")).toBe(exp);
    expect((await txt("small", "codex")).slice(0, 2)).toEqual(["Codex", "12"]);
    expect((await txt("small"))[0]).toBe("Claude");
    const med = await show("medium");
    expect(med.url).toBe(URL);
    expect(med.refreshAfterDate!.getTime() - Date.now()).toBeGreaterThan(14 * MIN);
    const large = await txt("large");
    expect(large.slice(0, 4)).toEqual(["86", "Claude", "Session de 5 h", "20:40"]);
    expect(large).toContain("sam. 14:20");
    const largeRows =
      "Autoriser git push|MoonAgentic · Opus 5.5|4 min|Concevoir les widgets iPhone|MoonAgentic · Fable 5.2|12 min|" +
      "Revue de la PR 174|MoonAgentic · Gemini 4 Neon|31 min|Résumer les mails du jour|Discussions · Hermes|6 min";
    expect(large.slice(12).join("|")).toBe(largeRows);
  });

  it("renders all Hermes states, Discord links, journal/discord medium, unknown, and uninstalled", async () => {
    const acted = { state: "acted", title: "Message au coordinateur", at: at(18, 40) };
    const states: [Record<string, unknown>, string][] = [
      [{}, "Hermes|Au travail|Résumer les mails du jour"],
      [{ state: "rest", title: undefined, at: at(14, 5) }, "Hermes|Au repos|depuis 14:05"],
      [{ state: "off", title: undefined, at: at(17, 2) }, "Hermes|Déconnecté|depuis 17:02"],
      [{ state: "waiting", at: at(18, 31) }, "Hermes|T'attend|Message de 18:31"],
      [
        { state: "asks", title: "Autoriser git push" },
        "Hermes|Demande un accord|Autoriser git push",
      ],
      [{ state: "done", at: at(18, 36) }, "Hermes|Terminé|Résumer les mails du jour · 18:36"],
      [{ state: "error", at: at(18, 20) }, "Hermes|Arrêté|Résumer les mails du jour · 18:20"],
      [acted, "Hermes|Vient d'agir|Message au coordinateur · 18:40"],
    ];
    for (const [hermes, exp] of states)
      expect((await txt("small", "hermes", sample(hermes))).join("|")).toBe(exp);

    const discord = "discord://-/channels/1/2";
    const more = { keychain: linked(discord) };
    const waiting = sample({ state: "waiting" });
    expect((await show("small", "hermes", waiting, more)).url).toBe(discord);
    expect((await show("accessoryRectangular", "hermes", waiting, more)).url).toBe(discord);
    expect((await show("small", "hermes", sample(), more)).url).toBe(URL);
    expect((await show("small", "hermes", waiting)).url).toBe(URL);

    const logExp =
      "Hermes · Journal|Au travail|6 min|Message au coordinateur|18:40|" +
      "Autorisation répondue · Déploiement|18:12|Message au fil · Revue de la PR 174|17:58";
    expect((await txt("medium", "hermes journal")).join("|")).toBe(logExp);
    const waitD = sample({
      state: "waiting",
      title: "Autoriser git push",
      project: "MoonAgentic",
      at: at(18, 31),
    });
    const discExp = "Hermes · Discord|T'attend|18:31|Autoriser git push · MoonAgentic";
    expect((await txt("medium", "hermes discord", waitD)).join("|")).toBe(discExp);
    expect(await txt("small", "hermes", { ...sample(), hermes: undefined })).toEqual([
      "Hermes",
      "Pas installé",
    ]);

    const future = sample({ state: "nouveau", title: "Un état futur" });
    expect(await txt("accessoryInline", "hermes", future)).toEqual(["Hermes"]);
    expect((await txt("accessoryRectangular", "hermes", future))[0]).toBe("Hermes");
    expect(await txt("small", "hermes", future)).toContain("Un état futur");
    expect((await txt("medium", "hermes journal", future))[0]).toBe("Hermes · Journal");
  });
});

describe("access, offline cache, portraits, lock screen errors, and pairing form", () => {
  it("pairs with a code, rejects bad codes/links/non-JSON, and stays idle when unlinked", async () => {
    const ok = await runPair([`${URL}/`, "123-456", "https://discord.com/channels/11/22"], {
      answer: (url, req) => {
        expect([url, req.method, req.headers["content-type"]]).toEqual([
          `${URL}/api/pair`,
          "POST",
          "application/json",
        ]);
        expect(JSON.parse(req.body!)).toEqual({ code: "123-456", name: "Widgets iPhone" });
        return { status: 200, body: JSON.stringify({ id: "d1", token: "jeton-neuf" }) };
      },
    });
    expect(savedOf(ok)).toEqual({
      url: URL,
      token: "jeton-neuf",
      discordText: "https://discord.com/channels/11/22",
      discord: "discord://-/channels/11/22",
    });
    expect(ok.alerts.at(-1)!.title).toBe("Relié");

    const bad = await runPair([URL, "000-000", ""], {
      answer: () => ({ status: 401, body: JSON.stringify({ message: "Ce code ne marche pas." }) }),
    });
    expect(bad.keychain.has(KEY)).toBe(false);
    expect(bad.alerts.at(-1)).toMatchObject({
      title: "Pas relié",
      message: "Ce code ne marche pas.",
    });

    const unlinked = await run({ answer: statusOf(500) }, { family: "small" });
    expect(unlinked.widget!.texts().join(" ")).toContain("lance ce script");
    expect(unlinked.asked).toEqual([]);

    const dm = await runPair([URL, "123-456", "https://discord.com/channels/@me/42"]);
    expect(savedOf(dm).discord).toBe("discord://-/channels/@me/42");
    const wrong = await runPair([URL, "123-456", "discord salon moonagentic"]);
    expect(wrong.keychain.get(KEY)).toBeUndefined();
    expect(wrong.alerts.at(-1)).toMatchObject({
      title: "Pas relié",
      message: expect.stringContaining("Discord"),
    });

    for (const status of [403, 502]) {
      const r = await runPair([URL, "123-456", ""], {
        answer: () => ({ status, body: status === 502 ? "<html>Bad Gateway</html>" : "" }),
      });
      const said = r.alerts.at(-1)!;
      expect(said).toMatchObject({
        title: "Pas relié",
        message: expect.stringContaining(String(status)),
      });
      expect(said.message).not.toMatch(/JSON|Unexpected/);
    }
    const empty = await runPair(undefined, { answer: statusOf(500) });
    expect([empty.pages, empty.asked]).toEqual([[], []]);
    expect(empty.alerts.at(-1)).toMatchObject({
      title: "Pas relié",
      message: expect.stringMatching(/adresse/),
    });
  });

  it("handles revoked access, offline cache, preview, avatar retry, and lock-screen compact errors", async () => {
    const files = new Map<string, string>();
    const old = { ...sample(), at: Date.now() - 2 * HOUR };
    await run(phone(old, { files }), { family: "small", parameter: "fils" });
    const cut = await run(phone(old, { files, answer: statusOf(401) }), { family: "small" });
    expect(cut.widget!.texts().join(" ")).toContain("Accès retiré");
    const away = await run(phone(old, { files, answer: statusOf(0) }), {
      family: "small",
      parameter: "fils",
    });
    expect(away.widget!.texts()[0]).toBe("Fils");
    expect(away.widget!.texts()[1]).toMatch(/^\d\d:\d\d$/);
    expect(away.widget!.texts()).toContain("Autoriser git push");
    const never = await run(phone(old, { answer: statusOf(0) }), { family: "small" });
    expect(never.widget!.texts().join(" ")).toContain("ne répond pas");
    const preview = await run(phone(sample(), { alerts: [{ pick: 3 }] }));
    expect([preview.widget!.presented, preview.widget!.texts()[0]]).toEqual([
      "medium",
      "Abonnements",
    ]);

    const imgs = (w: { html: (t: "light") => string }) =>
      (w.html("light").match(/<img /g) ?? []).length;
    const avatarFiles = new Map<string, string | null>();
    let portrait = 404;
    const answer: Phone["answer"] = (u) =>
      u.endsWith("/hermes-avatar.jpg")
        ? { status: portrait }
        : { status: 200, body: JSON.stringify(sample()) };
    const opts = { family: "small", parameter: "hermes" };
    const first = await run(phone(sample(), { files: avatarFiles, answer }), opts);
    expect(imgs(first.widget!)).toBe(0);
    portrait = 200;
    const second = await run(phone(sample(), { files: avatarFiles, answer }), opts);
    expect(second.asked).toContain(`GET ${URL}/hermes-avatar.jpg`);
    expect(imgs(second.widget!)).toBe(1);

    for (const family of ["accessoryInline", "accessoryCircular", "accessoryRectangular"]) {
      expect((await show(family)).padding).toEqual([0, 0, 0, 0]);
      const c = (await run(phone(sample(), { answer: statusOf(401) }), { family })).widget!;
      expect([c.texts(), c.backgroundColor, c.refreshAfterDate instanceof Date]).toEqual([
        ["Accès retiré"],
        undefined,
        true,
      ]);
      const off = await run(phone(sample(), { answer: statusOf(0) }), { family });
      expect(off.widget!.texts()).toEqual(["Injoignable"]);
      const unl = await run({ answer: statusOf(500) }, { family });
      expect(unl.widget!.texts()).toEqual(["À relier"]);
    }
  });

  it("falls back to HTML form on iPhone, cancels cleanly on close, normalizes URLs, and escapes prefill", async () => {
    const ok = await runPair([URL, "123-456", ""], {
      fieldValuesLost: true,
      form: [` ${URL}/ `, " 123-456 ", ""],
    });
    expect([ok.pages.length, ok.asked]).toEqual([1, [`POST ${URL}/api/pair`]]);
    expect(ok.pages[0]).toContain("Code d'appairage");
    expect(ok.alerts.at(-1)).toMatchObject({ title: "Relié" });
    expect(savedOf(ok)).toMatchObject({ url: URL, token: "jeton" });

    for (const extra of [
      { fieldValuesLost: true },
      { fieldValuesLost: true, formRejectsOnClose: true },
    ]) {
      const closed = await runPair([URL, "123-456", ""], extra);
      await new Promise((r) => setTimeout(r, 5));
      expect([closed.asked, closed.keychain.has(KEY)]).toEqual([[], false]);
    }

    const noScheme = await runPair(["mini.example.ts.net/", "123-456", ""]);
    expect(noScheme.keyboards.map((k) => k.keyboard)).toEqual(["url", "default", "default"]);
    expect([noScheme.asked, savedOf(noScheme).url]).toEqual([[`POST ${URL}/api/pair`], URL]);

    const letters = await runPair(undefined, {
      fieldValuesLost: true,
      form: ["mini.example.ts.net", "ABCD2345", "discord.com/channels/1/2"],
    });
    expect(letters.pages[0]).toContain('<form id="f" novalidate>');
    expect(letters.pages[0]).not.toMatch(/inputmode="numeric"|type="number"/);
    expect(letters.asked).toEqual([`POST ${URL}/api/pair`]);
    expect(savedOf(letters)).toMatchObject({ url: URL, discord: "discord://-/channels/1/2" });

    const escaped = await run({
      fieldValuesLost: true,
      keychain: linked("", 'https://a"><b>.ts.net', "t"),
      alerts: [{ pick: 7 }, { pick: 0 }],
      answer: paired,
    });
    expect(escaped.pages[0]).toContain('value="https://a&quot;&gt;&lt;b&gt;.ts.net"');

    const fields = ["https://autre.example.ts.net", "", "https://discord.com/channels/1/2"];
    const partial = await run({
      emptyFieldsNull: true,
      keychain: linked("", URL, "t"),
      alerts: [{ pick: 7 }, { pick: 0, fields }],
      answer: paired,
    });
    expect(partial.pages[0]).toContain('value="https://autre.example.ts.net"');
    expect(partial.pages[0]).toContain('value="https://discord.com/channels/1/2"');
  });
});
