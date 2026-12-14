import { it, expect, describe } from "vitest";
import { zip } from "../data-export.ts";
import { inspectBackup, makeBackup, numbered, simulate } from "./archive.ts";
import { readZip } from "./zip.ts";
import { seal, unseal } from "./profiles.ts";
const threads = Array.from({ length: 100 }, (_, i) => ({
  projectId: "projet-privé-" + (i % 5),
  text: "# Tâche " + i + "\nBonjour 👋 /home/élise\nsecret=abcd123456\nsession-privée\n",
}));
const chosen = numbered(threads, "session-privée");
const encoder = new TextEncoder();
const asArray = (m: Map<string, Uint8Array>) => [...m].map(([path, data]) => ({ path, data }));
const bytesOf = (m: Map<string, Uint8Array>) => new Uint8Array(zip(asArray(m)));
describe.each([1, 2, 3] as const)("portable edition %i", (version) => {
  it("restores 100 immutable copies, no source credentials, and cancels in progress", async () => {
    const original = JSON.stringify(threads);
    const { bytes, digest } = await makeBackup(chosen, version, "dark");
    const raw = new TextDecoder().decode(bytes);
    for (const secret of ["élise", "projet-privé", "abcd123456", "session-privée"])
      expect(raw).not.toContain(secret);
    const c = new AbortController();
    await expect(
      inspectBackup(bytes, c.signal, (n) => {
        if (n === 48) c.abort();
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    const profile = await inspectBackup(bytes, undefined, undefined, digest);
    expect(profile.version).toBe(version);
    expect(profile.theme).toBe(version === 3 ? "dark" : undefined);
    expect(profile.copies).toEqual(version === 1 ? chosen.map(({ text }) => ({ text })) : chosen);
    expect(threads).toHaveLength(100);
    expect(JSON.stringify(threads)).toBe(original);
    await expect(inspectBackup(bytes, undefined, undefined, "0".repeat(64))).rejects.toThrow(
      "globale",
    );
    const files = await readZip(bytes);
    for (const [path, data] of files) {
      if (path === "inventaire.json") continue;
      const other = data.slice();
      other[0] = other[0]! ^ 1;
      files.set(path, other);
    }
    // Repacking recomputes every ZIP CRC. The independent index must name every changed file.
    const reason = await inspectBackup(bytesOf(files)).then(
      () => "ok",
      (e) => String(e),
    );
    expect(reason).toContain("SHA-256");
    for (const path of files.keys()) if (path !== "inventaire.json") expect(reason).toContain(path);
    const damaged = bytes.slice();
    damaged[62] = damaged[62]! ^ 4;
    await expect(inspectBackup(damaged)).rejects.toThrow("CRC");
  });
});
it("distinguishes an old Markdown export, unknown versions and a missing or duplicate entry", async () => {
  const files = [
    { path: "d/fil.md", data: encoder.encode("Texte") },
    { path: "fils.json", data: encoder.encode('[{"file":"d/fil.md","secret":"skip me"}]') },
  ];
  const legacy = await inspectBackup(new Uint8Array(zip(files)));
  expect(legacy).toMatchObject({ version: 0, copies: [{ text: "Texte" }] });
  expect(simulate(legacy, {}, [], false, "light").ready).toBe(false);
  const duplicates = new Uint8Array(zip([...files, { ...files[0]!, path: "D/FIL.md" }]));
  await expect(inspectBackup(duplicates)).rejects.toThrow("ambigu");
  const malicious = new Uint8Array(zip([{ ...files[0]!, path: "a:/fil.md" }, files[1]!]));
  await expect(inspectBackup(malicious)).rejects.toThrow("chemin");
  const { bytes } = await makeBackup(chosen, 3, "light");
  await expect(inspectBackup(bytes.subarray(0, -9))).rejects.toThrow();
  const m = await readZip(bytes);
  m.delete("discussion-28.md");
  await expect(inspectBackup(bytesOf(m))).rejects.toThrow("discussion-28.md");
  m.set("inventaire.json", encoder.encode('{"format":"MoonAgentic","version":4,"files":[]}'));
  await expect(inspectBackup(bytesOf(m))).rejects.toThrow("Version");
});
it("simulates missing or locked projects, reference collisions and appearance conflicts", async () => {
  const library = await inspectBackup((await makeBackup(chosen, 3, "dark")).bytes);
  const projects = [{ id: "A" }, { id: "B" }, { id: "C", locked: true }];
  expect(
    simulate(library, { 1: "A", 2: "A", 3: "C", 4: "gone" }, projects, true, "light"),
  ).toMatchObject({ ready: false, clashes: 1, missing: 2, unbound: 1, themeConflict: true });
  expect(simulate(library, { 1: "A", 2: "B" }, projects, false, "light")).toMatchObject({
    ready: true,
    clashes: 0,
    missing: 0,
    unbound: 3,
    themeConflict: false,
  });
});
it("authenticates each new local profile, including its non-secret header, and discards a pending commit", async () => {
  const profile = {
    library: await inspectBackup((await makeBackup(chosen, 3, "dark")).bytes),
    links: { 1: "A" },
    useAppearance: true,
  };
  const phrase = "Une longue phrase locale.";
  const c = new AbortController();
  const row = await seal(profile, phrase, c.signal);
  expect(new TextDecoder().decode(row.data)).not.toContain("Bonjour");
  expect(await unseal(row, phrase)).toEqual(profile);
  await expect(unseal({ ...row, at: 0 }, phrase)).rejects.toThrow("endommagé");
  await expect(unseal(row, phrase + "!")).rejects.toThrow("incorrecte");
  const interrupted = seal(profile, phrase, c.signal);
  c.abort();
  await expect(interrupted).rejects.toMatchObject({ name: "AbortError" });
});
