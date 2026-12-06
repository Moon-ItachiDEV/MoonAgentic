import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import * as KA from "../src/keep-awake.ts";

describe("keeping the computer awake", () => {
  it("picks the right blocker per OS and holds system and display during an update", () => {
    // « prevent-app-suspension » is PowerRequestExecutionRequired on Windows 8 and later: it
    // keeps the app from being suspended, not the computer from sleeping (27/11, mini-PC
    // in modern standby at 14:33 with « Empêcher la veille » on).
    const kinds = (["win32", "darwin", "linux"] as const).map(KA.sleepBlockerKind);
    expect(kinds).toEqual([
      "prevent-display-sleep",
      "prevent-app-suspension",
      "prevent-app-suspension",
    ]);

    expect(KA.AWAKE_FLAGS).toBe(0x80000003);
    const script = KA.keepAwakeScript(KA.UPDATE_AWAKE_SECONDS);
    expect(script).toContain("SetThreadExecutionState([uint32]2147483651)");
    expect(script).toContain("Start-Sleep -Seconds 900");
    expect(KA.keepAwakeScript(-5)).toContain("Start-Sleep -Seconds 1");
    expect(KA.keepAwakeScript(1e9)).toContain("Start-Sleep -Seconds 86400");
    const run = KA.keepAwakeSpawn();
    expect([run.file, run.args.at(-1)]).toEqual(["powershell.exe", script]);
    expect(run.options).toMatchObject({ detached: true, stdio: "ignore", windowsHide: true });
  });
});

describe.runIf(process.platform === "win32")("on a real Windows", () => {
  it("is listed by powercfg as keeping the system and the display on", async () => {
    const { file, args, options } = KA.keepAwakeSpawn(60);
    const child = spawn(file, args, { ...options, detached: false });
    try {
      /** What holds each of Windows's requests now: « DISPLAY: », « SYSTEM: »… then who, or « None. ». */
      const held = async () => {
        const { stdout } = await promisify(execFile)("powercfg", ["/requests"], {
          windowsHide: true,
        });
        const sections = new Map<string, string>();
        let current = "";
        for (const line of stdout.split(/\r?\n/)) {
          const head = /^([A-Z]+):\s*$/.exec(line);
          if (head?.[1]) current = head[1];
          else if (current) sections.set(current, `${sections.get(current) ?? ""}${line}\n`);
        }
        return (name: string) => (sections.get(name) ?? "").toLowerCase();
      };
      // PowerShell has to start and compile its call first: a few seconds on a free computer,
      // and it seems more than the eight once waited here on a runner busy with another test
      // file (CI, 2026-11-28: « None. » after 8 s). Asked again until it holds, not once.
      const poll = expect.poll(async () => (await held())("DISPLAY"), {
        timeout: 45_000,
        interval: 1_000,
      });
      await poll.toContain("powershell.exe");
      expect((await held())("SYSTEM")).toContain("powershell.exe");
    } finally {
      child.kill();
    }
  }, 60_000);
});
