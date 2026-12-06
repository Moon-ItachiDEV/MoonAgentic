import type { GithubRepo, GithubStatus } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import * as G from "./github.ts";

const st = (extra: Partial<GithubStatus> = {}): GithubStatus => ({
  git: true,
  gh: true,
  gitAuth: "none",
  canSignIn: false,
  ...extra,
});

describe("github helpers", () => {
  it("formats status text, filters repos, resolves clones, parses URLs, and validates canClone", () => {
    const gh = G.githubStatusText(st({ login: "moon", gitAuth: "gh", account: "gh" }));
    expect(gh).toMatchObject({ tone: "ok", label: "Connecté avec gh : @moon" });
    const own = G.githubStatusText(
      st({ login: "moon", gitAuth: "token", account: "moonagentic", vault: "windows" }),
    );
    expect(own).toMatchObject({ tone: "ok", label: "Connecté : @moon" });
    expect(own.detail).toMatch(/chiffrée avec ton compte Windows/);
    expect(G.githubStatusText(st({ canSignIn: true })).label).toBe("Pas connecté");
    expect(G.githubStatusText(st({ git: false })).tone).toBe("err");
    expect(G.githubStatusText(st({ gitAuth: "helper" })).label).toBe("gh pas connecté");
    expect(G.githubStatusText(st()).detail).toMatch(/gh auth login/);
    expect(G.githubStatusText(st({ gh: false })).detail).toMatch(/cli\.github\.com/);

    const repos: GithubRepo[] = [
      { fullName: "moon/app", private: false, description: "Une appli" },
      { fullName: "moon/site", private: true },
    ];
    const names = (list: GithubRepo[], q: string) => G.filterRepos(list, q).map((r) => r.fullName);
    expect(names(repos, "SITE")).toEqual(["moon/site"]);
    expect(names(repos, "appli")).toEqual(["moon/app"]);
    expect(G.filterRepos(repos, "")).toHaveLength(2);
    expect(G.filterRepos(repos, "https://github.com/x/y")).toHaveLength(2);
    const mixed = [
      { fullName: "Moon/app", private: false },
      { fullName: "other/moon", private: false },
    ];
    expect(names(mixed, "https://github.com/moon")).toEqual(["Moon/app"]);

    const appUrls = [
      "moon/app",
      "https://github.com/moon/app.git",
      "https://github.com/moon/app/tree/main",
      "git@github.com:moon/app.git",
      "https://github.com/moon/app/pull/28",
      "github.com/moon/app.git/",
    ];
    for (const s of appUrls) expect(G.repoFolderName(s), s).toBe("app");
    expect(G.repoFolderName("moon/..")).toBe("");
    expect(G.repoFolderName("https://github.com/Moon-ItachiDEV")).toBe("");

    const clones = [
      { path: "/a/app", name: "app", repo: "Moon/App" },
      { path: "/b/app", name: "app", repo: "moon/app", projectId: "p1" },
      { path: "/c/site", name: "site", repo: "moon/site" },
    ];
    expect(G.localFor("moon/app", clones)?.projectId).toBe("p1");
    expect(G.localFor("MOON/SITE", clones)?.path).toBe("/c/site");
    expect(G.localFor("moon/other", clones)).toBeUndefined();
    const fulls = ["https://github.com/moon/app.git", "moon/app", "https://github.com/moon", "app"];
    expect(fulls.map(G.repoFullName)).toEqual(["moon/app", "moon/app", undefined, undefined]);
    expect(G.joinPath("/home/me/Projets/", "app")).toBe("/home/me/Projets/app");
    expect(G.joinPath("C:\\Users\\me\\Projets", "app")).toBe("C:\\Users\\me\\Projets\\app");
    const owners: [string, string | undefined][] = [
      ["https://github.com/Moon-ItachiDEV", "Moon-ItachiDEV"],
      ["github.com/moon/", "moon"],
      ["https://github.com/moon?tab=repositories", "moon"],
      ["https://github.com/moon/app", undefined],
      ["moon/app", undefined],
      ["moon", undefined],
    ];
    for (const [u, exp] of owners) expect(G.githubOwner(u)).toBe(exp);

    const allowed = [
      ["moon/app", "/home/moon", ""],
      ["https://github.com/moon/app", "C:\\code", ""],
      ["git@github.com:moon/app.git", "/home/moon", ""],
      ["https://github.com/moon/app/tree/main", "/home/moon", ""],
      ["moon/app", "/home/moon", "autre"],
    ] as const;
    for (const [r, d, n] of allowed) expect(G.canClone(r, d, n), r).toBe(true);

    const deniedProfiles = [
      "https://github.com/moon",
      "http://github.com/moon",
      "https://www.github.com/moon",
      "github.com/moon/",
      "https://github.com/moon?tab=repositories",
      "https://github.com/moon#readme",
      "  https://github.com/Moon-ItachiDEV/  ",
      "",
      "  ",
      "moon/..",
      "moon",
      "https://gitlab.com/a/b",
      "file:///etc/passwd",
    ];
    for (const r of deniedProfiles) expect(G.canClone(r, "/home/moon", "app"), r).toBe(false);
    const denied = [
      ["https://github.com/moon", "/home/moon", ""],
      ["moon/app", "", "app"],
      ["moon/app", "  ", ""],
      ["moon/..", "/home/moon", ""],
      ["moon/..", "/home/moon", "   "],
      ["moon/app", "/home/moon", "../escape"],
      ["moon/app", "/home/moon", ".."],
    ] as const;
    for (const [r, d, n] of denied) expect(G.canClone(r, d, n), `${r}|${n}`).toBe(false);
  });
});
