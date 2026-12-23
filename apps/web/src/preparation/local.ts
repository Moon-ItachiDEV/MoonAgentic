import { preparationText } from "../i18n/messages/preparation.ts";
import type { Version } from "./missions.ts";
import { readPref, writePref } from "../prefs.ts";
const PREFIX = "preparation.";
export function loadVersions(project: string): Version[] {
  try {
    const versions = JSON.parse(readPref(PREFIX + project + ".versions") ?? "[]") as Version[];
    if (Array.isArray(versions))
      return versions
        .filter(
          (t) =>
            t &&
            typeof t.id === "string" &&
            [t.name, t.body, t.needs, t.exclude, t.result].every((x) => typeof x === "string") &&
            Number.isSafeInteger(t.version) &&
            t.version > 0 &&
            Number.isFinite(t.saved),
        )
        .slice(0, 100);
  } catch {
    /* malformed data stays local */
  }
  return [];
}

export function saveVersions(project: string, previous: Version[], next: Version[]) {
  if (next.length > 100) return preparationText("n100VersionsDeviceDeleteOne");
  if (JSON.stringify(previous) !== JSON.stringify(loadVersions(project)))
    return preparationText("templatesHaveChangedDeviceOpen");
  const raw = JSON.stringify(next),
    key = PREFIX + project + ".versions";
  writePref(key, raw);
  return readPref(key) === raw ? "" : preparationText("cantSaveDevice");
}
export const readTerms = (id: string) => readPref(PREFIX + id + ".terms") ?? "";
export function saveTerms(id: string, text: string) {
  writePref(PREFIX + id + ".terms", text);
  return readTerms(id) === text;
}
