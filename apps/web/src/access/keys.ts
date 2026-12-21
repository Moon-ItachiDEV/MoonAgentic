import { tr } from "../i18n/text.ts";
import { useSyncExternalStore } from "react";
import { readPref, writePref } from "../prefs.ts";

export const commands = {
  get search() {
    return tr("searchChats");
  },
  get lock() {
    return tr("lockDevice");
  },
  get settings() {
    return tr("openSettings");
  },
  get projects() {
    return tr("openProjects");
  },
  get planner() {
    return tr("openPlanner");
  },
  get bots() {
    return tr("openBots");
  },
  get decisions() {
    return tr("openDecisions");
  },
  get compose() {
    return tr("focusMessage");
  },
};
export type Command = keyof typeof commands;
export const names = Object.keys(commands) as Command[];
export type Keymap = Record<Command, string>;
export const original: Keymap = {
  search: "Mod+K",
  lock: "Mod+Shift+L",
  settings: "",
  projects: "",
  planner: "",
  bots: "",
  decisions: "",
  compose: "",
};
export const none = Object.fromEntries(names.map((name) => [name, ""])) as Keymap;
export const choices = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", (l) => "Alt+Shift+" + l);
const valid = (action: Command, binding: unknown): binding is string =>
  typeof binding === "string" &&
  (!binding || binding === original[action] || choices.includes(binding));
export function conflicts(map: Keymap) {
  return names.filter(
    (name) =>
      !valid(name, map[name]) ||
      (!!map[name] && names.some((other) => other !== name && map[other] === map[name])),
  );
}
export function parseKeys(raw: string | null): Keymap {
  if (!raw) return original;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return original;
    const proposed = Object.fromEntries(
      names.map((name) => [name, valid(name, v[name]) ? v[name] : ""]),
    ) as Keymap;
    for (const name of conflicts(proposed)) proposed[name] = "";
    return proposed;
  } catch {
    return original;
  }
}
const mac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const ariaKey = (s: string) => s.replace("Mod", mac() ? "Meta" : "Control") || undefined;
export const formatKey = (s: string) =>
  (ariaKey(s) ?? "")
    .replace("Meta", "⌘")
    .replace("Control", "Ctrl")
    .replace("Shift", tr("shift"))
    .replaceAll("+", " + ");
export const titleKey = (title: string, s: string) =>
  s ? title + " (" + formatKey(s) + ")" : title;

let current = parseKeys(readPref("shortcuts"));
const listeners = new Set<() => void>();
function announce() {
  for (const f of listeners) f();
}
function receive(event: StorageEvent) {
  if (event.key !== "moonagentic.shortcuts" && event.key !== null) return;
  current = parseKeys(readPref("shortcuts"));
  announce();
}
function subscribe(f: () => void) {
  if (!listeners.size) window.addEventListener("storage", receive);
  listeners.add(f);
  return () => {
    listeners.delete(f);
    if (!listeners.size) window.removeEventListener("storage", receive);
  };
}
export const useKeymap = () => useSyncExternalStore(subscribe, () => current);
export function saveKeys(next: Keymap) {
  if (conflicts(next).length) throw Error(tr("conflictError"));
  const raw = JSON.stringify(next);
  writePref("shortcuts", raw);
  current = next;
  announce();
  return readPref("shortcuts") === raw;
}
type Press = Pick<
  KeyboardEvent,
  | "key"
  | "ctrlKey"
  | "metaKey"
  | "shiftKey"
  | "altKey"
  | "defaultPrevented"
  | "isComposing"
  | "repeat"
> & { code?: string };
/** No raw keystrokes or configurable browser / editing / VoiceOver chords. */
export function actionFor(
  e: Press,
  editing: boolean,
  map = current,
  isApple = mac(),
): Command | undefined {
  if (e.defaultPrevented || e.isComposing || e.repeat || editing || (e.ctrlKey && e.metaKey))
    return;
  const keyLetter = /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : undefined;
  const codeLetter = typeof e.code === "string" ? /^Key([A-Z])$/.exec(e.code)?.[1] : undefined;
  const mod = isApple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  let key = "";
  if (mod && !e.altKey && keyLetter) key = (e.shiftKey ? "Mod+Shift+" : "Mod+") + keyLetter;
  if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
    const letter = keyLetter ?? codeLetter;
    if (letter) key = "Alt+Shift+" + letter;
  }
  if (key) return names.find((n) => map[n] === key && valid(n, key));
}
export function shortcut(e: KeyboardEvent) {
  if (e.getModifierState?.("AltGraph")) return;
  const target = e.target instanceof HTMLElement ? e.target : undefined;
  const editing =
    !!target &&
    (target.isContentEditable ||
      !!target.closest(
        "textarea, input, select, [role=textbox], [role=combobox], [role=spinbutton]",
      ));
  // Keep the original search toggle inside its own box and the MoonAgentic
  // composer. The app-wide lock also needs to work from a settings dialog.
  // Remapped bindings still leave input fields alone.
  const key = actionFor(e, false);
  if (!editing) return key;
  if (key === "lock" && current.lock === original.lock) return key;
  if (
    key === "search" &&
    current.search === original.search &&
    target?.matches('#bottom textarea[role=combobox], input[aria-controls="ds-list"]')
  )
    return key;
}
