import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as U from "../src/updater.ts";
import { Updater, type ShellUpdate } from "../src/updater.ts";

const dirs: string[] = [];
const updaters: Updater[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const u of updaters.splice(0)) u.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

const DL = `https://github.com/${U.REPO}/releases/download/v0.1.5`;
const EXE = "MoonAgentic-0.1.5-windows-x64.exe";
const NOTES =
  `## What's Changed\n* Disque et gels by @Moon-ItachiDEV in https://github.com/${U.REPO}/pull/130\n` +
  `* Notifications natives sur Windows by @someone in https://github.com/${U.REPO}/pull/131\n\n` +
  `**Full Changelog**: https://github.com/${U.REPO}/compare/v0.1.4...v0.1.5`;
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
type FetchFn = (url: string | URL, init?: RequestInit) => Promise<Response>;
const asFetch = (fn: FetchFn) => fn as typeof globalThis.fetch;

interface RelOpts {
  sums?: string | null;
  sig?: string | null;
  signWith?: ReturnType<typeof generateKeyPairSync>["privateKey"];
  tag?: string;
  withExe?: boolean;
  exeName?: string;
  exeStatus?: number;
}
function release(installer: Buffer, opts: RelOpts = {}) {
  const tag = opts.tag ?? "v0.1.5";
  const ver = tag.replace(/^v/, "");
  const dl = `https://github.com/${U.REPO}/releases/download/${tag}`;
  const exe = opts.exeName ?? `MoonAgentic-${ver}-windows-x64.exe`;
  const sums =
    opts.sums === undefined
      ? `${sha256(installer)}  ${exe}\n${"a".repeat(64)}  x.dmg\n`
      : opts.sums;
  const sig =
    opts.sig !== undefined
      ? opts.sig
      : opts.signWith && sums !== null
        ? `${sign(null, Buffer.from(sums, "utf8"), opts.signWith).toString("base64")}\n`
        : undefined;
  const asset = (name: string, size = 10) => ({
    name,
    browser_download_url: `${dl}/${name}`,
    size,
  });
  const json = {
    tag_name: tag,
    html_url: `https://github.com/${U.REPO}/releases/tag/${tag}`,
    body: NOTES,
    assets: [
      ...(opts.withExe === false ? [] : [asset(exe, installer.length)]),
      asset(`MoonAgentic-${ver}-mac-arm64.dmg`),
      ...(sums === null ? [] : [asset("SHA256SUMS.txt")]),
      ...(sig === undefined || sig === null ? [] : [asset(U.SUMS_SIGNATURE)]),
    ],
  };
  const asked: string[] = [];
  const fetch = asFetch(async (url) => {
    const u = String(url);
    asked.push(u);
    if (u.startsWith("https://api.github.com/")) return Response.json(json);
    if (u.endsWith("/SHA256SUMS.txt"))
      return new Response(sums ?? "", { status: sums ? 200 : 404 });
    if (u.endsWith(`/${U.SUMS_SIGNATURE}`))
      return new Response(sig ?? "", { status: sig ? 200 : 404 });
    if (u.endsWith(`/${exe}`))
      return opts.exeStatus
        ? new Response("", { status: opts.exeStatus })
        : new Response(new Uint8Array(installer));
    return new Response("", { status: 404 });
  });
  return { fetch, asked };
}

function updater(
  fetch: typeof globalThis.fetch,
  platform: NodeJS.Platform = "win32",
  retryMs = 0,
  publicKey?: string | null,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moonagentic-updates-"));
  dirs.push(dir);
  const states: ShellUpdate[] = [];
  const u = new Updater({
    current: "0.1.4",
    platform,
    dir,
    fetch,
    now: () => 1_000,
    incompleteRetryMs: retryMs,
    ...(publicKey !== undefined ? { publicKey } : {}),
    onState: (s) => states.push(s),
  });
  updaters.push(u);
  return { u, dir, states };
}
const retryUpdater = (fn: FetchFn, ms = U.INCOMPLETE_RETRY_MS) =>
  updater(asFetch(fn), "win32", ms).u;
const useFakeClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
async function advanceRetry(u: Updater, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await (u as unknown as { running?: Promise<void> }).running;
  await new Promise((r) => setImmediate(r));
}

