// Shared lightweight factories and browser-storage stubs for `apps/web/src/*.test.ts`.
import type { AgentInfo, Bot, Item, Project, Snapshot, Thread } from "@moonagentic/protocol";
import { vi } from "vitest";

export const makeThread = (over: Partial<Thread> = {}): Thread => ({
  id: "t1",
  projectId: "p1",
  title: "Fil",
  agentId: "demo",
  status: "idle",
  permissionMode: "supervised",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

export const makeProject = (over: Partial<Project> = {}): Project => ({
  id: "p1",
  name: "Projet",
  path: "/p1",
  createdAt: 1,
  ...over,
});

export const makeAgent = (over: Partial<AgentInfo> = {}): AgentInfo => ({
  id: "demo",
  name: "Agent de démo",
  short: "DM",
  available: true,
  ...over,
});

export const makeBot = (over: Partial<Bot> & { id: string }): Bot => ({
  name: over.id,
  shape: "rond",
  color: "bleu",
  profile: over.id,
  threadId: `t-${over.id}`,
  personality: "",
  accesses: [],
  notify: true,
  createdAt: 1,
  ...over,
});

export const makeSnapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  coordinator: { routes: {} },
  favorites: {},
  requests: [],
  questions: [],
  mcpServers: [],
  agents: [],
  projects: [],
  threads: [],
  quotas: [],
  ...over,
});

export const makeUserItem = (id: string, text = id, at = 1): Item => ({
  id,
  kind: "user",
  text,
  at,
});

export const makeAgentItem = (id: string, text = id, at = 1): Item => ({
  id,
  kind: "agent",
  text,
  at,
});

/** Installs an in-memory `Storage` stub on `localStorage` or `sessionStorage`. */
export function stubStorage(
  kind: "localStorage" | "sessionStorage" = "localStorage",
  initial: Record<string, string> = {},
) {
  const map = new Map(Object.entries(initial));
  const storage = {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
  vi.stubGlobal(kind, storage);
  return map;
}
