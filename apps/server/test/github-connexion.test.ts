import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DiagnosticsMonitor } from "../src/diagnostics.ts";
import { GithubAccount, githubPath } from "../src/github-account.ts";
import type { TokenVault } from "../src/github-vault.ts";
import { type ApiCall, fakeGithubApi } from "./fake-github-api.ts";

// Why MoonAgentic kept losing its GitHub sign-in on the mini-PC (2026-11-28): the sealed file
// was gone, and the only things that erase it are « Déconnecter » and a 401 from GitHub, which
// wiped it at the first one, said nothing in the journal, and could even wipe a newer sign-in.

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0)) await undo();
});

function memoryVault(start?: string): TokenVault & { value?: string; reads: number } {
  const vault = {
    kind: "windows" as const,
    value: start,
    reads: 0,
    read: async () => {
      vault.reads++;
      return vault.value;
    },
    write: async (t: string) => {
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

function account(url: string, vault: TokenVault, lines: string[] = []) {
  return new GithubAccount({
    vault,
    apiUrl: url,
    webUrl: url,
    confirmRefusalMs: 5,
    log: (line) => lines.push(line),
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

  it("garde la connexion quand une requête répond 401 mais que /user l'accepte", async () => {
    const gh = await api((call) =>
      call.path === "/graphql" ? refused : call.path === "/user" ? { login: "moon" } : {},
    );
    const vault = memoryVault("gho_good");
    const a = account(gh.url, vault);
    await expect(a.graphql("query { viewer { login } }", {})).rejects.toThrow(/401/);
    expect(vault.value).toBe("gho_good");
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
      /connexion effacée : GitHub a refusé le jeton \(401\) sur POST \/repos\/…\/pulls, puis encore sur \/user/,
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

describe("les lignes GitHub dans le diagnostic et /log", () => {
  it("rassemble les lignes [github] d'hier et d'aujourd'hui, même verrouillé", async () => {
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
  });
});