describe("versions, notes, and installer launch", () => {
  it("compares versions, parses notes, checks sums/releases, and builds Windows spawn options", () => {
    const cmp: [string, string, boolean][] = [
      ["v0.1.5", "0.1.4", true],
      ["0.1.10", "0.1.9", true],
      ["0.1.4", "0.1.4", false],
      ["0.1.3", "0.1.4", false],
      ["nightly", "0.1.4", false],
    ];
    for (const [a, b, exp] of cmp) expect(U.isNewer(a, b)).toBe(exp);
    expect(U.parseNotes(NOTES)).toEqual([
      { title: "Disque et gels", number: 130 },
      { title: "Notifications natives sur Windows", number: 131 },
    ]);
    const sha = "AB".repeat(32);
    expect(U.sumFor(`${sha}  ${EXE}\n`, EXE)).toBe(sha.toLowerCase());
    expect(U.sumFor(`${sha} *${EXE}\n`, EXE)).toBe(sha.toLowerCase());
    expect(U.sumFor(`${sha}  other.exe\n`, EXE)).toBeUndefined();
    const instDir = "C:\\Users\\moi\\AppData\\Local\\Programs\\MoonAgentic";
    expect(U.installerArgs(instDir)).toEqual(["--updated", "/S", "--force-run", `/D=${instDir}`]);
    const run = U.installerSpawn("C:\\Users\\Prénom Nom\\setup.exe", "C:\\Programs\\MoonAgentic");
    expect(run.options).toMatchObject({
      argv0: '"C:\\Users\\Prénom Nom\\setup.exe"',
      windowsVerbatimArguments: true,
      detached: true,
    });
    expect(run.args.at(-1)).toBe("/D=C:\\Programs\\MoonAgentic");
    const r = U.readRelease({
      tag_name: "v0.1.5",
      html_url: "https://evil.example/",
      assets: [
        { name: EXE, browser_download_url: "https://evil.example/x.exe", size: 1 },
        { name: "../x.exe", browser_download_url: `${DL}/x.exe`, size: 1 },
        { name: EXE, browser_download_url: `${DL}/${EXE}`, size: 5 },
      ],
    });
    expect(r?.assets).toEqual([{ name: EXE, url: `${DL}/${EXE}`, size: 5 }]);
    expect(r?.page).toBe(`https://github.com/${U.REPO}/releases`);
    const dl = `https://github.com/${U.REPO}/releases/download/`;
    const badUrls = [
      `${dl}../../../../autre/depot/releases/download/v9/${EXE}`,
      `${dl}%2e%2e/%2e%2e/%2e%2e/%2e%2e/autre/depot/${EXE}`,
      `${dl}..\\..\\..\\..\\autre\\depot\\${EXE}`,
      `${dl}v0.1.5/%2E%2E/%2e%2E/../../../autre/depot/${EXE}`,
    ];
    for (const url of badUrls) {
      const rel = U.readRelease({
        tag_name: "v0.1.5",
        assets: [{ name: EXE, browser_download_url: url, size: 1 }],
      });
      expect(rel?.assets, url).toEqual([]);
    }
    expect(U.readRelease({ tag_name: "v0.1.5", prerelease: true })).toBeUndefined();
    expect(U.installerOf(r!, "darwin")).toBeUndefined();
  });

  it.runIf(process.platform === "win32")("leaves /D= unquoted with space or accent", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moonagentic-args-"));
    dirs.push(dir);
    const script = path.join(dir, "args.js");
    fs.writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
    const argsOf = (installDir: string) => {
      const { argv0, windowsVerbatimArguments } = U.installerSpawn(
        process.execPath,
        installDir,
      ).options;
      const args = [script, ...U.installerArgs(installDir)];
      const out = spawnSync(process.execPath, args, {
        argv0,
        windowsVerbatimArguments,
        encoding: "utf8",
      });
      return JSON.parse(out.stdout) as string[];
    };
    const accent = "C:\\Users\\BreezyHomeCinéma\\AppData\\Local\\Programs\\MoonAgentic";
    expect(argsOf(accent)).toEqual(["--updated", "/S", "--force-run", `/D=${accent}`]);
    expect(argsOf("C:\\Users\\Prénom Nom\\MoonAgentic").slice(3)).toEqual([
      "/D=C:\\Users\\Prénom",
      "Nom\\MoonAgentic",
    ]);
  });
});

