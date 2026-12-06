import { createServer, type RequestListener } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DiagnosticsMonitor } from "../src/diagnostics.ts";
import { GithubAccount, githubPath } from "../src/github-account.ts";
import {
  linuxVault,
  macosVault,
  type TokenVault,
  VaultCommandError,
  windowsVault,
} from "../src/github-vault.ts";
import { type ApiCall, fakeGithubApi } from "./fake-github-api.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
const refused = { status: 401, body: { message: "Bad credentials" } };
const DEVICE_CODE = { device_code: "d", user_code: "ABCD-1234", interval: 0.01 };
const rej = (p: Promise<unknown>, e?: string | RegExp) =>
  e ? expect(p).rejects.toThrow(e) : expect(p).rejects.toThrow();

function memoryVault(
  start?: string,
): TokenVault & { value?: string; reads: number; writes: number } {
  const vault = {
    kind: "windows" as const,
    value: start,
    reads: 0,
    writes: 0,
    read: async () => (vault.reads++, vault.value),
    write: async (t: string) => void (vault.writes++, (vault.value = t)),
    clear: async () => void (vault.value = undefined),
  };
  return vault;
}

async function api(answer: (call: ApiCall) => unknown) {
  const gh = await fakeGithubApi(answer);
  cleanup.add(gh.close);
  return gh;
}

const account = (
  url: string,
  vault: TokenVault,
  lines: string[] = [],
  extra: Partial<ConstructorParameters<typeof GithubAccount>[0]> = {},
) =>
  new GithubAccount({
    vault,
    apiUrl: url,
    webUrl: url,
    confirmRefusalMs: 5,
    log: (l) => lines.push(l),
    ...extra,
  });

async function signIn(
  url: string,
  vault: TokenVault,
  lines: string[] = [],
  extra: Partial<ConstructorParameters<typeof GithubAccount>[0]> = {},
) {
  let done!: () => void;
  const ready = new Promise<void>((r) => (done = r));
  const a = account(url, vault, lines, { ...extra, onLogin: () => done() });
  await a.startLogin();
  await ready;
  return a;
}

