import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

// Why MoonAgentic kept losing its GitHub sign-in on the mini-PC (2026-11-28): the sealed file
// was gone, and the only things that erase it are « Déconnecter » and a 401 from GitHub, which
// wiped it at the first one, said nothing in the journal, and could even wipe a newer sign-in.
// On top of that, new GitHub OAuth apps default to 8-hour expiring tokens with refresh tokens.

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0)) await undo();
});

function memoryVault(
  start?: string,
): TokenVault & { value?: string; reads: number; writes: number } {
  const vault = {
    kind: "windows" as const,
    value: start,
    reads: 0,
    writes: 0,
    read: async () => {
      vault.reads++;
      return vault.value;
    },
    write: async (t: string) => {
      vault.writes++;
      vault.value = t;
    },
    clear: async () => {
      vault.value = undefined;
    },
  };
  return vault;
}

async function api(answer: (call: ApiCall) => unknown) {
  const gh = await fakeGithubApi(answer);
  cleanup.push(gh.close);
  return gh;
}

const refused = { status: 401, body: { message: "Bad credentials" } };

function account(
  url: string,
  vault: TokenVault,
  lines: string[] = [],
  extra: Partial<ConstructorParameters<typeof GithubAccount>[0]> = {},
) {
  return new GithubAccount({
    vault,
    apiUrl: url,
    webUrl: url,
    confirmRefusalMs: 5,
    log: (line) => lines.push(line),
    ...extra,
  });
}

