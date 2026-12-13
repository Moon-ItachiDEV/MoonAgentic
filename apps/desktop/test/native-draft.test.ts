import { it, expect, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, linkSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { NativeDraft, sharedPaths } from "../src/native-draft.ts";

it("maps twenty Explorer/Finder selections to five project roots, with a second scope check and explicit cancellation", async () => {
  const slot = new NativeDraft();
  const dir = mkdtempSync(path.join(tmpdir(), "moon-draft-"));
  try {
    const projects = Array.from({ length: 5 }, (_, i) => path.join(dir, "project" + i));
    for (const p of projects) mkdirSync(p);
    const resolve = async (id: string) => projects[Number(id)];
    for (let i = 0; i < 20; i++) {
      const n = i % 5,
        project = projects[n]!,
        id = String(n);
      const file = path.join(project, "version " + i + ".txt");
      const image = path.join(project, "image.png");
      writeFileSync(file, "Texte privé " + i);
      writeFileSync(image, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2]));
      const selected = sharedPaths(["app", "--share", file, image], false)!;
      const offer = slot.files(selected);
      expect(JSON.stringify(offer)).not.toContain("version");
      expect((await slot.inspect(offer.id, String((i + 1) % 5), resolve)).error).toMatch(
        /hors du projet/,
      );
      const found = await slot.inspect(offer.id, id, resolve);
      expect(found.text).toContain("Texte privé " + i);
      expect(found.files?.map((f) => f.type)).toEqual(["text/plain", "image/png"]);
      expect(JSON.stringify(found)).not.toContain("moon-draft-");
      if (i % 2 === 0) slot.clear(offer.id);
      else writeFileSync(file, "remplacé");
      expect((await slot.inspect(offer.id, id, resolve, found.fingerprint)).error).toMatch(
        /modifiée ou expirée/,
      );
    }
    expect(sharedPaths(["app", dir], false)).toBeUndefined();
    expect(sharedPaths(["app", dir], true)).toEqual([dir]);
    const pathToSecret = path.join(dir, ".env");
    writeFileSync(pathToSecret, "private");
    const project = projects[0]!,
      linked = path.join(project, "copie");
    linkSync(pathToSecret, linked);
    const draft = slot.files([linked]);
    expect((await slot.inspect(draft.id, "0", resolve)).error).toBeTruthy();
    if (process.platform !== "win32") {
      symlinkSync(pathToSecret, path.join(project, "secret.txt"));
      expect(
        (await slot.inspect(slot.files([path.join(project, "secret.txt")]).id, "0", resolve)).error,
      ).toMatch(/hors du projet/);
    }
    const key = slot.text("Sample").id;
    const lookup = vi.fn().mockResolvedValueOnce(project).mockResolvedValueOnce(undefined);
    expect((await slot.inspect(key, "0", lookup)).error).toBeTruthy();
    expect(lookup).toHaveBeenCalledTimes(2);
    expect((await slot.inspect(key, "0", resolve)).text).toBe("Sample");
  } finally {
    slot.clear();
    rmSync(dir, { recursive: true, force: true });
  }
});
it("expires clipboard contents after five minutes, and never accepts a stale id", async () => {
  vi.useFakeTimers();
  try {
    const slot = new NativeDraft(),
      a = slot.text("A"),
      b = slot.text("B");
    slot.clear(a.id);
    expect(slot.offer()).toEqual(b);
    expect((await slot.inspect(a.id, "p", async () => "/")).error).toBeTruthy();
    vi.advanceTimersByTime(300000);
    expect(slot.offer()).toBeUndefined();
    expect((await slot.inspect(b.id, "p", async () => "/")).error).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});
