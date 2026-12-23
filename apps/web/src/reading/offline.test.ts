import { it, expect } from "vitest";
import { sealReport } from "./offline.ts";

it("seals independent copies and binds the deadline, project and identifier to the encrypted body", async () => {
  const source = { projectId: "un projet", title: "titre local", body: "texte privé" };
  const pass = "phrase de démonstration";
  await expect(sealReport(source, "court", 60)).rejects.toThrow();
  await expect(sealReport(source, pass, 600)).rejects.toThrow();
  await expect(sealReport({ ...source, body: "é".repeat(300000) }, pass, 60)).rejects.toThrow();
  const [a, b] = await Promise.all([
    sealReport(source, pass, 15, 1000),
    sealReport(source, pass, 15, 1000),
  ]);
  expect(a.data).not.toEqual(b.data);
  expect(a.until - a.at).toBe(900000);
  expect(JSON.stringify(a)).not.toMatch(/un projet|texte privé|titre local/);
  const raw = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pass),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: Buffer.from(a.salt, "base64") },
    raw,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const { iv, data, salt: _, ...head } = a;
  const open = (header: typeof head) =>
    crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: Buffer.from(iv, "base64"),
        additionalData: new TextEncoder().encode(JSON.stringify(header)),
      },
      key,
      Buffer.from(data, "base64"),
    );
  expect(JSON.parse(new TextDecoder().decode(await open(head)))).toEqual({
    title: source.title,
    body: source.body,
  });
  for (const change of [{ until: head.until + 1 }, { scope: "elsewhere" }, { id: b.id }]) {
    await expect(open({ ...head, ...change })).rejects.toThrow();
  }
});