async function rawServer(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.add(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const vaultErr = (message: string, code: number, stderr = "") =>
  new VaultCommandError(message, { code, stderr, killed: false });

describe("GitHub sign-in resilience against spurious 401s, outages, and vault errors", () => {
  it("keeps sign-in on single 401, coalesces parallel 401 checks, clears confirmed revocations, and logs logout/unreachable", async () => {
    let first = true;
    const gh1 = await api((c) =>
      c.path !== "/user" ? {} : first ? ((first = false), refused) : { login: "moon", id: 7 },
    );
    const v1 = memoryVault("gho_good");
    const l1: string[] = [];
    const a1 = account(gh1.url, v1, l1);
    await rej(a1.account(), /gardée/);
    expect([v1.value, await a1.account()]).toEqual(["gho_good", { login: "moon" }]);
    expect(l1.join("\n")).toMatch(/401 sur GET \/user mais accepte le jeton.*connexion gardée/);

    // Parallel 401s share a single /user confirmation check.
    let checks = 0;
    const gh2 = await api((c) =>
      c.path === "/graphql" ? refused : c.path === "/user" ? (++checks, { login: "moon" }) : {},
    );
    const v2 = memoryVault("gho_good");
    const a2 = account(gh2.url, v2, [], { confirmRefusalMs: 25 });
    const res = await Promise.allSettled(
      [0, 1, 2].map(() => a2.graphql("query { viewer { login } }", {})),
    );
    expect(res.every((r) => r.status === "rejected" && /401/.test(String(r.reason)))).toBe(true);
    expect([v2.value, checks]).toEqual(["gho_good", 1]);

    // Confirmed revocation wipes vault and scrubs token & repo name from log.
    const gh3 = await api(() => refused);
    const v3 = memoryVault("gho_revoked_secret");
    const l3: string[] = [];
    await rej(
      account(gh3.url, v3, l3).rest("POST", "/repos/moon/app/pulls", { title: "x" }),
      /plus valable/,
    );
    expect(v3.value).toBeUndefined();
    expect(l3.join("\n")).toMatch(
      /connexion effacée : GitHub a refusé le jeton \(401\) sur POST \/repos\/…\/pulls, puis encore sur \/user \(Bad credentials\)/,
    );
    expect(l3.join("\n")).not.toMatch(/gho_|moon\/app/);

    // Explicit logout, unreachable dedupe, and path redaction.
    const v4 = memoryVault("gho_good");
    const l4: string[] = [];
    await account("http://127.0.0.1:9", v4, l4).logout();
    expect([v4.value, l4.includes("déconnecté à la demande, depuis l'app")]).toEqual([
      undefined,
      true,
    ]);

    const v5 = memoryVault("gho_good");
    const l5: string[] = [];
    const offline = account("http://127.0.0.1:9", v5, l5);
    await rej(offline.account());
    await rej(offline.account());
    expect([l5.filter((l) => l.startsWith("GitHub injoignable")).length, v5.value]).toEqual([
      1,
      "gho_good",
    ]);
    expect(githubPath("/repos/moon/app/pulls/3/reviews?per_page=1")).toBe(
      "/repos/…/pulls/3/reviews",
    );
    expect(githubPath("/user/repos?page=2")).toBe("/user/repos");
  });

  it("ignores stale 401s or late vault-read errors after a new login, and retries unreadable vaults", async () => {
    const url = await rawServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/login/device/code") res.end(JSON.stringify(DEVICE_CODE));
      else if (req.url === "/login/oauth/access_token")
        res.end(JSON.stringify({ access_token: "gho_new" }));
      else if (req.headers.authorization === "Bearer gho_new")
        res.end(JSON.stringify({ login: "moon" }));
      else
        setTimeout(
          () => ((res.statusCode = 401), res.end(JSON.stringify({ message: "Bad credentials" }))),
          150,
        );
    });
    const v1 = memoryVault("gho_old");
    const l1: string[] = [];
    let signedIn!: () => void;
    const done = new Promise<void>((r) => (signedIn = r));
    const a1 = account(url, v1, l1, { onLogin: () => signedIn() });
    const slow = a1.rest("GET", "/repos/moon/app/pulls?state=open");
    await a1.startLogin();
    await done;
    expect(v1.value).toBe("gho_new");
    await rej(slow);
    expect([v1.value, await a1.account()]).toEqual(["gho_new", { login: "moon" }]);
    expect(l1.join("\n")).toMatch(/ancien jeton/);

    // Transient vault read failure is retried cleanly.
    const gh = await api((c) =>
      c.path === "/login/device/code"
        ? DEVICE_CODE
        : c.path === "/login/oauth/access_token"
          ? { access_token: "gho_fresh" }
          : c.path === "/user"
            ? { login: "moon" }
            : {},
    );
    let fail = true;
    const v2 = memoryVault("gho_good");
    const origRead = v2.read;
    v2.read = async () =>
      fail
        ? ((fail = false), Promise.reject(new Error("powershell.exe n'a pas répondu à temps")))
        : origRead();
    const l2: string[] = [];
    const a2 = account(gh.url, v2, l2);
    await rej(a2.account(), /n'a pas pu être relue.*powershell/);
    expect([await a2.account(), v2.value]).toEqual([{ login: "moon" }, "gho_good"]);
    expect(l2.join("\n")).toMatch(/coffre \(windows\) illisible : powershell/);
    expect(l2.join("\n")).toMatch(/connexion relue dans le coffre \(windows\) après un échec/);

    // Slow boot read failing after login does not corrupt new token.
    let failRead!: (e: Error) => void;
    const v3 = memoryVault();
    v3.read = () => new Promise<string | undefined>((_, r) => (failRead = r));
    const l3: string[] = [];
    let logged!: () => void;
    const loggedIn = new Promise<void>((r) => (logged = r));
    const a3 = account(gh.url, v3, l3, { onLogin: () => logged() });
    const bootRead = a3.currentToken();
    await a3.startLogin();
    await loggedIn;
    failRead(new Error("timeout tardif"));
    await bootRead;
    expect(await a3.account()).toEqual({ login: "moon" });
    expect(l3.join("\n")).not.toMatch(/timeout tardif/);

    const vDef = memoryVault();
    const aDef = account(gh.url, vDef);
    await aDef.startLogin();
    await expect.poll(() => vDef.value).toBe("gho_fresh");
  });
});

describe("automatic renewal of 8h expiring tokens", () => {
  const oauthApi = (h: {
    initial: Record<string, unknown>;
    refresh: (body: Record<string, unknown>) => unknown;
    user?: (call: ApiCall) => unknown;
    rest?: (call: ApiCall) => unknown;
  }) =>
    api((call) => {
      if (call.path === "/login/device/code") return DEVICE_CODE;
      if (call.path === "/login/oauth/access_token") {
        const body = (call.body ?? {}) as Record<string, unknown>;
        return body.grant_type === "urn:ietf:params:oauth:grant-type:device_code"
          ? h.initial
          : h.refresh(body);
      }
      if (call.path === "/user") return h.user ? h.user(call) : { login: "moon", id: 7 };
      return h.rest ? h.rest(call) : refused;
    });
  const tok = (
    access_token: string,
    refresh_token: string,
    extra: Record<string, unknown> = {},
  ) => ({
    access_token,
    expires_in: 28_800,
    refresh_token,
    ...extra,
  });

  it("rotates proactively without client_secret, reloads across restarts, and flushes failed vault writes", async () => {
    let clock = 1_700_000_000_000;
    const refreshes: Record<string, unknown>[] = [];
    const gh = await oauthApi({
      initial: tok("ghu_initial_secret", "ghr_initial_secret", {
        refresh_token_expires_in: 15_897_600,
      }),
      refresh: (body) => {
        refreshes.push(body);
        if (body.refresh_token === "ghr_initial_secret")
          return tok("ghu_rotated_secret", "ghr_rotated_secret", {
            refresh_token_expires_in: 15_897_600,
          });
        if (body.refresh_token === "ghr_rotated_secret")
          return tok("ghu_third_secret", "ghr_third_secret");
        return { error: "bad_refresh_token" };
      },
      user: (c) => (c.auth?.startsWith("Bearer ghu_") ? { login: "moon", id: 7 } : refused),
      rest: (c) =>
        c.auth === "Bearer ghu_rotated_secret" || c.auth === "Bearer ghu_third_secret"
          ? [{ number: 1 }]
          : refused,
    });

    const vault = memoryVault();
    const origWrite = vault.write;
    let failWrite = false;
    vault.write = async (t) =>
      failWrite ? ((failWrite = false), Promise.reject(new Error("DPAPI occupé"))) : origWrite(t);
    const lines: string[] = [];
    const a = await signIn(gh.url, vault, lines, { now: () => clock });
    expect(vault.value).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(lines.join("\n")).toMatch(/renouvellement auto \(expire dans 8 h\)/);

    clock += (8 * 60 - 4) * 60_000;
    expect(await a.rest("GET", "/repos/moon/app/pulls")).toEqual([{ number: 1 }]);
    expect(refreshes).toEqual([
      {
        client_id: "Ov23liWxSjhPeMftaNXC",
        grant_type: "refresh_token",
        refresh_token: "ghr_initial_secret",
      },
    ]);
    expect(a.cachedToken()).toBe("ghu_rotated_secret");
    expect(await account(gh.url, vault, lines, { now: () => clock }).currentToken()).toBe(
      "ghu_rotated_secret",
    );
    expect(lines.join("\n")).toMatch(/jeton renouvelé automatiquement \(expiration proche\)/);

    // Failed vault write during rotation keeps rotated token in memory and flushes on next read.
    const oldStored = vault.value;
    failWrite = true;
    clock += 8 * 3_600_000;
    expect(await a.rest("GET", "/repos/moon/app/pulls")).toEqual([{ number: 1 }]);
    expect([a.cachedToken(), vault.value]).toEqual(["ghu_third_secret", oldStored]);
    expect(lines.join("\n")).toMatch(/coffre \(windows\) n'a pas pu être écrit : DPAPI occupé/);
    expect(await a.currentToken()).toBe("ghu_third_secret");
    expect(vault.value).not.toBe(oldStored);
    expect(lines.join("\n")).toMatch(/jeton renouvelé écrit dans le coffre \(windows\)/);
    expect(lines.join("\n")).not.toMatch(/ghu_|ghr_/);
  });

  it("serializes parallel 401 refreshes, preserves session on 503 outage, and clears on bad_refresh_token", async () => {
    let activeAccess = "ghu_v1";
    let activeRefresh = "ghr_v1";
    let refreshCalls = 0;
    const url = await rawServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? (JSON.parse(raw) as Record<string, string>) : {};
      res.setHeader("content-type", "application/json");
      if (req.url === "/login/device/code") return void res.end(JSON.stringify(DEVICE_CODE));
      if (req.url === "/login/oauth/access_token") {
        if (body.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
          return void res.end(JSON.stringify(tok(activeAccess, activeRefresh)));
        }
        refreshCalls++;
        return void setTimeout(() => {
          if (body.refresh_token !== activeRefresh)
            return void res.end(JSON.stringify({ error: "bad_refresh_token" }));
          activeAccess = "ghu_v2";
          activeRefresh = "ghr_v2";
          res.end(JSON.stringify(tok(activeAccess, activeRefresh)));
        }, 40);
      }
      if (req.headers.authorization !== `Bearer ${activeAccess}`) {
        res.statusCode = 401;
        return void res.end(JSON.stringify({ message: "Bad credentials" }));
      }
      res.end(
        JSON.stringify(
          req.url === "/user"
            ? { login: "moon", id: 7 }
            : req.url === "/graphql"
              ? { data: { viewer: { login: "moon" } } }
              : { ok: true },
        ),
      );
    });
    const a1 = await signIn(url, memoryVault());
    activeAccess = "ghu_expired";
    const [r1, r2, r3] = await Promise.all([
      a1.graphql("query { viewer { login } }", {}),
      a1.rest("GET", "/repos/moon/app/pulls"),
      a1.rest("POST", "/repos/moon/app/pulls", { title: "ok" }),
    ]);
    expect([r1, r2, r3]).toEqual([{ viewer: { login: "moon" } }, { ok: true }, { ok: true }]);
    expect([refreshCalls, a1.cachedToken()]).toEqual([1, "ghu_v2"]);

    // 503 outage preserves vault; recovery rotates cleanly.
    let offline = true;
    const ghOut = await oauthApi({
      initial: tok("ghu_old", "ghr_keep"),
      refresh: () =>
        offline
          ? { status: 503, body: { message: "Service Unavailable" } }
          : tok("ghu_back", "ghr_back"),
      user: (c) =>
        c.auth === "Bearer ghu_old" || c.auth === "Bearer ghu_back" ? { login: "moon" } : refused,
      rest: (c) => (c.auth === "Bearer ghu_back" ? { ok: true } : refused),
    });
    const vOut = memoryVault();
    const lOut: string[] = [];
    const aOut = await signIn(ghOut.url, vOut, lOut, { now: () => 1_700_000_000_000 });
    const before = vOut.value;
    await rej(aOut.rest("GET", "/repos/moon/app/pulls"), /gardée/);
    expect(vOut.value).toBe(before);
    expect(lOut.join("\n")).toMatch(/renouvellement du jeton impossible.*connexion gardée/);
    offline = false;
    expect([await aOut.rest("GET", "/repos/moon/app/pulls"), aOut.cachedToken()]).toEqual([
      { ok: true },
      "ghu_back",
    ]);

    // bad_refresh_token wipes vault without leaking tokens.
    const ghBad = await oauthApi({
      initial: tok("ghu_dead", "ghr_revoked"),
      refresh: () => ({ error: "bad_refresh_token", error_description: "expired" }),
      user: (c) => (c.auth === "Bearer ghu_dead" ? { login: "moon" } : refused),
    });
    const vBad = memoryVault();
    const lBad: string[] = [];
    const aBad = await signIn(ghBad.url, vBad, lBad);
    await rej(aBad.rest("GET", "/repos/moon/app/pulls"), /plus valable/);
    expect(vBad.value).toBeUndefined();
    expect(lBad.join("\n")).toMatch(
      /connexion effacée : GitHub a refusé le renouvellement \(bad_refresh_token\)/,
    );
    expect(lBad.join("\n")).not.toMatch(/ghu_|ghr_/);
  });
});

