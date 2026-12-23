import { appCount } from "./i18n/messages/app.ts";
// The lead of a finished thread's result, as a person reads it. Results written before the
// server kept tables out of it carry a table flattened into one line (« | | Problème | … »):
// it is cut there, the report says the rest.

/** The summary up to its first flattened table, else as it is. */
export function readableLead(summary: string): string {
  const at = summary.search(/\s\|[^|]*\|/);
  if (at <= 0) return summary;
  const lead = summary.slice(0, at).trimEnd();
  return /[.!?…]$/.test(lead) ? lead : `${lead.replace(/[\s:;,]+$/, "")}…`;
}

/** « 12 fichiers modifiés », from the ones a result names and how many more there are. */
export function filesLabel(named: number, more = 0): string {
  const n = named + more;
  return appCount("filesChanged", n, n);
}
