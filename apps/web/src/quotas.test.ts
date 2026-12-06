import { type AgentQuota, limitsModel } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as Q from "./quotas.ts";
import { makeAgent } from "./test-helpers.ts";

const quota = (agentId: string, ...used: number[]): AgentQuota => ({
  agentId,
  state: "ok",
  windows: used.map((u, i) => ({ label: `W${i}`, short: `w${i}`, usedPercent: u })),
  extras: [],
});
const agent = (id: string, available = true) =>
  makeAgent({ id, name: id.toUpperCase(), short: id.slice(0, 2), available });
const grp = (short: string, models: string[], usedPercent: number) => ({
  label: short,
  short,
  model: short.split(" ").at(-1)!,
  models,
  usedPercent,
});

describe("quotas", () => {
  it("picks tightest window per agent, model, or model group, and builds warnings", () => {
    expect(Q.tightest(quota("a", 20, 86, 40))?.label).toBe("W1");
    expect(Q.tightest({ ...quota("a", 20), state: "unreadable" })).toBeUndefined();
    expect(Q.tightest({ ...quota("a", 20), state: "loading" })).toBeUndefined();
    expect(Q.tightest(undefined)).toBeUndefined();

    const claude: AgentQuota = {
      ...quota("claude", 30),
      windows: [
        { label: "Session de 5 h", short: "5 h", usedPercent: 30 },
        { label: "Semaine, Fable", short: "semaine Fable", model: "Fable", usedPercent: 100 },
        { label: "Semaine, Opus", short: "semaine Opus", model: "Opus", usedPercent: 85 },
      ],
    };
    const claudeCases: [(string | undefined)[] | undefined, string][] = [
      [undefined, "5 h"],
      [["claude-fable-5-2", undefined], "semaine Fable"],
      [["default", "Opus 5.5"], "semaine Opus"],
      [["sonnet", "Sonnet 5.5"], "5 h"],
    ];
    for (const [ids, exp] of claudeCases) expect(Q.tightest(claude, ids)?.short).toBe(exp);

    const lim = (model: string, ids: string[]) =>
      limitsModel({ label: model, short: model, model, usedPercent: 100 }, ids);
    const lims: [string, string[], boolean][] = [
      ["Fable 5.2", ["claude-fable-5-2"], true],
      ["Fable 5.2", ["claude-fable-5-3", "Fable 5.3"], false],
      ["Claude Fable", ["claude-sonnet-5-5", "Sonnet 5.5"], false],
      ["Claude Fable", ["claude-fable-5-2"], true],
      ["Opus", ["claude-opus-5-5"], true],
      ["Opus", ["opusculum"], false],
    ];
    for (const [m, ids, exp] of lims) expect(lim(m, ids)).toBe(exp);

    expect(Q.quotaWarning(claude, "Claude Code")).toBeUndefined();
    expect(Q.quotaWarning(claude, "Claude Code", Date.now(), ["fable"])).toMatchObject({
      level: "full",
      text: "Claude Code a atteint sa limite (semaine Fable).",
      brief: "Limite atteinte (semaine Fable)",
    });
    const pct = Q.formatPercent(85);
    expect(Q.quotaWarning(claude, "Claude Code", Date.now(), ["opus"])).toMatchObject({
      level: "warn",
      text: `Claude Code a utilisé ${pct} (semaine Opus).`,
      brief: `${pct} (semaine Opus)`,
    });

    const agy: AgentQuota = {
      agentId: "antigravity",
      state: "ok",
      extras: [],
      windows: [
        grp("5 h Gemini", ["Gemini 4 Neon", "Orchestrator (Neon)"], 14),
        grp("semaine Gemini", ["Gemini 4 Neon", "Orchestrator (Neon)"], 86),
        grp("semaine Claude et GPT", ["Claude Opus 5.5", "GPT-OSS 120B"], 100),
      ],
    };
    expect(limitsModel(agy.windows[0]!, ["gemini-4-neon"])).toBe(true);
    expect(limitsModel(agy.windows[0]!, ["x", "Claude Opus 5.5"])).toBe(false);
    expect(limitsModel(agy.windows[2]!, ["claude-opus-5-5"])).toBe(true);
    expect(Q.tightest(agy, ["gemini-4-neon", "Gemini 4 Neon"])?.short).toBe("semaine Gemini");
    expect(Q.tightest(agy, ["opus", "Claude Opus 5.5"])?.short).toBe("semaine Claude et GPT");
    expect(Q.tightest(agy, ["mystery"])).toBeUndefined();
    expect(Q.tightest(agy)?.short).toBe("semaine Claude et GPT");
    const agyWarn = Q.quotaWarning(agy, "Antigravity", Date.now(), ["Gemini 4 Neon"]);
    expect(agyWarn).toMatchObject({
      level: "warn",
      key: expect.stringContaining("semaine Gemini"),
    });
  });

  it("formats levels, percents, reset times, readAgo, roomiest, stable keys, and seen map", () => {
    expect([79.9, 80, 99, 100, 120].map(Q.quotaLevel).join(",")).toBe("ok,warn,warn,full,full");
    expect(Q.formatPercent(85.6)).toBe("86\u00a0%");
    const d = (m: number, day: number, h: number, min: number) =>
      new Date(2026, m, day, h, min).getTime();
    const now = d(10, 23, 10, 0);
    const resets: [number, string][] = [
      [now - 60_000, "bientôt"],
      [now, "bientôt"],
      [d(10, 23, 14, 20), "à 14:20"],
      [d(10, 24, 9, 5), "demain à 09:05"],
      [d(10, 27, 18, 40), "vendredi à 18:40"],
      [d(11, 2, 7, 0), "le 2 déc. à 07:00"],
    ];
    for (const [t, exp] of resets) expect(Q.formatReset(t, now)).toBe(exp);
    expect([Q.readAgo(1000, 30_000), Q.readAgo(0, 3 * 60_000), Q.readAgo(0, 125 * 60_000)]).toEqual(
      ["Lu à l'instant", "Lu il y a 3 min", "Lu il y a 2 h"],
    );
    const agents = [agent("a"), agent("b"), agent("c"), agent("d", false)];
    const qs = [quota("a", 90), quota("b", 60), quota("c", 10), quota("d", 5)];
    expect(Q.roomiest(qs, agents, "a")?.id).toBe("c");
    expect(Q.roomiest([quota("a", 90), quota("b", 85)], agents, "a")).toBeUndefined();
    expect(Q.quotaWarning(quota("a", 50), "A")).toBeUndefined();
    const base = Date.parse("2026-11-23T14:00:00.000Z");
    const wk = (usedPercent: number, resetsAt: number) => {
      const windows = [{ label: "Semaine", short: "semaine", usedPercent, resetsAt }];
      return Q.quotaWarning({ ...quota("a", usedPercent), windows }, "Codex", base - 3_600_000);
    };
    const w1 = wk(86, base);
    expect(w1).toMatchObject({ level: "warn", text: "Codex a utilisé 86\u00a0% (semaine)." });
    expect(w1?.key).toBe(wk(87, base + 1_200)?.key);
    expect(Q.quotaWarning(quota("a", 100), "A")?.level).toBe("full");
    for (const bad of [null, "claude:5h:123:warn", "[]"])
      expect(Q.parseSeenQuotas(bad)).toEqual({});
    const seen = JSON.stringify({ claude: "k1", codex: "k2", bad: 42 });
    expect(Q.parseSeenQuotas(seen)).toEqual({ claude: "k1", codex: "k2" });
  });
});
