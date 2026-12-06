import { describe, expect, it, vi } from "vitest";
import { renameKey, sendRename } from "./rename.ts";

describe("renaming a thread in its header", () => {
  // Neon's review of PR #176: offline, « Connexion coupée » was replaced by « Discussion renommée ».
  it("notifies only when sent, and leaves Enter/Esc to an active IME composition", () => {
    const offline = { send: vi.fn(() => false), notify: vi.fn() };
    sendRename(offline, "t1", "Nouveau nom", true);
    const msg = { type: "thread.rename", threadId: "t1", title: "Nouveau nom" };
    expect(offline.send).toHaveBeenCalledWith(msg);
    expect(offline.notify).not.toHaveBeenCalled();
    const online = { send: vi.fn(() => true), notify: vi.fn() };
    sendRename(online, "t1", "Nouveau nom", true);
    expect(online.notify).toHaveBeenCalledWith("Discussion renommée");
    sendRename(online, "t2", "Autre", false);
    expect(online.notify).toHaveBeenLastCalledWith("Fil renommé");

    // Same review: Enter or Esc that ends a composition (IME) is the composition's, not the field's.
    const k = (key: string, isComposing: boolean) => renameKey({ key, isComposing });
    const got = [
      k("Enter", true),
      k("Escape", true),
      k("Enter", false),
      k("Escape", false),
      k("a", false),
    ];
    expect(got).toEqual([undefined, undefined, "save", "cancel", undefined]);
  });
});