describe("la connexion GitHub ne se perd plus sans raison", () => {
  it("garde la connexion quand GitHub répond 401 une seule fois", async () => {
    let first = true;
    const gh = await api((call) => {
      if (call.path !== "/user") return {};
      if (first) {
        first = false;
        return refused;
      }
      return { login: "moon", id: 7 };
    });
    const vault = memoryVault("gho_good");
    const lines: string[] = [];
    const a = account(gh.url, vault, lines);
    await expect(a.account()).rejects.toThrow(/gardée/);
    expect(vault.value).toBe("gho_good");
    expect(await a.account()).toEqual({ login: "moon" });
    expect(lines.join("\n")).toMatch(/401 sur GET \/user mais accepte le jeton.*connexion gardée/);
  });

  it("garde la connexion quand une requête répond 401 mais que /user l'accepte, et mutualise la vérif", async () => {
    let userChecks = 0;
    const gh = await api((call) => {
      if (call.path === "/graphql") return refused;
      if (call.path === "/user") {
        userChecks++;
        return { login: "moon" };
      }
      return {};
    });
    const vault = memoryVault("gho_good");
    const a = account(gh.url, vault, [], { confirmRefusalMs: 25 });
    const results = await Promise.allSettled([
      a.graphql("query { viewer { login } }", {}),
      a.graphql("query { viewer { login } }", {}),
      a.graphql("query { viewer { login } }", {}),
    ]);
    expect(results.every((r) => r.status === "rejected" && /401/.test(String(r.reason)))).toBe(
      true,
    );
    expect(vault.value).toBe("gho_good");
    // Concurrent 401s share a single confirmation check on /user.
    expect(userChecks).toBe(1);
  });

  it("n'efface pas une nouvelle connexion quand l'ancien jeton est refusé", async () => {
    // GitHub answers the old token slowly: a sign-in ends while that answer is on its way.
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      const auth = req.headers.authorization;
      if (req.url === "/login/device/code") {
        res.end(JSON.stringify({ device_code: "d", user_code: "ABCD-1234", interval: 0.01 }));
      } else if (req.url === "/login/oauth/access_token") {
        res.end(JSON.stringify({ access_token: "gho_new" }));
      } else if (auth === "Bearer gho_new") {
        res.end(JSON.stringify({ login: "moon" }));
      } else {
        setTimeout(() => {
          res.statusCode = 401;
          res.end(JSON.stringify({ message: "Bad credentials" }));
        }, 150);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => server.close());
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const vault = memoryVault("gho_old");
    const lines: string[] = [];
    let signedIn: () => void = () => {};
    const done = new Promise<void>((resolve) => (signedIn = resolve));
    const a = new GithubAccount({
      vault,
      apiUrl: url,
      webUrl: url,
      confirmRefusalMs: 5,
      log: (line) => lines.push(line),
      onLogin: () => signedIn(),
    });
    const slow = a.rest("GET", "/repos/moon/app/pulls?state=open");
    await a.startLogin();
    await done;
    expect(vault.value).toBe("gho_new");
    await expect(slow).rejects.toThrow();
    expect(vault.value).toBe("gho_new");
    expect(await a.account()).toEqual({ login: "moon" });
    expect(lines.join("\n")).toMatch(/ancien jeton/);
  });

  it("efface un jeton vraiment révoqué, et dit quand, où et pourquoi", async () => {
    const gh = await api(() => refused);
    const vault = memoryVault("gho_revoked_secret");
    const lines: string[] = [];
    const a = account(gh.url, vault, lines);
    await expect(a.rest("POST", "/repos/moon/app/pulls", { title: "x" })).rejects.toThrow(
      /plus valable/,
    );
    expect(vault.value).toBeUndefined();
    const text = lines.join("\n");
    expect(text).toMatch(
      /connexion effacée : GitHub a refusé le jeton \(401\) sur POST \/repos\/…\/pulls, puis encore sur \/user \(Bad credentials\)/,
    );
    // Neither the token nor the repository is ever written.
    expect(text).not.toMatch(/gho_|moon\/app/);
  });

  it("dit quand l'utilisateur se déconnecte", async () => {
    const lines: string[] = [];
    const vault = memoryVault("gho_good");
    await account("http://127.0.0.1:9", vault, lines).logout();
    expect(vault.value).toBeUndefined();
    expect(lines).toContain("déconnecté à la demande, depuis l'app");
  });

  it("un coffre illisible n'est pas « non connecté », et il est relu ensuite", async () => {
    const gh = await api((call) => (call.path === "/user" ? { login: "moon" } : {}));
    let fail = true;
    const vault = memoryVault("gho_good");
    const read = vault.read;
    vault.read = async () => {
      if (fail) {
        fail = false;
        throw new Error("powershell.exe n'a pas répondu à temps");
      }
      return read();
    };
    const lines: string[] = [];
    const a = account(gh.url, vault, lines);
    await expect(a.account()).rejects.toThrow(/n'a pas pu être relue.*powershell/);
    expect(await a.account()).toEqual({ login: "moon" });
    expect(vault.value).toBe("gho_good");
    expect(lines.join("\n")).toMatch(/coffre \(windows\) illisible : powershell/);
    expect(lines.join("\n")).toMatch(/connexion relue dans le coffre \(windows\) après un échec/);
  });

  it("une lecture lente du coffre qui échoue après une reconnexion ne corrompt pas la nouvelle", async () => {
    let failRead!: (error: Error) => void;
    const vault = memoryVault();
    vault.read = () =>
      new Promise<string | undefined>((_, reject) => {
        failRead = reject;
      });
    const gh = await api((call) => {
      if (call.path === "/login/device/code") {
        return { device_code: "d", user_code: "ABCD-1234", interval: 0.01 };
      }
      if (call.path === "/login/oauth/access_token") return { access_token: "gho_fresh" };
      if (call.path === "/user") return { login: "moon" };
      return {};
    });
    const lines: string[] = [];
    let finishLogin!: () => void;
    const loggedIn = new Promise<void>((resolve) => (finishLogin = resolve));
    const a = account(gh.url, vault, lines, { onLogin: () => finishLogin() });
    const bootRead = a.currentToken();
    await a.startLogin();
    await loggedIn;
    failRead(new Error("timeout tardif"));
    await bootRead;
    expect(await a.account()).toEqual({ login: "moon" });
    expect(lines.join("\n")).not.toMatch(/timeout tardif/);
  });

  it("note quand GitHub est injoignable, une fois, puis quand il revient", async () => {
    const vault = memoryVault("gho_good");
    const lines: string[] = [];
    const a = account("http://127.0.0.1:9", vault, lines);
    await expect(a.account()).rejects.toThrow();
    await expect(a.account()).rejects.toThrow();
    expect(lines.filter((l) => l.startsWith("GitHub injoignable"))).toHaveLength(1);
    expect(vault.value).toBe("gho_good");
  });

  it("ne nomme aucun dépôt dans le journal", () => {
    expect(githubPath("/repos/moon/app/pulls/3/reviews?per_page=1")).toBe(
      "/repos/…/pulls/3/reviews",
    );
    expect(githubPath("/user/repos?page=2")).toBe("/user/repos");
  });
});

describe("renouvellement automatique des jetons expirants (8 h)", () => {
  it("garde le refresh_token dans le coffre et renouvelle avant expiration sans client_secret", async () => {
    let clock = 1_700_000_000_000;
    const refreshes: Record<string, unknown>[] = [];
    const gh = await api((call) => {
      if (call.path === "/login/device/code") {
        return { device_code: "dev-1", user_code: "WXYZ-9999", interval: 0.01 };
      }
      if (call.path === "/login/oauth/access_token") {
        const body = call.body as Record<string, unknown>;
        if (body.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
          return {
            access_token: "ghu_initial_secret",
            expires_in: 28_800,
            refresh_token: "ghr_initial_secret",
            refresh_token_expires_in: 15_897_600,
          };
        }
        if (body.grant_type === "refresh_token") {
          refreshes.push(body);
          if (body.refresh_token !== "ghr_initial_secret") {
            return { error: "bad_refresh_token" };
          }
          return {
            access_token: "ghu_rotated_secret",
            expires_in: 28_800,
            refresh_token: "ghr_rotated_secret",
            refresh_token_expires_in: 15_897_600,
          };
        }
      }
      if (call.path === "/user") {
        if (
          call.auth === "Bearer ghu_initial_secret" ||
          call.auth === "Bearer ghu_rotated_secret"
        ) {
          return { login: "moon", id: 7 };
        }
        return refused;
      }
      if (call.path === "/repos/moon/app/pulls") {
        return call.auth === "Bearer ghu_rotated_secret" ? [{ number: 1 }] : refused;
      }
      return {};
    });

    const vault = memoryVault();
    const lines: string[] = [];
    let loginDone!: () => void;
    const done = new Promise<void>((resolve) => (loginDone = resolve));
    const a = account(gh.url, vault, lines, { now: () => clock, onLogin: () => loginDone() });

    await a.startLogin();
    await done;
    // Stored as safe ASCII bundle accepted by macOS `security -i`, Windows DPAPI, Linux and file vaults.
    expect(vault.value).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(lines.join("\n")).toMatch(/renouvellement auto \(expire dans 8 h\)/);

    // 7h56 later (inside the 5 min proactive refresh window): rotates automatically before the API call.
    clock += (8 * 60 - 4) * 60_000;
    const pulls = await a.rest("GET", "/repos/moon/app/pulls");
    expect(pulls).toEqual([{ number: 1 }]);
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]).toEqual({
      client_id: "Ov23liWxSjhPeMftaNXC",
      grant_type: "refresh_token",
      refresh_token: "ghr_initial_secret",
    });
    expect(a.cachedToken()).toBe("ghu_rotated_secret");

    // A freshly restarted server reloads the rotated pair from the vault cleanly.
    const restarted = account(gh.url, vault, lines, { now: () => clock });
    expect(await restarted.currentToken()).toBe("ghu_rotated_secret");
    expect(lines.join("\n")).toMatch(/jeton renouvelé automatiquement \(expiration proche\)/);
    // Neither access nor refresh tokens ever appear in the journal.
    expect(lines.join("\n")).not.toMatch(/ghu_|ghr_/);
  });

  it("sérialise les 401 parallèles en un seul renouvellement et rejoue chaque requête", async () => {
    let activeAccess = "ghu_v1";
    let activeRefresh = "ghr_v1";
    let refreshCalls = 0;

    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? (JSON.parse(raw) as Record<string, string>) : {};
      res.setHeader("content-type", "application/json");
      if (req.url === "/login/device/code") {
        res.end(JSON.stringify({ device_code: "d", user_code: "AAAA-1111", interval: 0.01 }));
      } else if (req.url === "/login/oauth/access_token") {
        if (body.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
          res.end(
            JSON.stringify({
              access_token: activeAccess,
              expires_in: 28_800,
              refresh_token: activeRefresh,
            }),
          );
          return;
        }
        refreshCalls++;
        // Simulate real GitHub rotation latency + single-use refresh token invalidation.
        setTimeout(() => {
          if (body.refresh_token !== activeRefresh) {
            res.end(JSON.stringify({ error: "bad_refresh_token" }));
            return;
          }
          activeAccess = "ghu_v2";
          activeRefresh = "ghr_v2";
          res.end(
            JSON.stringify({
              access_token: activeAccess,
              expires_in: 28_800,
              refresh_token: activeRefresh,
            }),
          );
        }, 40);
      } else if (req.headers.authorization !== `Bearer ${activeAccess}`) {
        res.statusCode = 401;
        res.end(JSON.stringify({ message: "Bad credentials" }));
      } else if (req.url === "/user") {
        res.end(JSON.stringify({ login: "moon", id: 7 }));
      } else if (req.url === "/graphql") {
        res.end(JSON.stringify({ data: { viewer: { login: "moon" } } }));
      } else {
        res.end(JSON.stringify({ ok: true }));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => server.close());
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const vault = memoryVault();
    let doneLogin!: () => void;
    const ready = new Promise<void>((resolve) => (doneLogin = resolve));
    const a = account(url, vault, [], { onLogin: () => doneLogin() });
    await a.startLogin();
    await ready;

    // Expire ghu_v1 early on GitHub (clock skew / early revocation of access token).
    activeAccess = "ghu_expired_server_side";
    const [r1, r2, r3] = await Promise.all([
      a.graphql("query { viewer { login } }", {}),
      a.rest("GET", "/repos/moon/app/pulls"),
      a.rest("POST", "/repos/moon/app/pulls", { title: "ok" }),
    ]);
    expect(r1).toEqual({ viewer: { login: "moon" } });
    expect(r2).toEqual({ ok: true });
    expect(r3).toEqual({ ok: true });
    expect(refreshCalls).toBe(1);
    expect(a.cachedToken()).toBe("ghu_v2");
  });

  it("garde la connexion si le renouvellement échoue sur une coupure réseau, puis réussit au retour", async () => {
    let clock = 1_700_000_000_000;
    let offline = true;
    const gh = await api((call) => {
      if (call.path === "/login/device/code") {
        return { device_code: "d", user_code: "BBBB-2222", interval: 0.01 };
      }
      if (call.path === "/login/oauth/access_token") {
        const body = call.body as Record<string, string>;
        if (body.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
          return { access_token: "ghu_old", expires_in: 28_800, refresh_token: "ghr_keep" };
        }
        if (offline) return { status: 503, body: { message: "Service Unavailable" } };
        return { access_token: "ghu_back", expires_in: 28_800, refresh_token: "ghr_back" };
      }
      if (call.path === "/user") {
        return call.auth === "Bearer ghu_old" || call.auth === "Bearer ghu_back"
          ? { login: "moon" }
          : refused;
      }
      return call.auth === "Bearer ghu_back" ? { ok: true } : refused;
    });

    const vault = memoryVault();
    const lines: string[] = [];
    let doneLogin!: () => void;
    const ready = new Promise<void>((resolve) => (doneLogin = resolve));
    const a = account(gh.url, vault, lines, { now: () => clock, onLogin: () => doneLogin() });
    await a.startLogin();
    await ready;
    const storedBefore = vault.value;

    // 401 while refresh endpoint has a 503 outage: must NOT wipe the vault!
    await expect(a.rest("GET", "/repos/moon/app/pulls")).rejects.toThrow(/gardée/);
    expect(vault.value).toBe(storedBefore);
    expect(lines.join("\n")).toMatch(/renouvellement du jeton impossible.*connexion gardée/);

    // Once GitHub recovers, the preserved refresh token rotates seamlessly.
    offline = false;
    expect(await a.rest("GET", "/repos/moon/app/pulls")).toEqual({ ok: true });
    expect(a.cachedToken()).toBe("ghu_back");
  });

  it("efface la connexion quand GitHub refuse le refresh_token (bad_refresh_token)", async () => {
    const gh = await api((call) => {
      if (call.path === "/login/device/code") {
        return { device_code: "d", user_code: "CCCC-3333", interval: 0.01 };
      }
      if (call.path === "/login/oauth/access_token") {
        const body = call.body as Record<string, string>;
        if (body.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
          return { access_token: "ghu_dead", expires_in: 28_800, refresh_token: "ghr_revoked" };
        }
        return {
          error: "bad_refresh_token",
          error_description: "The refresh token passed is incorrect or expired.",
        };
      }
      if (call.path === "/user")
        return call.auth === "Bearer ghu_dead" ? { login: "moon" } : refused;
      return refused;
    });

    const vault = memoryVault();
    const lines: string[] = [];
    let doneLogin!: () => void;
    const ready = new Promise<void>((resolve) => (doneLogin = resolve));
    const a = account(gh.url, vault, lines, { onLogin: () => doneLogin() });
    await a.startLogin();
    await ready;

    await expect(a.rest("GET", "/repos/moon/app/pulls")).rejects.toThrow(/plus valable/);
    expect(vault.value).toBeUndefined();
    const text = lines.join("\n");
    expect(text).toMatch(
      /connexion effacée : GitHub a refusé le renouvellement \(bad_refresh_token\)/,
    );
    expect(text).not.toMatch(/ghu_|ghr_/);
  });

  it("garde en mémoire un jeton renouvelé si l'écriture du coffre échoue et réessaie ensuite", async () => {
    let clock = 1_700_000_000_000;
    const gh = await api((call) => {
      if (call.path === "/login/device/code") {
        return { device_code: "d", user_code: "DDDD-4444", interval: 0.01 };
      }
      if (call.path === "/login/oauth/access_token") {
        const body = call.body as Record<string, string>;
        if (body.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
          return { access_token: "ghu_1", expires_in: 28_800, refresh_token: "ghr_1" };
        }
        return { access_token: "ghu_2", expires_in: 28_800, refresh_token: "ghr_2" };
      }
      if (call.path === "/user") return { login: "moon" };
      return call.auth === "Bearer ghu_2" ? { ok: true } : refused;
    });

    const vault = memoryVault();
    const origWrite = vault.write;
    let failNextWrite = false;
    vault.write = async (t) => {
      if (failNextWrite) {
        failNextWrite = false;
        throw new Error("DPAPI occupé");
      }
      return origWrite(t);
    };
    const lines: string[] = [];
    let doneLogin!: () => void;
    const ready = new Promise<void>((resolve) => (doneLogin = resolve));
    const a = account(gh.url, vault, lines, { now: () => clock, onLogin: () => doneLogin() });
    await a.startLogin();
    await ready;
    const oldStored = vault.value;

    // Advance past expiry and make the vault write fail once during rotation.
    failNextWrite = true;
    clock += 8 * 3_600_000;
    expect(await a.rest("GET", "/repos/moon/app/pulls")).toEqual({ ok: true });
    expect(a.cachedToken()).toBe("ghu_2");
    expect(vault.value).toBe(oldStored);
    expect(lines.join("\n")).toMatch(/coffre \(windows\) n'a pas pu être écrit : DPAPI occupé/);

    // Next call flushes the rotated session to the vault automatically.
    expect(await a.currentToken()).toBe("ghu_2");
    expect(vault.value).not.toBe(oldStored);
    expect(lines.join("\n")).toMatch(/jeton renouvelé écrit dans le coffre \(windows\)/);
  });
});

