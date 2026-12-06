import { describe, expect, it } from "vitest";
import { issueKey, listOpenIssues, openIssueWith } from "../src/issues.ts";

function github(answers: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  return {
    calls,
    account: {
      rest: async (method: string, path: string, body?: unknown) => {
        calls.push({ method, path, ...(body !== undefined ? { body } : {}) });
        const answer = answers[`${method} ${path.split("?")[0]}`];
        if (answer instanceof Error) throw answer;
        if (answer === undefined) throw new Error("GitHub a répondu 404 : Not Found.");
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
  it("lists/filters open issues, deduplicates titles, opens new issues, and surfaces API errors", async () => {
    expect(issueKey("  Échec : les TESTS (Windows)!")).toBe("echec les tests windows");

    const { account, calls } = github({
      "GET /repos/o/r/issues": [
        issue(3, "Le planner gèle au démarrage", [{ name: "bug" }, "critique"]),
        { ...issue(4, "Une PR"), pull_request: {} },
        issue(2, "Clavier iOS"),
      ],
      "POST /repos/o/r/issues": issue(9, "Fuite de jeton dans le journal"),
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
    expect((await listOpenIssues(account, "o/r", "PLANNER gele")).map((i) => i.number)).toEqual([
      3,
    ]);

    expect(
      await openIssueWith(account, "o/r", { title: "le Planner gèle au démarrage !" }),
    ).toMatchObject({ opened: false, issue: { number: 3 } });
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    expect(
      await openIssueWith(account, "o/r", {
        title: "Fuite de jeton dans le journal",
        body: "Vu dans /log.",
        labels: ["critique"],
      }),
    ).toMatchObject({ opened: true, issue: { number: 9 } });
    expect(calls.at(-1)).toEqual({
      method: "POST",
      path: "/repos/o/r/issues",
      body: {
        title: "Fuite de jeton dans le journal",
        body: "Vu dans /log.",
        labels: ["critique"],
      },
    });

    const disabled = github({
      "GET /repos/o/r/issues": [],
      "POST /repos/o/r/issues": new Error("GitHub a répondu 410 : Issues are disabled."),
    });
    await expect(openIssueWith(disabled.account, "o/r", { title: "x" })).rejects.toThrow(/410/);
  });

  it("finds an existing open issue across pagination and GitHub search limits", async () => {
    const posted: string[] = [];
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
    for (const before of [100, 1_050, 349]) {
      expect(
        await openIssueWith(tracker([...newer(before), daily]), "o/r", {
          title: "rapport quotidien, etat de la ci !",
        }),
      ).toMatchObject({ opened: false, issue: { number: 7 } });
    }
    const near = Array.from({ length: 1_000 }, (_, i) => ({
      number: 5_000 - i,
      title: `Rapport quotidien ${i}`,
    }));
    expect(
      await openIssueWith(tracker([...near, { number: 3, title: "Rapport quotidien" }]), "o/r", {
        title: "Rapport quotidien",
      }),
    ).toMatchObject({ opened: false, issue: { number: 3 } });
    expect(posted).toEqual([]);
    expect(
      await openIssueWith(tracker(newer(250)), "o/r", { title: "Nouveau sujet" }),
    ).toMatchObject({
      opened: true,
    });
    expect(posted).toEqual(["Nouveau sujet"]);
  });
});
