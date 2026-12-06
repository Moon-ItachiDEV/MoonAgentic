import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { readFileSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GithubAccount, type LoginResult } from "../src/github-account.ts";
import { fileVault, systemVault, type TokenVault } from "../src/github-vault.ts";
import { defaultParent, findClones, originUrl } from "../src/local-clones.ts";
import { useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();
const tmp = () => cleanup.dir("moonagentic-gha-");

function memoryVault(start?: string): TokenVault & { value?: string } {
  const vault = {
    kind: "file" as const,
    value: start,
    read: async () => vault.value,
    write: async (t: string) => void (vault.value = t),
    clear: async () => void (vault.value = undefined),
  };
  return vault;
}

async function body(req: IncomingMessage): Promise<Record<string, string>> {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text ? (JSON.parse(text) as Record<string, string>) : {};
}

/** Stand-in for github.com and api.github.com: answers `pending` until told to say yes. */
async function fakeGithub(answers: Record<string, unknown>[] = []) {
  const queue = [...answers];
  const seen: { path: string; auth?: string; body: Record<string, string> }[] = [];
  const server: Server = createServer(async (req, res) => {
    seen.push({ path: req.url ?? "", auth: req.headers.authorization, body: await body(req) });
    res.setHeader("content-type", "application/json");
    if (req.url === "/login/device/code") {
      res.end(
        JSON.stringify({
          device_code: "dev-123",
          user_code: "ABCD-1234",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 0.01,
        }),
      );
    } else if (req.url === "/login/oauth/access_token") {
      res.end(JSON.stringify(queue.shift() ?? { error: "authorization_pending" }));
    } else if (req.url === "/user") {
      if (req.headers.authorization !== "Bearer gho_good") {
        res.statusCode = 401;
        res.end(JSON.stringify({ message: "Bad credentials" }));
      } else res.end(JSON.stringify({ login: "moon" }));
    } else if (req.url?.startsWith("/user/repos")) {
      res.end(
        JSON.stringify([
          { full_name: "moon/app", private: true, description: "Appli", pushed_at: null },
          { full_name: "moon/site", private: false, description: null, pushed_at: null },
        ]),
      );
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.add(() => server.close());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const account = (url: string, vault: TokenVault, onLogin?: (r: LoginResult) => void) =>
  new GithubAccount({
    vault,
    webUrl: url,
    apiUrl: url,
    onLogin,
    confirmRefusalMs: 0,
    log: () => {},
  });

describe("GithubAccount", () => {
  it("completes device login, deduplicates concurrent starts, handles refusal and cancellation", async () => {
    const gh = await fakeGithub([{ error: "authorization_pending" }, { access_token: "gho_good" }]);
    const vault = memoryVault();
    const ended = new Promise<LoginResult>((resolve) => {
      void account(gh.url, vault, resolve)
        .startLogin()
        .then((code) => {
          expect(code.userCode).toBe("ABCD-1234");
          expect(code.verificationUri).toBe("https://github.com/login/device");
        });
    });
    expect(await ended).toEqual({ state: "done", login: "moon" });
    expect(vault.value).toBe("gho_good");
    expect(gh.seen.find((s) => s.path === "/login/device/code")?.body.scope).toMatch(/repo/);

    // Second start while waiting shares the same code; cancelling stops polling.
    const ghWait = await fakeGithub();
    const results: LoginResult[] = [];
    const waiting = account(ghWait.url, memoryVault(), (r) => results.push(r));
    const first = await waiting.startLogin();
    expect(await waiting.startLogin()).toEqual(first);
    expect(ghWait.seen.filter((s) => s.path === "/login/device/code")).toHaveLength(1);
    waiting.cancelLogin();
    const asked = ghWait.seen.length;
    await new Promise((r) => setTimeout(r, 80));
    expect(results).toEqual([{ state: "cancelled" }]);
    expect(ghWait.seen.length).toBeLessThanOrEqual(asked + 1);

    // Refusal keeps nothing in the vault.
    const ghRefuse = await fakeGithub([{ error: "access_denied" }]);
    const empty = memoryVault();
    const refused = await new Promise<LoginResult>((resolve) => {
      void account(ghRefuse.url, empty, resolve).startLogin();
    });
    expect(refused).toEqual({ state: "failed", error: "Connexion refusée sur GitHub." });
    expect(empty.value).toBeUndefined();
  });

  it("lists repos with the token, forgets revoked tokens, and scopes git credentials to github.com", async () => {
    const gh = await fakeGithub();
    expect(await account(gh.url, memoryVault("gho_good")).repos()).toEqual([
      { fullName: "moon/app", private: true, description: "Appli" },
      { fullName: "moon/site", private: false },
    ]);
    expect(gh.seen.every((s) => s.auth === "Bearer gho_good")).toBe(true);

    const revoked = memoryVault("gho_revoked");
    await expect(account(gh.url, revoked).account()).rejects.toThrow(/plus valable/);
    expect(revoked.value).toBeUndefined();

    const a = account("http://x", memoryVault("gho_good"));
    expect(a.gitEnv()).toEqual({});
    await a.currentToken();
    const env = a.gitEnv({ GIT_CONFIG_COUNT: "2" });
    expect(env.GIT_CONFIG_COUNT).toBe("4");
    expect(
      JSON.stringify(Object.entries(env).filter(([k]) => k !== "MOONAGENTIC_GITHUB_TOKEN")),
    ).not.toContain("gho_good");
    expect(a.ghEnv()).toEqual({ GH_TOKEN: "gho_good" });

    const home = tmp();
    const gitEnv = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    };
    execFileSync(
      "git",
      [
        "config",
        "--global",
        "credential.helper",
        "!f() { echo username=own; echo password=ownpass; }; f",
      ],
      { env: gitEnv },
    );
    const fill = (host: string) =>
      execFileSync("git", ["credential", "fill"], {
        env: { ...gitEnv, ...a.gitEnv({}) },
        input: `protocol=https\nhost=${host}\n\n`,
      }).toString();
    expect(fill("github.com")).toContain("password=gho_good");
    expect(fill("gitlab.com")).toContain("password=ownpass");
  });
});

describe("vaults and local clones", () => {
  it("stores tokens owner-only in fileVault", async () => {
    const file = path.join(tmp(), "github-token");
    const vault = fileVault(file);
    expect(await vault.read()).toBeUndefined();
    await vault.write("gho_x");
    expect(await vault.read()).toBe("gho_x");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    await vault.clear();
    expect(await vault.read()).toBeUndefined();
  });

  it.runIf(process.platform === "win32")("seals the token with the Windows account", async () => {
    const dir = tmp();
    const vault = systemVault(dir);
    expect(vault.kind).toBe("windows");
    await vault.write("gho_windows_123");
    expect(readFileSync(path.join(dir, "github-token.dpapi"), "utf8")).not.toContain(
      "gho_windows_123",
    );
    expect(await vault.read()).toBe("gho_windows_123");
    await vault.clear();
    expect(await vault.read()).toBeUndefined();
  });

  it("parses originUrl, scans local clones, and picks defaultParent", async () => {
    const config = [
      "[core]",
      "\tbare = false",
      '[remote "upstream"]',
      "\turl = https://github.com/else/app.git",
      '[remote "origin"]',
      "\turl = git@github.com:moon/app.git",
      "\tfetch = +refs/heads/*:refs/remotes/origin/*",
    ].join("\r\n");
    expect(originUrl(config)).toBe("git@github.com:moon/app.git");
    expect(originUrl("[core]\n")).toBeUndefined();

    const home = tmp();
    writeFiles(home, {
      "Downloads/ADE/MoonAgentic/.git/config":
        '[remote "origin"]\n\turl = https://github.com/Moon/MoonAgentic\n',
      "Projets/site/.git/config": '[remote "origin"]\n\turl = https://github.com/moon/site.git\n',
      "Projets/notes/.git/config": "[core]\n",
      "node_modules/hidden/.git/config": '[remote "origin"]\n\turl = https://github.com/x/y\n',
      "Projets/site/vendor/inner/.git/config":
        '[remote "origin"]\n\turl = https://github.com/x/inner\n',
    });
    const project = { id: "p1", path: path.join(home, "Downloads", "ADE", "MoonAgentic") };
    const found = await findClones(
      [
        { dir: path.dirname(project.path), depth: 1 },
        { dir: home, depth: 2 },
      ],
      [project],
    );
    const byName = Object.fromEntries(found.map((c) => [c.name, c]));
    expect(byName.MoonAgentic).toMatchObject({ repo: "Moon/MoonAgentic", projectId: "p1" });
    expect(byName.site).toMatchObject({ repo: "moon/site" });
    expect(byName.notes?.repo).toBeUndefined();
    expect(byName.hidden).toBeUndefined();
    expect(byName.inner).toBeUndefined();
    expect(found.filter((c) => c.name === "MoonAgentic")).toHaveLength(1);

    const root = path.resolve("/home/moon");
    expect(defaultParent([], root)).toBe(path.join(root, "Projets"));
    expect(
      defaultParent(
        [
          { path: path.join(root, "a", "old"), createdAt: 1 },
          { path: path.join(root, "b", "new"), createdAt: 2 },
        ],
        root,
      ),
    ).toBe(path.join(root, "b"));
  });
});
