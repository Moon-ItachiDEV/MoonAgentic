// How a pull request is described to the user: pure, so it is easy to test.
import { appText, appCount } from "./i18n/messages/app.ts";
import { tr } from "./i18n/text.ts";
import type { PrWatch, PullRequestCheck, PullRequestRemark } from "@moonagentic/protocol";

/** The address of a pull request on github.com, without what may follow its number. */
export function pullRequestUrl(href: string): { url: string; number: number } | undefined {
  const match =
    /^(https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}\/pull\/(\d{1,9}))(?:[/?#].*)?$/.exec(
      href,
    );
  return match ? { url: match[1]!, number: Number(match[2]) } : undefined;
}

/** The CI of a pull request in one line, and the checks to show by name: those that failed. */
export function checksSummary(checks: PullRequestCheck[]): {
  tone: "ok" | "warn" | "err" | "none";
  label: string;
  failed: PullRequestCheck[];
} {
  const counted = checks.filter((c) => c.state !== "skipped");
  const failed = counted.filter((c) => c.state === "failed");
  const pending = counted.filter((c) => c.state === "pending");
  if (!counted.length) return { tone: "none", label: appText("noCiCheckPr"), failed };
  if (failed.length) {
    return {
      tone: "err",
      label:
        appText("ciRed", appCount("checksFailedCount", failed.length, failed.length)) +
        (pending.length ? appText("andRunning", pending.length) : ""),
      failed,
    };
  }
  if (pending.length) {
    return {
      tone: "warn",
      label: appText("ciRunningFinished", counted.length - pending.length, counted.length),
      failed,
    };
  }
  return {
    tone: "ok",
    label: appText("ciGreen", appCount("checksPassedCount", counted.length, counted.length)),
    failed,
  };
}

/** What « Corriger tout seul » says of itself: what it does, or where it stands. */
export function watchLabel(watch: PrWatch | undefined, max: number): string {
  if (!watch) {
    return appText("ciFailedConflictAgentFixes", max);
  }
  if (watch.exhausted) {
    return appText("fixesSentStillDoesntPass", watch.max);
  }
  if (!watch.tries) return appText("watchedAgentWillFixCi", watch.max);
  const what = watch.last === "conflict" ? appText("conflicts") : "CI";
  return appCount("fixAttemptsLast", watch.tries, watch.tries, watch.max, what);
}

/** Where a remark is: its file and line, or the review it belongs to. */
export function remarkPlace(remark: PullRequestRemark): string {
  if (remark.path) return remark.line ? `${remark.path}:${remark.line}` : remark.path;
  return remark.changes ? appText("reviewChangesRequested") : tr("review");
}

/** « Corriger tout seul », in a few words: where its fixes stand. Nothing while none was asked. */
export function watchShort(watch: PrWatch | undefined): string | undefined {
  if (!watch) return undefined;
  if (watch.exhausted) return appText("turn", watch.max, watch.max);
  if (!watch.tries) return undefined;
  return appText("of", watch.tries, watch.max);
}
