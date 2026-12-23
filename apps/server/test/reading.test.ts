import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type ServerMessage, type ReadingTarget } from "@moonagentic/protocol";
import { ClientMessage } from "@moonagentic/protocol/schemas";
import { it, expect, vi } from "vitest";
import { relayReading } from "../src/hub/reading.ts";
import type { DispatchHost } from "../src/hub/dispatch.ts";
import { PublishedArtifacts } from "../src/published-artifacts.ts";
import { initGitRepo, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();
function hostFixture() {
  const dir = cleanup.dir("moonagentic-reading-");
  initGitRepo(dir, { "source.txt": "a\nb\nc\n" });
  const published = new PublishedArtifacts(cleanup.dir("moonagentic-reading-art-"));
  const thread = {
    id: "t",
    projectId: "p",
    workspace: { path: dir, branch: "main", base: "main" },
  };
  const flags = { locked: false, removed: false, text: "réponse" };
  const host = {
    store: { projectOfThread: () => (flags.removed ? undefined : "p") },
    requireThread: () => thread,
    requireLiveThread: () => thread,
    itemOf: () => (flags.text ? { id: "a", kind: "agent", text: flags.text } : undefined),
    locks: { isLocked: () => flags.locked },
    lockedThread: () => flags.locked,
    published,
  } as unknown as DispatchHost;
  const ask = async (msg: Parameters<typeof relayReading>[2]) => {
    const replies: ServerMessage[] = [];
    await relayReading(host, { send: (m) => replies.push(m) }, msg);
    return replies[0]!;
  };
  const share = async (target: ReadingTarget) => {
    const reply = await ask({ type: "reading.share", requestId: "s", threadId: "t", target });
    if (reply.type !== "readingPoints") throw new Error();
    expect(Object.keys(reply.points[0]!).sort()).toEqual(["createdAt", "id", "kind", "until"]);
    return reply.points[0]!.id;
  };
  const get = (id: string) => ask({ type: "reading.resume", requestId: "r", id });
  return { dir, flags, published, get, share, ask };
}
const none = { type: "readingPlace", requestId: "r" };
const target = { kind: "message", itemId: "a", section: 2 } as const;
it("holds only a pointer, never accepts message content, grants or drafts", async () => {
  const schema = { type: "reading.share", requestId: "s", threadId: "t", target };
  expect(ClientMessage.safeParse(schema).success).toBe(true);
  for (const extra of [{ draft: "secret" }, { text: "content" }, { permissionMode: "full" }]) {
    expect(ClientMessage.safeParse({ ...schema, ...extra }).success).toBe(false);
    expect(ClientMessage.safeParse({ ...schema, target: { ...target, ...extra } }).success).toBe(
      false,
    );
  }
  const { get, share, ask, flags } = hostFixture();
  const id = await share(target);
  expect(await get(id)).toMatchObject({ threadId: "t", place: target });
  expect(await hostFixture().get(id)).toEqual(none);
  const until = Date.now() + 600001;
  const spy = vi.spyOn(Date, "now").mockReturnValue(until);
  try {
    expect(await get(id)).toEqual(none);
  } finally {
    spy.mockRestore();
  }
  for (const change of [{ locked: true }, { removed: true }, { text: "autre" }, { text: "" }]) {
    const current = await share(target);
    Object.assign(flags, change);
    expect(await get(current)).toEqual(none);
    Object.assign(flags, { locked: false, removed: false, text: "réponse" });
  }
  expect(await ask({ type: "reading.list", requestId: "l" })).toMatchObject({ points: [] });
});
it("checks actual file contents, position and exact artifact version, including deleted versions", async () => {
  const { dir, get, share, published } = hostFixture();
  const file = { kind: "file", path: "source.txt", line: 2 } as const;
  const id = await share(file);
  expect(await get(id)).toMatchObject({ place: { ...file, text: "a\nb\nc\n" } });
  writeFileSync(path.join(dir, "source.txt"), "autre\nvaleur");
  expect(await get(id)).toEqual(none);
  const proto = {
    threadId: "t",
    kind: "html" as const,
    title: "Vue",
    name: "vue.html",
    ext: ".html",
    bytes: Buffer.from("<p>v1</p>"),
  };
  const v1 = await published.publish(proto);
  const a = { kind: "artifact", artifactId: v1.artifact.id, version: 1 } as const;
  const point = await share(a);
  await published.publish({ ...proto, id: v1.artifact.id, bytes: Buffer.from("<p>v2</p>") });
  expect(await get(point)).toMatchObject({ place: { kind: "artifact", version: 1 } });
  await expect(share({ ...a, version: 100 })).rejects.toThrow();
  rmSync((await published.versionFile("t", a.artifactId, 1))!.file);
  expect(await get(point)).toEqual(none);
});

it("resolves reading.resume points to their projectId for lock enforcement", async () => {
  const { readingProject } = await import("../src/hub/reading.ts");
  const dir = cleanup.dir("moonagentic-reading-lock-");
  initGitRepo(dir, { "source.txt": "hello\n" });
  const published = new PublishedArtifacts(cleanup.dir("moonagentic-reading-lock-art-"));
  const store = { projectOfThread: () => "proj-1" };
  const thread = {
    id: "t1",
    projectId: "proj-1",
    workspace: { path: dir, branch: "main", base: "main" },
  };
  const host = {
    store,
    requireThread: () => thread,
    requireLiveThread: () => thread,
    itemOf: () => ({ id: "a", kind: "agent", text: "secret" }),
    locks: { isLocked: () => false },
    lockedThread: () => false,
    published,
  } as unknown as DispatchHost;
  const replies: ServerMessage[] = [];
  await relayReading(
    host,
    { send: (m) => replies.push(m) },
    { type: "reading.share", requestId: "s", threadId: "t1", target },
  );
  const first = replies[0]!;
  if (first.type !== "readingPoints") throw new Error("expected readingPoints");
  expect(readingProject(host.store, first.points[0]!.id)).toBe("proj-1");
});