describe("Updater", () => {
  it("downloads and verifies installer, rejects bad SHA-256, reuses kept file, and survives offline", async () => {
    const installer = Buffer.from("installeur ".repeat(5000));
    const { u, dir, states } = updater(release(installer).fetch);
    await u.check();
    expect(u.state).toMatchObject({
      state: "ready",
      version: "0.1.5",
      size: installer.length,
      notes: [{ title: "Disque et gels", number: 130 }, expect.anything()],
    });
    expect(states.map((s) => s.state)).toContain("downloading");
    expect([u.installer, fs.readdirSync(dir)]).toEqual([path.join(dir, EXE), [EXE]]);

    const badRel = release(Buffer.from("vrai"), { sums: `${"0".repeat(64)}  ${EXE}\n` });
    const bad = updater(badRel.fetch);
    await bad.u.check();
    expect(bad.u.state).toMatchObject({
      state: "failed",
      error: expect.stringMatching(/empreinte/),
    });
    expect([bad.u.installer, fs.readdirSync(bad.dir)]).toEqual([undefined, []]);

    const keptBuf = Buffer.from("déjà là");
    const { fetch, asked } = release(keptBuf);
    let offline = false;
    const reuseFetch = asFetch((url) =>
      offline ? Promise.reject(new Error("hors ligne")) : fetch(url),
    );
    const reuse = updater(reuseFetch);
    fs.writeFileSync(path.join(reuse.dir, EXE), keptBuf);
    fs.writeFileSync(path.join(reuse.dir, "MoonAgentic-0.1.3-windows-x64.exe"), "vieux");
    await reuse.u.check();
    expect([reuse.u.state.state, asked.some((a) => a.endsWith(".exe"))]).toEqual(["ready", false]);
    expect(fs.readdirSync(reuse.dir)).toEqual([EXE]);
    offline = true;
    await reuse.u.check();
    expect([reuse.u.state.state, fs.existsSync(reuse.u.installer!)]).toEqual(["ready", true]);
  });

  it.runIf(process.platform !== "win32")(
    "fails cleanly when installer cannot be written (N36)",
    async () => {
      const { u, dir } = updater(release(Buffer.alloc(200_000, 7)).fetch);
      fs.mkdirSync(path.join(dir, `${EXE}.part`));
      const heard: unknown[] = [];
      const hear = (e: unknown) => heard.push(e);
      process.on("uncaughtException", hear);
      try {
        const race = [
          u.check().then(() => "ended"),
          new Promise((r) => setTimeout(() => r("still running"), 5_000)),
        ];
        expect(await Promise.race(race)).toBe("ended");
      } finally {
        process.off("uncaughtException", hear);
      }
      expect([heard, u.installer]).toEqual([[], undefined]);
      expect(u.state).toMatchObject({
        state: "failed",
        error: expect.stringMatching(/Écriture de l'installeur impossible/),
      });
    },
  );

  it.runIf(process.platform === "linux" && fs.existsSync("/dev/full")).each([
    ["mid-download (N36)", 2_000_000, /ENOSPC/, false],
    ["at the last write (N36)", 2_000, /Écriture de l'installeur impossible : ENOSPC/, true],
  ])("fails when disk is full %s", async (_label, bytes, errRe, emptyDir) => {
    const { fetch } = release(Buffer.alloc(bytes, 7));
    let dir = "";
    const made = updater(
      asFetch(async (url, init) => {
        if (String(url).endsWith(`/${EXE}`))
          fs.symlinkSync("/dev/full", path.join(dir, `${EXE}.part`));
        return fetch(url, init);
      }),
    );
    dir = made.dir;
    await made.u.check();
    expect(made.u.state).toMatchObject({ state: "failed", error: expect.stringMatching(errRe) });
    if (emptyDir) expect(fs.readdirSync(dir)).toEqual([]);
    else expect(fs.existsSync(path.join(dir, EXE))).toBe(false);
  });

  const tagUrl = `https://github.com/${U.REPO}/releases/tag/v0.1.5`;
  it.each<[string, RelOpts, NodeJS.Platform, Record<string, unknown>, boolean]>([
    ["no sums", { sums: null }, "win32", { state: "failed", version: "0.1.5" }, false],
    ["macOS", {}, "darwin", { state: "available", version: "0.1.5", url: tagUrl }, true],
    ["not newer", { tag: "v0.1.4" }, "win32", { state: "none", checkedAt: 1_000 }, false],
    [
      "missing .exe",
      { withExe: false, sums: null },
      "win32",
      { state: "none", checkedAt: 1_000 },
      true,
    ],
  ])("handles %s", async (_label, opts, platform, expectedState, singleFetch) => {
    const { fetch, asked } = release(Buffer.from("x"), opts);
    const { u } = updater(fetch, platform);
    await u.check();
    expect(u.state).toMatchObject(expectedState);
    expect(asked.some((a) => a.endsWith(".exe"))).toBe(false);
    if (singleFetch) expect(asked).toHaveLength(1);
    if (opts.withExe === false) expect(u.installer).toBeUndefined();
  });

  // Review of PR #283: replaced build (same name, case variant, or changed sums for ready name).
  it.each([
    ["same name", EXE, false],
    ["case-only variant", EXE.toLowerCase(), true],
  ])("runs no build replaced under %s", async (_label, nextName, aliasCase) => {
    const [first, second] = [Buffer.from("build A, retiré"), Buffer.from("build B, refait")];
    let pub = release(first).fetch;
    const { u, dir } = updater(asFetch((url) => pub(url)));
    await u.check();
    expect(u.state.state).toBe("ready");
    if (aliasCase && !fs.existsSync(path.join(dir, nextName)))
      fs.linkSync(path.join(dir, EXE), path.join(dir, nextName));
    pub = release(second, { exeName: nextName, exeStatus: 503 }).fetch;
    await u.check();
    expect([u.hold(), u.state.state]).toEqual([undefined, "failed"]);
    pub = release(second, { exeName: nextName }).fetch;
    await u.check();
    expect([u.state.state, fs.readFileSync(u.hold()!, "utf8")]).toEqual([
      "ready",
      "build B, refait",
    ]);
  });

  it("drops a ready build on changed sums, and keeps an older ready build across incomplete/held upgrades", async () => {
    const first = Buffer.from("build A, retiré");
    let pub = release(first).fetch;
    const dropped = updater(asFetch((url) => pub(url))).u;
    await dropped.check();
    expect(dropped.state.state).toBe("ready");
    const other = "MoonAgentic-0.1.5-bis-windows-x64.exe";
    const sums = `${"b".repeat(64)}  ${EXE.toUpperCase()}\n${"c".repeat(64)}  ${other}\n`;
    pub = release(first, { exeName: other, exeStatus: 503, sums }).fetch;
    await dropped.check();
    expect([dropped.hold(), dropped.state.state]).toEqual([undefined, "failed"]);

    const v6Buf = Buffer.from("installeur-0.1.6");
    const badSums = `${"0".repeat(64)}  MoonAgentic-0.1.6-windows-x64.exe\n`;
    const stages = {
      v5: release(Buffer.from("installeur-0.1.5"), { tag: "v0.1.5" }),
      noExe: release(v6Buf, { tag: "v0.1.6", withExe: false, sums: null }),
      noSums: release(v6Buf, { tag: "v0.1.6", sums: null }),
      badHash: release(v6Buf, { tag: "v0.1.6", sums: badSums }),
      v6: release(v6Buf, { tag: "v0.1.6" }),
    };
    let stage: keyof typeof stages = "v5";
    const { u, dir } = updater(asFetch((url) => stages[stage].fetch(url)));
    expect(u.hold()).toBeUndefined();
    await u.check();
    expect(u.state).toMatchObject({ state: "ready", version: "0.1.5" });
    const v5File = u.installer!;
    for (const next of ["noExe", "noSums", "badHash"] as const) {
      stage = next;
      await u.check();
      expect(u.state).toMatchObject({ state: "ready", version: "0.1.5" });
      expect([u.installer, fs.existsSync(v5File)]).toEqual([v5File, true]);
    }
    expect(u.hold()).toBe(path.join(dir, EXE));
    stage = "v6";
    await u.check();
    expect(u.state).toMatchObject({ state: "ready", version: "0.1.6" });
    expect(fs.existsSync(v5File)).toBe(true);
    u.fail("L'installeur n'a pas pu démarrer.");
    await u.check();
    expect(u.state).toMatchObject({ state: "ready", version: "0.1.6" });
    expect(fs.readdirSync(dir)).toEqual(["MoonAgentic-0.1.6-windows-x64.exe"]);
  });

  it("retries incomplete Windows releases with backoff, surviving offline and missing-sums races", async () => {
    const v6 = Buffer.from("installeur-0.1.6");
    const incomplete = release(v6, { tag: "v0.1.6", withExe: false, sums: null });
    const complete = release(v6, { tag: "v0.1.6" });
    let calls = 0;
    const fast = retryUpdater((url) => {
      if (String(url).startsWith("https://api.github.com/")) calls += 1;
      return (calls >= 2 ? complete : incomplete).fetch(url);
    }, 25);
    await fast.check();
    expect(fast.state).toEqual({ state: "none", checkedAt: 1_000 });
    await expect.poll(() => fast.state.state, { timeout: 1_000 }).toBe("ready");
    expect([fast.state.version, calls]).toEqual(["0.1.6", 2]);

    useFakeClock();
    const start = Date.now();
    const looks: number[] = [];
    const look = (u: string | URL) => (
      looks.push((Date.now() - start) / 60_000),
      incomplete.fetch(u)
    );
    const schedule = retryUpdater(look);
    await schedule.check();
    for (let m = 0; m < 180; m++) await advanceRetry(schedule, 60_000);
    expect(looks).toEqual([0, 3, 6, 9, 12, 15, 18, 24, 30, 39, 48, 63]);
    expect(looks).toHaveLength(U.INCOMPLETE_RETRY_STEPS.length + 1);

    let stage: "incomplete" | "offline" | "complete" = "incomplete";
    const netFn: FetchFn = (u) =>
      stage === "offline"
        ? Promise.reject(new Error("hors ligne"))
        : (stage === "complete" ? complete : incomplete).fetch(u);
    const net = retryUpdater(netFn);
    await net.check();
    expect(net.state.state).toBe("none");
    stage = "offline";
    await advanceRetry(net, U.INCOMPLETE_RETRY_MS);
    expect(net.state).toMatchObject({ state: "failed", error: "hors ligne" });
    stage = "complete";
    await advanceRetry(net, U.INCOMPLETE_RETRY_MS);
    expect(net.state).toMatchObject({ state: "ready", version: "0.1.6" });

    const noSums = release(v6, { tag: "v0.1.6", sums: null });
    let uploaded = false;
    const sumsRace = retryUpdater((u) => (uploaded ? complete : noSums).fetch(u));
    await sumsRace.check();
    expect(sumsRace.state).toMatchObject({ state: "failed", version: "0.1.6" });
    expect(noSums.asked.some((x) => x.endsWith(".exe"))).toBe(false);
    uploaded = true;
    await advanceRetry(sumsRace, U.INCOMPLETE_RETRY_MS);
    expect(sumsRace.state).toMatchObject({ state: "ready", version: "0.1.6" });
  });

  it("verifies Ed25519 signatures over SHA256SUMS.txt and refuses tampered, wrong-key, or unsigned manifests when a key is pinned", async () => {
    const goodKeys = generateKeyPairSync("ed25519");
    const otherKeys = generateKeyPairSync("ed25519");
    const rsaKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const goodPubPem = goodKeys.publicKey.export({ type: "spki", format: "pem" }).toString();
    const rsaPubPem = rsaKeys.publicKey.export({ type: "spki", format: "pem" }).toString();

    const payload = Buffer.from(`${"a".repeat(64)}  ${EXE}\n`, "utf8");
    const goodSig = sign(null, payload, goodKeys.privateKey).toString("base64");
    expect(U.verifySumsSignature(payload, `${goodSig}\n`, goodPubPem)).toBe(true);
    expect(
      U.verifySumsSignature(Buffer.from(`${"b".repeat(64)}  ${EXE}\n`), goodSig, goodPubPem),
    ).toBe(false);
    expect(
      U.verifySumsSignature(
        payload,
        sign(null, payload, otherKeys.privateKey).toString("base64"),
        goodPubPem,
      ),
    ).toBe(false);
    expect(U.verifySumsSignature(payload, goodSig, rsaPubPem)).toBe(false);
    expect(U.verifySumsSignature(payload, "not-valid-base64!!!", goodPubPem)).toBe(false);
    expect(U.verifySumsSignature(payload, "AAAA", goodPubPem)).toBe(false);
    expect(U.verifySumsSignature(payload, goodSig, "not-a-pem")).toBe(false);

    const installer = Buffer.from("signed-installer-payload");

    // 1. Valid Ed25519 signature -> downloads and marks ready.
    const validRel = release(installer, { signWith: goodKeys.privateKey });
    const ok = updater(validRel.fetch, "win32", 0, goodPubPem);
    await ok.u.check();
    expect(ok.u.state).toMatchObject({ state: "ready", version: "0.1.5" });

    // 2. Tampered SHA256SUMS.txt with signature from different content -> refused before downloading .exe.
    const origSums = `${sha256(Buffer.from("legit"))}  ${EXE}\n`;
    const tamperedSums = `${sha256(installer)}  ${EXE}\n`;
    const tamperedRel = release(installer, {
      sums: tamperedSums,
      sig: `${sign(null, Buffer.from(origSums, "utf8"), goodKeys.privateKey).toString("base64")}\n`,
    });
    const badTamper = updater(tamperedRel.fetch, "win32", 0, goodPubPem);
    await badTamper.u.check();
    expect(badTamper.u.state).toMatchObject({
      state: "failed",
      error: expect.stringMatching(/signature.*invalide/i),
    });
    expect(tamperedRel.asked.some((u) => u.endsWith(".exe"))).toBe(false);

    // 3. Wrong Ed25519 signing key -> refused before downloading .exe.
    const wrongKeyRel = release(installer, { signWith: otherKeys.privateKey });
    const badKey = updater(wrongKeyRel.fetch, "win32", 0, goodPubPem);
    await badKey.u.check();
    expect(badKey.u.state).toMatchObject({
      state: "failed",
      error: expect.stringMatching(/signature.*invalide/i),
    });
    expect(wrongKeyRel.asked.some((u) => u.endsWith(".exe"))).toBe(false);

    // 4. Missing SHA256SUMS.txt.sig -> fails without downloading .exe, and retries with backoff once uploaded.
    useFakeClock();
    const unsignedRel = release(installer, { sig: null });
    let sigReady = false;
    const sigRace = updater(
      asFetch((url) => (sigReady ? validRel : unsignedRel).fetch(url)),
      "win32",
      U.INCOMPLETE_RETRY_MS,
      goodPubPem,
    ).u;
    await sigRace.check();
    expect(sigRace.state).toMatchObject({
      state: "failed",
      error: expect.stringMatching(/signature publiée/i),
    });
    expect(unsignedRel.asked.some((u) => u.endsWith(".exe"))).toBe(false);
    sigReady = true;
    await advanceRetry(sigRace, U.INCOMPLETE_RETRY_MS);
    expect(sigRace.state).toMatchObject({ state: "ready", version: "0.1.5" });
  });

  it("re-verifies the held installer SHA-256 on disk before spawn() and refuses tampered or missing files", async () => {
    const v5Buf = Buffer.from("installeur-v0.1.5-sain");
    const v6Buf = Buffer.from("installeur-v0.1.6-sain");
    const v5 = release(v5Buf, { tag: "v0.1.5" });
    const v6 = release(v6Buf, { tag: "v0.1.6" });
    let active = v5;
    const { u } = updater(asFetch((url) => active.fetch(url)));

    // Before hold(), verifyHeld() fails safely.
    expect(await u.verifyHeld()).toMatchObject({ ok: false });

    await u.check();
    const heldFile = u.hold();
    expect(heldFile).toBeDefined();
    expect(await u.verifyHeld()).toEqual({ ok: true, file: heldFile, sha256: sha256(v5Buf) });

    // Even if v0.1.6 downloads in the background while v0.1.5 is held, verifyHeld() still validates v0.1.5 against v0.1.5's hash.
    active = v6;
    await u.check();
    expect(u.state).toMatchObject({ state: "ready", version: "0.1.6" });
    expect(await u.verifyHeld()).toEqual({ ok: true, file: heldFile, sha256: sha256(v5Buf) });

    // Tampering with the held installer on disk is caught, refused, and the tampered file is removed.
    fs.writeFileSync(heldFile!, Buffer.from("installeur-altéré"));
    const tampered = await u.verifyHeld();
    expect(tampered).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/empreinte.*changé/i),
    });
    expect(fs.existsSync(heldFile!)).toBe(false);

    // Missing file on disk after hold() is also rejected cleanly.
    const heldV6 = u.hold();
    expect(heldV6).toBeDefined();
    fs.rmSync(heldV6!, { force: true });
    expect(await u.verifyHeld()).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/introuvable ou illisible/i),
    });
  });
});
