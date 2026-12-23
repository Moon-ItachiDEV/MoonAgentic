import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scheduleWords } from "../../../server/src/bots.ts";
import { parseCodexLimits } from "../../../server/src/quotas.ts";
import { setLocale } from "./locale.ts";
import { activity, activityText, scheduleText, serverText } from "./messages/server.ts";

const french = () => void setLocale({ language: "fr", region: "fr-FR" });
beforeEach(() => void setLocale({ language: "en", region: "en-US" }));
afterEach(french);

it("says in English every schedule the server words in French", () => {
  const said = [
    "every 1h",
    "every 120m",
    "every 1m",
    "every 15m",
    "every 1d",
    "every 3d",
    "0 * * * *",
    "20 * * * *",
    "0 */6 * * *",
    "*/10 * * * *",
    "0 7 * * *",
    "0 9 * * 1-5",
    "30 10 * * 0,6",
    "0 8 * * 1",
    "0 8 * * 1,3",
    "0 8 15 * *",
    "2027-02-03T09:05",
    "0 0 1 1 *",
  ].map((schedule) => scheduleText(scheduleWords(schedule)));
  expect(said).toEqual([
    "Every hour",
    "Every 2 hours",
    "Every minute",
    "Every 15 minutes",
    "Every day",
    "Every 3 days",
    "Every hour",
    "Every hour, at minute 20",
    "Every 6 hours",
    "Every 10 minutes",
    "Every day at 07:00",
    "Weekdays at 09:00",
    "Weekends at 10:30",
    "Every Monday at 08:00",
    "On Monday, Wednesday at 08:00",
    "On day 15 of each month at 08:00",
    "Once, on 3 February at 09:05",
    "0 0 1 1 *",
  ]);
});

it("says in English the limits of a subscription", () => {
  const reading = parseCodexLimits({
    rateLimits: {
      primary: { usedPercent: 10, windowDurationMins: 300 },
      secondary: { usedPercent: 20, windowDurationMins: 2880 },
      credits: { unlimited: true },
    },
  });
  if (reading.state !== "ok") throw new Error("unread");
  const labels = [...reading.windows, ...reading.extras].map((x) => serverText(x.label));
  expect(labels).toEqual(["5-hour session", "2-day window", "Credits"]);
  expect(reading.windows.map((w) => serverText(w.short))).toEqual(["5 h", "2 d"]);
  expect(serverText("Semaine, tous modèles")).toBe("Week, all models");
  expect(serverText("semaine Opus")).toBe("Opus week");
  expect(serverText("Mode plan indisponible")).toBe("Plan mode unavailable");
  expect(serverText("Mode auto non confirmé")).toBe("Mode auto not confirmed");
});

it("says in English every line the activity log writes", () => {
  const source = readFileSync(
    new URL("../../../server/src/activity-log.ts", import.meta.url),
    "utf8",
  );
  const known = Object.values(activity).map(([fr]) => fr.replace("{1}", "…"));
  const written = [...source.matchAll(/(["`])([A-ZÀ-Ý][^"`\n]*)\1/g)]
    .map((m) => m[2]!.replace(/\$\{[^}]*\}/, "…"))
    // A text ending with a colon is for the console.
    .filter((text) => /[a-zà-ÿ]{3}/.test(text) && !text.endsWith(" :"));
  expect(written.filter((text) => !(known as string[]).includes(text))).toEqual([]);
  expect(activityText("PR #12 fermée sans fusion")).toBe("PR #12 closed without merging");
  expect(activityText("Appareil associé : iPhone")).toBe("Device paired: iPhone");
});

it("leaves an unknown label, and French, as they are", () => {
  expect(serverText("Codex Spark")).toBe("Codex Spark");
  french();
  expect(scheduleText("Tous les jours à 07:00")).toBe("Tous les jours à 07:00");
  expect(serverText("Semaine")).toBe("Semaine");
});
