// GitHub issues of a project's repository, through MoonAgentic's own GitHub sign-in: what
// `open_issue` and `list_issues` ask for.
import type { GithubAccount } from "./github-account.ts";

type Rest = Pick<GithubAccount, "rest">;

/** An open issue, as an agent is given it. */
export interface IssueInfo {
  number: number;
  title: string;
  url: string;
  labels: string[];
}

/** The most open issues read at once: enough to see a duplicate, never a whole tracker. */
export const MAX_ISSUES = 100;
/** The labels an issue may be given, at most. */
export const MAX_ISSUE_LABELS = 10;

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

/** One issue as GitHub lists it; undefined for a pull request, which GitHub lists there too. */
function issueOf(raw: unknown): IssueInfo | undefined {
  const item = record(raw);
  if (!item || item.pull_request !== undefined) return undefined;
  if (typeof item.number !== "number" || typeof item.title !== "string") return undefined;
  if (typeof item.html_url !== "string") return undefined;
  const labels = Array.isArray(item.labels)
    ? item.labels.flatMap((l) => {
        const name = typeof l === "string" ? l : record(l)?.name;
        return typeof name === "string" ? [name] : [];
      })
    : [];
  return { number: item.number, title: item.title, url: item.html_url, labels };
}

/** A title as it is compared: case, accents, punctuation and spacing left aside. */
export function issueKey(title: string): string {
  return title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The repository's open issues, latest first, at most `MAX_ISSUES`. With `query`, only those
 * whose title holds every one of its words.
 */
export async function listOpenIssues(
  account: Rest,
  repo: string,
  query?: string,
): Promise<IssueInfo[]> {
  const list = await account.rest(
    "GET",
    `/repos/${repo}/issues?state=open&per_page=${MAX_ISSUES}&sort=created&direction=desc`,
  );
  const issues = (Array.isArray(list) ? list : []).flatMap((raw) => {
    const issue = issueOf(raw);
    return issue ? [issue] : [];
  });
  const words = query ? issueKey(query).split(" ").filter(Boolean) : [];
  if (!words.length) return issues;
  return issues.filter((issue) => {
    const key = ` ${issueKey(issue.title)} `;
    return words.every((w) => key.includes(w));
  });
}

/** Pages of open issues read for a duplicate before GitHub's search is asked instead. */
const MAX_PAGES = 10;

/**
 * The open issue of that title (case, accents, punctuation aside), however many are open:
 * every page of the list, pull requests included as GitHub counts them, then its search past
 * `MAX_PAGES` pages.
 */
async function openIssueTitled(account: Rest, repo: string, title: string) {
  const key = issueKey(title);
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const list = await account.rest(
      "GET",
      `/repos/${repo}/issues?state=open&per_page=${MAX_ISSUES}&sort=created&direction=desc&page=${page}`,
    );
    const raw = Array.isArray(list) ? list : [];
    const same = raw.flatMap((r) => issueOf(r) ?? []).find((i) => issueKey(i.title) === key);
    if (same) return same;
    // The last page: every open one was read.
    if (raw.length < MAX_ISSUES) return undefined;
  }
  const words = key.split(" ").filter(Boolean).join(" ");
  const q = encodeURIComponent(`repo:${repo} is:issue is:open in:title ${words}`);
  const found = record(
    await account.rest("GET", `/search/issues?q=${q}&per_page=${MAX_ISSUES}`),
  )?.items;
  return (Array.isArray(found) ? found : [])
    .flatMap((r) => issueOf(r) ?? [])
    .find((i) => issueKey(i.title) === key);
}

/**
 * Opens an issue, unless one already open has the same title: then that one comes back, so a
 * task that runs every day does not open the same issue every day.
 */
export async function openIssueWith(
  account: Rest,
  repo: string,
  input: { title: string; body?: string; labels?: string[] },
): Promise<{ issue: IssueInfo; opened: boolean }> {
  const same = await openIssueTitled(account, repo, input.title);
  if (same) return { issue: same, opened: false };
  const created = issueOf(
    await account.rest("POST", `/repos/${repo}/issues`, {
      title: input.title,
      ...(input.body ? { body: input.body } : {}),
      ...(input.labels?.length ? { labels: input.labels } : {}),
    }),
  );
  if (!created) throw new Error("GitHub n'a pas donné l'adresse de l'issue.");
  return { issue: created, opened: true };
}
