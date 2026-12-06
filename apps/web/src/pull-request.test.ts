import type { PullRequestCheck } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { checksSummary, pullRequestUrl, watchLabel } from "./pull-request.ts";

const PR = "https://github.com/moon/demo/pull/42";
const c = (name: string, state: PullRequestCheck["state"]): PullRequestCheck => ({ name, state });
const sum = (...list: PullRequestCheck[]) => checksSummary(list);

describe("pull request presentation", () => {
  it("parses PR URLs, summarizes CI checks, and formats watch labels", () => {
    expect(pullRequestUrl(PR)).toEqual({ url: PR, number: 42 });
    expect(pullRequestUrl(`${PR}/files#r1`)?.url).toBe(PR);
    for (const bad of [
      "https://github.com/moon/demo/issues/42",
      "https://github.com.evil.example/moon/demo/pull/42",
      `javascript:${PR}`,
    ])
      expect(pullRequestUrl(bad)).toBeUndefined();

    const pass = c("Lint", "passed");
    expect(sum()).toMatchObject({ tone: "none" });
    expect(sum(c("Docs", "skipped"))).toMatchObject({ tone: "none" });
    const ok = sum(pass, c("Tests", "passed"));
    expect(ok).toMatchObject({ tone: "ok", label: "CI verte · 2 checks passés" });
    const warn = sum(pass, c("Tests", "pending"), c("Docs", "skipped"));
    expect(warn).toMatchObject({ tone: "warn", label: "CI en cours · 1 sur 2 terminés" });
    const red = sum(pass, c("Tests", "failed"), c("Windows", "pending"));
    expect(red).toMatchObject({ tone: "err", label: "CI rouge · 1 check en échec, 1 en cours" });
    expect(red.failed.map((x) => x.name)).toEqual(["Tests"]);

    expect(watchLabel(undefined, 3)).toContain("3 fois au plus");
    expect(watchLabel({ tries: 0, max: 3 }, 3)).toMatch(/^Surveillée/);
    expect(watchLabel({ tries: 1, max: 3, last: "ci" }, 3)).toBe(
      "1 correction sur 3 (dernière : CI).",
    );
    expect(watchLabel({ tries: 2, max: 3, last: "conflict" }, 3)).toBe(
      "2 corrections sur 3 (dernière : conflits).",
    );
    expect(watchLabel({ tries: 3, max: 3, exhausted: true }, 3)).toContain("la suite est à toi");
  });
});