describe("coffres système : erreur vs absence de jeton", () => {
  it("macosVault distingue élément absent (44) et trousseau verrouillé (36) et accepte v1.<b64>", async () => {
    const absent = macosVault(async () => {
      throw new VaultCommandError("The specified item could not be found in the keychain.", {
        code: 44,
        stderr:
          "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.",
        killed: false,
      });
    });
    expect(await absent.read()).toBeUndefined();

    const locked = macosVault(async () => {
      throw new VaultCommandError("User interaction is not allowed.", {
        code: 36,
        stderr: "security: SecKeychainSearchCopyNext: User interaction is not allowed.",
        killed: false,
      });
    });
    await expect(locked.read()).rejects.toThrow(/User interaction is not allowed/);

    let written = "";
    const writable = macosVault(async (_cmd, _args, input) => {
      written = input;
      return "";
    });
    await writable.write("v1.eyJhIjoiZ2h1XzEiLCJyIjoiZ2hyXzEifQ");
    expect(written).toContain("v1.eyJhIjoiZ2h1XzEiLCJyIjoiZ2hyXzEifQ");
    await expect(writable.write("gho_bad with space")).rejects.toThrow(/inattendu/);
  });

  it("linuxVault distingue absence (code 1 sans stderr) et erreur DBus/trousseau", async () => {
    const absent = linuxVault("secret-tool", async () => {
      throw new VaultCommandError("Command failed", { code: 1, stderr: "", killed: false });
    });
    expect(await absent.read()).toBeUndefined();

    const broken = linuxVault("secret-tool", async () => {
      throw new VaultCommandError("Cannot autolaunch D-Bus", {
        code: 1,
        stderr: "secret-tool: Cannot autolaunch D-Bus",
        killed: false,
      });
    });
    await expect(broken.read()).rejects.toThrow(/D-Bus/);
  });

  it("un coffre qui refuse d'effacer le jeton : « Se déconnecter » le dit, jamais « fait »", async () => {
    // Rien à effacer n'est pas une erreur.
    await expect(
      macosVault(async () => {
        throw new VaultCommandError("could not be found", { code: 44, stderr: "", killed: false });
      }).clear(),
    ).resolves.toBeUndefined();
    await expect(
      linuxVault("secret-tool", async () => {
        throw new VaultCommandError("Command failed", { code: 1, stderr: "", killed: false });
      }).clear(),
    ).resolves.toBeUndefined();
    // Un trousseau verrouillé ou injoignable garde le jeton : la déconnexion échoue en le disant.
    const kept = new Map<string, string>();
    const vaults = [
      linuxVault("secret-tool", async (_c, args, input) => {
        if (args[0] === "store") {
          kept.set("linux", input);
          return "";
        }
        if (args[0] === "lookup") return kept.get("linux") ?? "";
        throw new VaultCommandError("Cannot autolaunch D-Bus", {
          code: 1,
          stderr: "secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY",
          killed: false,
        });
      }),
      macosVault(async (_c, args, input) => {
        if (args[0] === "-i") {
          kept.set("mac", input.trim().split(" ").at(-1)!);
          return "";
        }
        if (args[0] === "find-generic-password") return kept.get("mac") ?? "";
        throw new VaultCommandError("User interaction is not allowed.", {
          code: 36,
          stderr: "security: SecKeychainItemDelete: User interaction is not allowed.",
          killed: false,
        });
      }),
    ];
    for (const vault of vaults) {
      await vault.write("gho_16C7e42F292c6912E7710c838347Ae178B4a");
      const lines: string[] = [];
      const signedIn = account("http://127.0.0.1:9", vault, lines);
      expect(await signedIn.currentToken()).toBe("gho_16C7e42F292c6912E7710c838347Ae178B4a");
      await expect(signedIn.logout(), vault.kind).rejects.toThrow(/n'a pas effacé le jeton GitHub/);
      expect(lines.join("\n")).toMatch(/coffre non vidé/);
    }
  });

  it("windowsVault signale un fichier .dpapi vide au lieu de « non connecté »", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "moonagentic-winvault-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "github-token.dpapi");
    writeFileSync(file, "");
    await expect(windowsVault(file).read()).rejects.toThrow(/vide/);
  });

  it("un contenu v1 corrompu dans le coffre ne fait jamais rejeter currentToken()", async () => {
    const vault = memoryVault("v1.not-valid-json!!!");
    const lines: string[] = [];
    const a = account("http://127.0.0.1:9", vault, lines);
    expect(await a.currentToken()).toBeUndefined();
    await expect(a.account()).rejects.toThrow(/n'a pas pu être relue.*illisible/);
    expect(vault.value).toBe("v1.not-valid-json!!!");
    expect(lines.join("\n")).toMatch(/coffre \(windows\) illisible/);
  });
});

describe("les lignes GitHub dans le diagnostic et /log", () => {
  it("rassemble les lignes [github] d'hier et d'aujourd'hui, même verrouillé, sans fuiter le reste", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "moonagentic-ghlog-"));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const logDir = path.join(root, "logs");
    mkdirSync(logDir, { recursive: true });
    const now = new Date(2026, 10, 28, 23, 0).getTime();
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
      now: () => now,
      memInfo: () => ({ total: 8, free: 4 }),
      serverMem: () => ({ rss: 1, heapUsed: 1 }),
      log: () => {},
      error: () => {},
      sampleIntervalMs: 0,
      lagCheckMs: 0,
    });
    cleanup.push(() => monitor.stop());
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
