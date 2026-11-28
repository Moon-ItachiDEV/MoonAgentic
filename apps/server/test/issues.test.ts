import { describe, expect, it } from "vitest";
import {
  issueKey,
  latestReleaseWith,
  listOpenIssues,
  openIssueWith,
  releaseNote,
} from "../src/issues.ts";

/** A stand-in for the app's GitHub sign-in: answers by method and path, writes down each call. */
function github(answers: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  return {
    calls,
    account: {
      rest: async (method: string, path: string, body?: unknown) => {
        calls.push({ method, path, ...(body !== undefined ? { body } : {}) });
        const key = `${method} ${path.split("?")[0]}`;
        const answer = answers[key];
        if (answer instanceof Error) throw answer;
        if (answer === undefined) throw new Error(`GitHub a répondu 404 : Not Found.`);
        return answer;
      },
    },
  };
}

const issue = (number: number, title: string, labels: unknown[] = []) => ({
  number,
  title,
  html_url: `https://github.com/o/r/issues/${number}`,
  labels,
});

describe("issues of a project's repository", () => {
  it("lists open issues without the pull requests GitHub lists with them", async () => {
    const { account, calls } = github({
      "GET /repos/o/r/issues": [
        issue(3, "Le planner gèle au démarrage", [{ name: "bug" }, "critique"]),
        { ...issue(4, "Une PR"), pull_request: {} },
        issue(2, "Clavier iOS"),
      ],
    });
    expect(await listOpenIssues(account, "o/r")).toEqual([
      {
        number: 3,
        title: "Le planner gèle au démarrage",
        url: "https://github.com/o/r/issues/3",
        labels: ["bug", "critique"],
      },
      { number: 2, title: "Clavier iOS", url: "https://github.com/o/r/issues/2", labels: [] },
    ]);
    expect(calls[0]!.path).toMatch(/state=open/);
    // Every word of the query, case and accents aside.
    expect((await listOpenIssues(account, "o/r", "PLANNER gele")).map((i) => i.number)).toEqual([
      3,
    ]);
  });

  it("opens an issue, or gives back the open one with the same title", async () => {
    const { account, calls } = github({
      "GET /repos/o/r/issues": [issue(3, "Le planner gèle au démarrage")],
      "POST /repos/o/r/issues": issue(9, "Fuite de jeton dans le journal"),
    });
    const same = await openIssueWith(account, "o/r", { title: "le Planner gèle au démarrage !" });
    expect(same).toMatchObject({ opened: false, issue: { number: 3 } });
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    const opened = await openIssueWith(account, "o/r", {
      title: "Fuite de jeton dans le journal",
      body: "Vu dans /log.",
      labels: ["critique"],
    });
    expect(opened).toMatchObject({ opened: true, issue: { number: 9 } });
    expect(calls.at(-1)).toEqual({
      method: "POST",
      path: "/repos/o/r/issues",
      body: {
        title: "Fuite de jeton dans le journal",
        body: "Vu dans /log.",
        labels: ["critique"],
      },
    });
  });

  it("says what GitHub refused", async () => {
    const { account } = github({
      "GET /repos/o/r/issues": [],
      "POST /repos/o/r/issues": new Error("GitHub a répondu 410 : Issues are disabled."),
    });
    await expect(openIssueWith(account, "o/r", { title: "x" })).rejects.toThrow(/410/);
  });

  it("compares titles without case, accents or punctuation", () => {
    expect(issueKey("  Échec : les TESTS (Windows)!")).toBe("echec les tests windows");
  });
});

describe("the latest release of a project's repository", () => {
  it("gives its tag, name and page; none when the repository has no release", async () => {
    const { account } = github({
      "GET /repos/o/r/releases/latest": {
        tag_name: "v0.1.23",
        name: "Planner",
        html_url: "https://github.com/o/r/releases/tag/v0.1.23",
      },
    });
    const release = await latestReleaseWith(account, "o/r");
    expect(release).toEqual({
      tag: "v0.1.23",
      name: "Planner",
      url: "https://github.com/o/r/releases/tag/v0.1.23",
    });
    expect(releaseNote(release!)).toBe(
      "Nouvelle release publiée : v0.1.23 (« Planner ») : https://github.com/o/r/releases/tag/v0.1.23. Cette tâche a démarré pour elle.",
    );
    expect(await latestReleaseWith(github({}).account, "o/r")).toBeNull();
    const down = github({ "GET /repos/o/r/releases/latest": new Error("GitHub a répondu 502.") });
    await expect(latestReleaseWith(down.account, "o/r")).rejects.toThrow(/502/);
  });
});
