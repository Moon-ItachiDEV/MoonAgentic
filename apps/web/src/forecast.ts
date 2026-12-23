// How the review tells where the thread's branch stands against the one it started from.
import { projectCount, projectText } from "./i18n/messages/project.ts";
import { count } from "./i18n/text.ts";
import type { ServerMessage } from "@moonagentic/protocol";

export type Forecast = Pick<
  Extract<ServerMessage, { type: "forecast" }>,
  "target" | "behind" | "conflicts"
>;

const commits = (n: number) => count("commits", n, n);
const files = (n: number) => projectCount("filesNamed", n, n);

/** The line under the branch's name: up to date, behind and clean, or behind with conflicts. */
export function forecastLine(forecast: Forecast): string {
  if (!forecast.behind) return projectText("upDate", forecast.target);
  const behind = projectText("ahead", forecast.target, commits(forecast.behind));
  return forecast.conflicts.length
    ? projectText("conflict", behind, files(forecast.conflicts.length))
    : projectText("mergesWithoutConflict", behind);
}

/** The message that asks the agent to make a merge that would conflict. */
export function conflictRequest(forecast: Forecast): string {
  const shown = forecast.conflicts.slice(0, 20).map((f) => `- ${f}`);
  const rest = forecast.conflicts.length - shown.length;
  if (rest > 0) shown.push(projectText("more", files(rest)));
  return [
    projectText("branchMovedAheadMergingInto", forecast.target, commits(forecast.behind)),
    ...shown,
    "",
    projectText("mergeIntoBranchGitMerge", forecast.target, forecast.target),
  ].join("\n");
}
