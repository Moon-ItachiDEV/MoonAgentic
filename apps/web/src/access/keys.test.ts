import { it, expect } from "vitest";
import { actionFor, original, none, parseKeys, choices, names, conflicts } from "./keys.ts";
const event = {
  key: "k",
  ctrlKey: true,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
  isComposing: false,
  repeat: false,
};
it("does not capture text editing, browser actions, IME, repeated events or assistive modifiers", () => {
  expect(actionFor(event, false, original, false)).toBe("search");
  expect(actionFor(event, true, original, false)).toBeUndefined();
  expect(actionFor({ ...event, key: "L", shiftKey: true }, false, original, false)).toBe("lock");
  expect(actionFor({ ...event, ctrlKey: false, metaKey: true }, false, original, true)).toBe(
    "search",
  );
  for (const patch of [
    { isComposing: true },
    { defaultPrevented: true },
    { repeat: true },
    { metaKey: true },
    { altKey: true },
    { shiftKey: true },
    { ctrlKey: false },
    { ctrlKey: false, altKey: true, shiftKey: true },
  ]) {
    expect(actionFor({ ...event, ...patch }, false, original, false)).toBeUndefined();
  }
  for (const key of [
    "Tab",
    "Escape",
    "Enter",
    "0",
    "=",
    "+",
    "-",
    "w",
    "r",
    "t",
    "f",
    "p",
    "s",
    "a",
    "l",
    "c",
    "v",
    "x",
    "z",
    "y",
    "u",
    "b",
    "n",
    "i",
    "F1",
    "Dead",
    "Process",
  ]) {
    expect(actionFor({ ...event, key }, false, original, false)).toBeUndefined();
  }
});
it("round-trips an opt-in binding for each action and rejects reserved or duplicate choices", () => {
  for (const name of names)
    for (const value of choices) {
      const map = { ...none, [name]: value },
        e = { ...event, ctrlKey: false, altKey: true, shiftKey: true, key: value.at(-1)! };
      expect(actionFor(e, false, parseKeys(JSON.stringify(map)))).toBe(name);
      expect(actionFor(e, true, map)).toBeUndefined();
    }
  const mixed = { ...original, compose: "Alt+Shift+C", projects: "Alt+Shift+C", lock: "Mod+W" };
  expect(conflicts(mixed).sort()).toEqual(["compose", "lock", "projects"]);
  expect(parseKeys(JSON.stringify(mixed))).toEqual({ ...none, search: "Mod+K" });
  expect(actionFor(event, false, none, false)).toBeUndefined();
  expect(parseKeys(null)).toEqual(original);
  expect(
    actionFor(
      { ...event, ctrlKey: false, altKey: true, shiftKey: true, key: "Å", code: "KeyA" },
      false,
      { ...none, settings: "Alt+Shift+A" },
      true,
    ),
  ).toBe("settings");
});
