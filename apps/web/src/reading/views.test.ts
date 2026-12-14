import type { Project, Thread } from "@moonagentic/protocol";
import { expect, it } from "vitest";
import {
  allowed,
  encodeView,
  decodeView,
  initial,
  matches,
  prefix,
  savedViews,
  type Criteria,
} from "./views.ts";
it("reconstructs five live views after restart and never sends titles, branch names, paths, local filters or labels", async () => {
  const projects: Project[] = [
    { id: "p", name: "projet", path: "/home/alice/private", createdAt: 1 },
  ];
  const threads: Thread[] = Array.from({ length: 5 }, (_, i) => ({
    id: String(i),
    projectId: "p",
    agentId: "demo",
    title: "secret " + i,
    permissionMode: "supervised",
    status: "idle",
    workspace: { branch: "feature/secret-" + i, path: "/private/local/" + i },
    createdAt: i,
    updatedAt: i,
  }));
  const data = new Map<string, string>();
  for (const t of threads) {
    const criteria: Criteria = {
      agent: "demo",
      branch: t.workspace!.branch,
      status: "idle",
      words: "secret",
    };
    const code = await encodeView(criteria);
    expect(code).not.toMatch(/secret|feature|home|local|demo|priv/);
    expect(await decodeView(code, threads)).toEqual({ ...criteria, words: "" });
    await expect(
      decodeView(code, allowed(threads, [{ ...projects[0]!, locked: true }])),
    ).rejects.toThrow();
    await expect(decodeView(code + ".other", threads)).rejects.toThrow();
    data.set(prefix + t.id, JSON.stringify({ name: "privé", id: t.id, criteria }));
  }
  const storage: Storage = {
    length: data.size,
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => data.get(k) ?? null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
  };
  const after = savedViews(storage);
  expect(after).toHaveLength(5);
  for (const view of after) {
    const visible = allowed(threads, projects);
    const one = matches(visible, view.criteria);
    expect(one.map((t) => t.id)).toEqual([view.id]);
    one[0]!.status = "waiting";
    expect(matches(visible, view.criteria)).toEqual([]);
    expect(matches(visible, { ...view.criteria, status: "waiting" })).toEqual(one);
    expect(matches(allowed(threads, [{ ...projects[0]!, locked: true }]), initial)).toEqual([]);
  }
});
