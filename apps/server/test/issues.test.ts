import { describe, expect, it } from "vitest";
import { issueKey, listOpenIssues, openIssueWith } from "../src/issues.ts";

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

  it("finds the open one of that title however many newer issues and pull requests are open", async () => {
    const posted: string[] = [];
    /** GitHub's list, a page at a time, and its search; `open` latest first. */
    const tracker = (open: { number: number; title: string; pull_request?: object }[]) => ({
      rest: async (method: string, path: string, body?: unknown) => {
        if (method === "POST") {
          posted.push((body as { title: string }).title);
          return issue(9_999, (body as { title: string }).title);
        }
        const url = new URL(path, "https://api.github.com");
        const per = Number(url.searchParams.get("per_page") ?? 30);
        if (url.pathname === "/search/issues") {
          const words = (url.searchParams.get("q") ?? "").split(" in:title ")[1]!.split(" ");
          const items = open
            .filter((i) => !i.pull_request && words.every((w) => issueKey(i.title).includes(w)))
            .map((i) => issue(i.number, i.title));
          return { total_count: items.length, items: items.slice(0, per) };
        }
        const page = Number(url.searchParams.get("page") ?? 1);
        return open.slice((page - 1) * per, page * per).map((i) => ({
          ...issue(i.number, i.title),
          ...(i.pull_request ? { pull_request: {} } : {}),
        }));
      },
    });
    const newer = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        number: 10_000 - i,
        title: `Autre sujet ${i}`,
        ...(i % 3 ? {} : { pull_request: {} }),
      }));
    const daily = { number: 7, title: "Rapport quotidien : état de la CI" };
    // The 101st latest, past the 10th page, and the very last one.
    for (const before of [100, 1_050, 349]) {
      const got = await openIssueWith(tracker([...newer(before), daily]), "o/r", {
        title: "rapport quotidien, etat de la ci !",
      });
      expect(got).toMatchObject({ opened: false, issue: { number: 7 } });
    }
    // Review of PR #282: past the 10th page, more near titles than GitHub's search gives at
    // once, the exact one among the rest; the list is read on.
    const near = Array.from({ length: 1_000 }, (_, i) => ({
      number: 5_000 - i,
      title: `Rapport quotidien ${i}`,
    }));
    const same = await openIssueWith(
      tracker([...near, { number: 3, title: "Rapport quotidien" }]),
      "o/r",
      { title: "Rapport quotidien" },
    );
    expect(same).toMatchObject({ opened: false, issue: { number: 3 } });
    expect(posted).toEqual([]);
    // Not open at all: opened, once every page was read.
    const opened = await openIssueWith(tracker(newer(250)), "o/r", { title: "Nouveau sujet" });
    expect(opened).toMatchObject({ opened: true });
    expect(posted).toEqual(["Nouveau sujet"]);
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
