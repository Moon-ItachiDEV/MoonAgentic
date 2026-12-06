import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopCrashLog, formatDesktopError, redactDesktopLine } from "../src/crash-log.ts";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempDir = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-desktop-log-"));
  return (dirs.push(dir), dir);
};

describe("DesktopCrashLog", () => {
  it("writes redacted lines, caps daily size, prunes old files, and formats errors", () => {
    const log = new DesktopCrashLog(tempDir());
    const day = new Date("2026-04-15T09:05:06");
    log.write("[main] crash token=abc123 Bearer mysecret12345678 ghp_abcdef123456", day);
    const out = readFileSync(log.file(day), "utf8");
    expect(out).toContain("09:05:06 [main] crash token=… Bearer … ghp_…");
    for (const s of ["abc123", "mysecret12345678", "ghp_abcdef123456"])
      expect(out).not.toContain(s);

    const dir = tempDir();
    writeFileSync(path.join(dir, "desktop-2026-04-01.log"), "old-1\n");
    writeFileSync(path.join(dir, "desktop-2026-04-02.log"), "old-2\n");
    const capped = new DesktopCrashLog(dir, 2, 120);
    const day2 = new Date("2026-04-15T10:00:00");
    for (const line of ["premiere ligne", "x".repeat(200), "ligne ignoree apres plafond"])
      capped.write(line, day2);
    const out2 = readFileSync(capped.file(day2), "utf8");
    expect(out2).toContain("premiere ligne");
    expect(out2).toContain("Journal bureau plein pour aujourd'hui");
    expect(out2).not.toContain("ligne ignoree apres plafond");
    expect(readdirSync(dir).sort()).toEqual(["desktop-2026-04-02.log", "desktop-2026-04-15.log"]);
    expect(formatDesktopError(new Error("boom"))).toContain("boom");
    expect(formatDesktopError("plain text")).toBe("plain text");
    expect(redactDesktopLine("key sk-ant-1234567890abcdef")).toBe("key sk-ant-…");
  });

  it("shares the server's redaction rules word for word and masks secrets in desktop logs", () => {
    const here = readFileSync(new URL("../src/redact.ts", import.meta.url), "utf8");
    const server = readFileSync(new URL("../../server/src/redact.ts", import.meta.url), "utf8");
    expect(here).toBe(server);
    const log = new DesktopCrashLog(tempDir());
    const sample =
      "connexion refusée password=fauxSecret01\nOPENAI_API_KEY=fauxSecret02\n" +
      "fatal: https://moi:fauxSecret03@git.example.com/x.git\n" +
      'Authorization: Basic dXNlcjpmYXV4U2VjcmV0MDQ=\n{"api_key": "fauxSecret05"}';
    log.write(sample);
    const content = readFileSync(log.file(), "utf8");
    const secrets = [
      "fauxSecret01",
      "fauxSecret02",
      "fauxSecret03",
      "fauxSecret05",
      "dXNlcjpmYXV4U2VjcmV0MDQ",
    ];
    for (const s of secrets) expect(content).not.toContain(s);
  });
});
