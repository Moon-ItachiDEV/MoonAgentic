import { tr } from "../i18n/text.ts";
import { readingText } from "../i18n/messages/reading.ts";
import type { Project, Thread } from "@moonagentic/protocol";
import { revision } from "./notes.ts";

export const states = {
  get any() {
    return tr("all");
  },
  get open() {
    return readingText("open");
  },
  get idle() {
    return readingText("idleView");
  },
  get waiting() {
    return tr("pending");
  },
  get running() {
    return tr("ongoing");
  },
  get error() {
    return readingText("error");
  },
  get archived() {
    return readingText("archived");
  },
};
type Status = keyof typeof states;
export interface Criteria {
  agent: string;
  branch: string;
  status: Status;
  words: string;
}
export type SavedView = { id: string; name: string; criteria: Criteria };
export const initial: Criteria = { agent: "", branch: "", status: "any", words: "" };
export const prefix = "moonagentic.view.";
export function allowed(threads: Thread[], projects: Project[]) {
  const ids = new Set(projects.filter((p) => !p.locked).map((p) => p.id));
  return threads.filter((t) => ids.has(t.projectId) && !t.bot);
}
export function matches(threads: Thread[], c: Criteria) {
  const words = c.words.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return threads
    .filter(
      (t) =>
        (!c.agent || t.agentId === c.agent) &&
        (!c.branch || t.workspace?.branch === c.branch) &&
        (c.status === "any" ||
          (c.status === "archived"
            ? t.archived
            : !t.archived && (c.status === "open" || t.status === c.status))) &&
        words.every((w) => t.title.toLocaleLowerCase().includes(w)),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
export function savedViews(storage: Storage) {
  const saved: SavedView[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (!k?.startsWith(prefix)) continue;
    try {
      const v: SavedView = JSON.parse(storage.getItem(k)!);
      const c = v.criteria;
      if (
        v.id &&
        k === prefix + v.id &&
        typeof v.name === "string" &&
        v.name.length <= 60 &&
        [c.words, c.branch, c.agent].every((s) => typeof s === "string" && s.length <= 4096) &&
        Object.hasOwn(states, c.status)
      )
        saved.push(v);
    } catch {
      /* Ignore an unreadable local definition. */
    }
  }
  return saved.sort((a, b) => a.name.localeCompare(b.name));
}

// A recipient resolves the fingerprints against its own current catalogue.
// The wire format cannot carry the local title filter, label or any path.
const fingerprint = (salt: string, key: string, value: string) =>
  value ? revision([salt, key, value].join("\n")) : "";
export async function encodeView(c: Criteria) {
  const salt = crypto.randomUUID();
  const agent = await fingerprint(salt, "agent", c.agent);
  const branch = await fingerprint(salt, "branch", c.branch);
  return ["moon-view-1", salt, c.status, agent, branch].join(".");
}
export async function decodeView(code: string, visible: Thread[]): Promise<Criteria> {
  const [v, salt, status, agent, branch, ...rest] = code.trim().split(".");
  if (
    v !== "moon-view-1" ||
    !salt ||
    !/^[a-f0-9-]{36}$/.test(salt) ||
    rest.length ||
    !status ||
    !Object.hasOwn(states, status) ||
    [agent, branch].some((s) => s === undefined || (s && !/^[a-f0-9]{64}$/.test(s)))
  )
    throw new Error(readingText("unknown"));
  const resolve = async (hash: string | undefined, key: string, values: string[]) => {
    if (!hash) return "";
    const candidates = [...new Set(values.filter(Boolean))];
    for (let i = 0; i < candidates.length; i += 64) {
      const rows = candidates.slice(i, i + 64);
      const hashes = await Promise.all(rows.map((s) => fingerprint(salt, key, s)));
      const found = hashes.indexOf(hash);
      if (found >= 0) return rows[found]!;
    }
    throw new Error(readingText("inaccessible"));
  };
  return {
    agent: await resolve(
      agent,
      "agent",
      visible.map((t) => t.agentId),
    ),
    branch: await resolve(
      branch,
      "branch",
      visible.map((t) => t.workspace?.branch ?? ""),
    ),
    status: status as Status,
    words: "",
  };
}