describe("system vaults and [github] diagnostics lines", () => {
  it("distinguishes absent vs error across macOS/Linux/Windows vaults, refuses silent logout fail, and handles corrupt v1", async () => {
    const throwV =
      (msg: string, code: number, stderr = "") =>
      async () => {
        throw vaultErr(msg, code, stderr);
      };
    expect(
      await macosVault(throwV("not found", 44, "SecKeychainSearchCopyNext: not found")).read(),
    ).toBeUndefined();
    await rej(
      macosVault(
        throwV("User interaction is not allowed.", 36, "User interaction is not allowed."),
      ).read(),
      /User interaction is not allowed/,
    );
    let written = "";
    const writable = macosVault(async (_c, _a, input) => ((written = input), ""));
    await writable.write("v1.eyJhIjoiZ2h1XzEiLCJyIjoiZ2hyXzEifQ");
    expect(written).toContain("v1.eyJhIjoiZ2h1XzEiLCJyIjoiZ2hyXzEifQ");
    await rej(writable.write("gho_bad with space"), /inattendu/);

    expect(await linuxVault("secret-tool", throwV("Command failed", 1)).read()).toBeUndefined();
    await rej(
      linuxVault(
        "secret-tool",
        throwV("Cannot autolaunch D-Bus", 1, "secret-tool: Cannot autolaunch D-Bus"),
      ).read(),
      /D-Bus/,
    );
    await expect(macosVault(throwV("not found", 44)).clear()).resolves.toBeUndefined();
    await expect(linuxVault("secret-tool", throwV("failed", 1)).clear()).resolves.toBeUndefined();

    const kept = new Map<string, string>();
    const lockedVaults = [
      linuxVault("secret-tool", async (_c, args, input) => {
        if (args[0] === "store") return (kept.set("linux", input), "");
        if (args[0] === "lookup") return kept.get("linux") ?? "";
        throw vaultErr("Cannot autolaunch D-Bus", 1, "Cannot autolaunch D-Bus");
      }),
      macosVault(async (_c, args, input) => {
        if (args[0] === "-i") return (kept.set("mac", input.trim().split(" ").at(-1)!), "");
        if (args[0] === "find-generic-password") return kept.get("mac") ?? "";
        throw vaultErr("User interaction is not allowed.", 36, "User interaction is not allowed.");
      }),
    ];
    for (const v of lockedVaults) {
      await v.write("gho_16C7e42F292c6912E7710c838347Ae178B4a");
      const lines: string[] = [];
      const a = account("http://127.0.0.1:9", v, lines);
      expect(await a.currentToken()).toBe("gho_16C7e42F292c6912E7710c838347Ae178B4a");
      await expect(a.logout(), v.kind).rejects.toThrow(/n'a pas effacé le jeton GitHub/);
      expect(lines.join("\n")).toMatch(/coffre non vidé/);
    }

    const dpapi = path.join(cleanup.dir("moonagentic-winvault-"), "github-token.dpapi");
    writeFileSync(dpapi, "");
    await rej(windowsVault(dpapi).read(), /vide/);

    const corrupt = memoryVault("v1.not-valid-json!!!");
    const cLines: string[] = [];
    const cAcc = account("http://127.0.0.1:9", corrupt, cLines);
    expect(await cAcc.currentToken()).toBeUndefined();
    await rej(cAcc.account(), /n'a pas pu être relue.*illisible/);
    expect(corrupt.value).toBe("v1.not-valid-json!!!");
    expect(cLines.join("\n")).toMatch(/coffre \(windows\) illisible/);
  });

  it("collects yesterday/today [github] lines while locked without leaking non-github lines", async () => {
    const root = cleanup.dir("moonagentic-ghlog-");
    const logDir = path.join(root, "logs");
    mkdirSync(logDir, { recursive: true });
    writeFileSync(
      path.join(logDir, "moonagentic-2026-11-27.log"),
      "21:00:00 [github] connecté en tant que @moon, jeton gardé dans le coffre (windows)\n21:00:01 autre chose\n",
    );
    writeFileSync(
      path.join(logDir, "moonagentic-2026-11-28.log"),
      "12:14:55 —— MoonAgentic démarre ——\n12:14:56 [github] connexion relue dans le coffre (windows)\n" +
        "13:00:00 [agent] projet-secret mentionne [github] au milieu d'une ligne\n" +
        "18:00:00 [github] connexion effacée : GitHub a refusé le jeton (401) sur GET /user, puis encore sur /user\n",
    );
    const monitor = new DiagnosticsMonitor({
      dataDir: root,
      logDir,
      worktreesDir: path.join(root, "worktrees"),
      getAgents: () => [],
      getRunningTurns: () => 0,
      getStartingAgents: () => 0,
      hasLockedProjects: () => true,
      sampleProcesses: async () => [],
      now: () => new Date(2026, 10, 28, 23, 0).getTime(),
      memInfo: () => ({ total: 8, free: 4 }),
      serverMem: () => ({ rss: 1, heapUsed: 1 }),
      log: () => {},
      error: () => {},
      sampleIntervalMs: 0,
      lagCheckMs: 0,
    });
    cleanup.add(() => monitor.stop());
    const expected = [
      "27/11 21:00:00 [github] connecté en tant que @moon, jeton gardé dans le coffre (windows)",
      "12:14:56 [github] connexion relue dans le coffre (windows)",
      "18:00:00 [github] connexion effacée : GitHub a refusé le jeton (401) sur GET /user, puis encore sur /user",
    ];
    expect(monitor.journal([], true).github).toEqual(expected);
    const report = (await monitor.buildReport()).text;
    expect(report).toContain("--- Connexion GitHub (aujourd'hui et hier) ---");
    expect(report).toContain(expected[2]);
    expect(report).not.toContain("projet-secret");
  });
});
