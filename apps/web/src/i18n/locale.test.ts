import { afterEach, expect, it } from "vitest";
import { composerCommands } from "../commands.ts";
import { modelLabel } from "../model-label.ts";
import { formatPercent, quotaWarning } from "../quotas.ts";
import { clockLabel, time, date, number, parseLocale, regions, setLocale } from "./locale.ts";
import { catalog } from "./catalog.ts";
import { count, expand, form, formatMessage, plurals, tr } from "./text.ts";

afterEach(() => {
  setLocale({ language: "fr", region: "fr-FR" });
});

it("has a nonblank pair for every key with the same numbered fields, including plurals", () => {
  const fields = (s: string) => s.match(/\{\d+\}/g)?.sort() ?? [];
  const verify = (fr: string, en: string) => {
    expect(fr.trim()).toBeTruthy();
    expect(en.trim()).toBeTruthy();
    expect(fields(en), en).toEqual(fields(fr));
    const length = Array.from(fr.replace(/\{\d+\}/g, "")).length;
    expect(Array.from(expand(fr)).length).toBe(Array.from(fr).length + Math.ceil(length * 0.4));
  };
  type Bundle = {
    messages: Record<string, readonly [string, string]>;
    plurals?: Record<string, readonly [readonly [string, string], readonly [string, string]]>;
  };
  const bundles = import.meta.glob<Bundle>("./messages/*.ts", { eager: true });
  for (const messages of [catalog, ...Object.values(bundles).map((bundle) => bundle.messages)])
    for (const [fr, en] of Object.values(messages)) verify(fr, en);
  for (const forms of [plurals, ...Object.values(bundles).map((bundle) => bundle.plurals ?? {})])
    for (const [fr, en] of Object.values(forms)) {
      verify(fr[0], en[0]);
      verify(fr[1], en[1]);
    }
});
it("selects plurals by language and formats by region", () => {
  expect([0, 1, 2].map((n) => form("fr", n))).toEqual([0, 0, 1]);
  expect([0, 1, 2].map((n) => form("en", n))).toEqual([1, 0, 1]);
  expect(count("models", 0)).toEqual("0 modèle");
  expect(formatPercent(52)).toBe("52\u00a0%");
  const d = new Date(2026, 1, 14, 17, 30);
  for (const region of regions) {
    setLocale({ language: "en", region });
    expect(count("models", 0)).toBe("0 models");
    expect(count("threads", 1)).toBe("1 thread");
    expect(count("roles", 2)).toBe("2 roles");
    expect(count("progress", 1, 3)).toBe("1 of 3 done");
    expect(number(12345.6)).toBe((12345.6).toLocaleString(region));
    expect(clockLabel("17:30")).toBe(
      d.toLocaleTimeString(region, { hour: "2-digit", minute: "2-digit" }),
    );
    expect(date(d)).toBe(
      d.toLocaleDateString(region, { day: "numeric", month: "short", year: "numeric" }),
    );
  }
  setLocale({ language: "fr", region: "en-US" });
  expect(formatPercent(52)).toBe("52%");
  expect(count("quotas", 1007)).toBe("1,007 quotas");
  expect(clockLabel("17:30")).toMatch(/^05:30\sPM$/);
  expect(date(d)).toBe("Feb 14, 2026");
  expect(clockLabel("25:10")).toBe("25:10");
  expect(parseLocale("bad", "bad")).toEqual({ language: "fr", region: "fr-FR" });
  expect(parseLocale("en", undefined)).toEqual({ language: "en", region: "en-US" });
});
it("keeps literal schedules stable but follows the current zone for instants", () => {
  const original = process.env.TZ;
  const instant = Date.UTC(2026, 1, 14, 17, 30);
  try {
    for (const zone of [
      "America/Los_Angeles",
      "UTC",
      "Asia/Kathmandu",
      "Europe/Paris",
      "Australia/Adelaide",
    ]) {
      process.env.TZ = zone;
      for (const region of regions) {
        setLocale({ language: "fr", region });
        const options = { hour: "2-digit", minute: "2-digit" } as const;
        expect(time(instant)).toBe(new Date(instant).toLocaleTimeString(region, options));
        expect(clockLabel("17:30")).toBe(
          new Date(instant).toLocaleTimeString(region, { ...options, timeZone: "UTC" }),
        );
      }
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});
it("preserves identifiers, command templates, model names and opaque user text", () => {
  const tag = "Réglages /revue {1} $& $1 <i> 👁️";
  const commands = () =>
    composerCommands({
      agent: undefined,
      agentCommands: [{ name: "mémoire", description: "Projets" }],
      projectCommands: [{ name: "réglage", description: tag, template: "$ARGUMENTS" }],
    });
  const before = commands();
  const quota = {
    state: "ok" as const,
    extras: [],
    agentId: "demo",
    windows: [{ label: "day", short: "24h", usedPercent: 89 }],
  };
  const originalWarning = quotaWarning(quota, "Réglages");
  setLocale({ language: "en", region: "en-US" });
  expect(commands().map((c) => c.name)).toEqual(before.map((c) => c.name));
  expect(
    commands()
      .filter((c) => c.source !== "app")
      .map((c) => [c.name, c.template, c.description]),
  ).toEqual([
    ["réglage", "$ARGUMENTS", tag],
    ["mémoire", undefined, "Projets"],
  ]);
  expect(modelLabel({ id: "projets", name: "Projets" })).toBe("Projets");
  expect(tr("actionsOf", tag)).toBe("Actions for " + tag);
  expect(formatMessage("{{1}} {1}", [tag], true)).toContain("{" + tag + "} " + tag);
  expect(originalWarning?.key).toBeTruthy();
  expect(quotaWarning(quota, "Réglages")?.key).toBe(originalWarning?.key);
  expect(quotaWarning(quota, "Réglages")?.text).toBe("Réglages used 89% (24h).");
});
