import { createHash, randomUUID } from "node:crypto";
import type {
  ClientMessage,
  ReadingPlace,
  ReadingPoint,
  ReadingTarget,
} from "@moonagentic/protocol";
import { listed } from "../published-artifacts.ts";
import { readWorktreeFile } from "../workspace.ts";
import type { DispatchHost } from "./dispatch.ts";
import type { Client } from "./helpers.ts";

type Request = Extract<
  ClientMessage,
  { type: "reading.share" | "reading.list" | "reading.resume" }
>;
type Held = {
  point: ReadingPoint;
  threadId: string;
  projectId: string;
  target: ReadingTarget;
  revision: string;
};
const ttl = 10 * 60 * 1000;
const points = new WeakMap<DispatchHost["store"], Map<string, Held>>();
const stamp = (s: string) => createHash("sha256").update(s).digest("hex");
function visible(host: DispatchHost, threadId: string, projectId: string) {
  return (
    !host.locks.isLocked(projectId) &&
    !host.lockedThread(threadId) &&
    host.store.projectOfThread(threadId) === projectId
  );
}

/** Resolve through the same sources as a normal read. Never substitute the
 * newest artifact when a selected revision has been evicted. */
async function resolve(
  host: DispatchHost,
  id: string,
  at: ReadingTarget,
): Promise<{ place: ReadingPlace; revision: string } | undefined> {
  switch (at.kind) {
    case "message": {
      const item = host.itemOf(id, at.itemId);
      if (item?.kind !== "agent" && item?.kind !== "user") return;
      return {
        place: {
          kind: "message",
          itemId: item.id,
          ...(at.section !== undefined ? { section: at.section } : {}),
        },
        revision: stamp(item.text),
      };
    }
    case "file": {
      const { text } = await readWorktreeFile(host.requireLiveThread(id).workspace, at.path);
      if (text === undefined || at.line > text.split("\n", at.line).length) return;
      return { place: { ...at, text }, revision: stamp(text) };
    }
    case "artifact": {
      const found = await host.published.versionFile(id, at.artifactId, at.version);
      if (!found || found.version.n !== at.version) return;
      const artifact = listed(found.artifact, host.requireThread(id));
      return {
        place: { kind: "artifact", artifact, version: found.version.n },
        revision: stamp(
          JSON.stringify([
            found.version.n,
            found.version.at,
            found.version.name,
            found.version.size,
          ]),
        ),
      };
    }
  }
}

/** Short-lived, per-host pointers. Reading one always requires a fresh
 * authenticated app connection. No content or URLs are kept in the list. */
export function readingProject(store: DispatchHost["store"], id: string): string | undefined {
  return points.get(store)?.get(id)?.projectId;
}

export async function relayReading(host: DispatchHost, client: Client, msg: Request) {
  const active = points.get(host.store) ?? new Map<string, Held>();
  points.set(host.store, active);
  const { requestId } = msg;
  const available = (h: Held) =>
    h.point.until > Date.now() && visible(host, h.threadId, h.projectId);
  for (const [id, h] of active) if (!available(h)) active.delete(id);
  if (msg.type === "reading.list") {
    client.send({
      type: "readingPoints",
      requestId,
      points: [...active.values()].reverse().map((h) => h.point),
    });
    return;
  }
  if (msg.type === "reading.share") {
    const { threadId, target } = msg;
    const projectId = host.requireThread(threadId).projectId;
    const fresh = visible(host, threadId, projectId)
      ? await resolve(host, threadId, target).catch(() => undefined)
      : undefined;
    if (!fresh || !visible(host, threadId, projectId))
      throw new Error("Cette lecture n’est plus disponible.");
    const createdAt = Date.now();
    const point = { id: randomUUID(), createdAt, until: createdAt + ttl, kind: target.kind };
    for (const [id, h] of active)
      if (h.threadId === threadId && JSON.stringify(h.target) === JSON.stringify(target))
        active.delete(id);
    active.set(point.id, { point, threadId, projectId, target, revision: fresh.revision });
    if (active.size > 20) active.delete(active.keys().next().value!);
    client.send({ type: "readingPoints", requestId, points: [point] });
    return;
  }
  const held = active.get(msg.id);
  if (held) {
    const fresh = await resolve(host, held.threadId, held.target).catch(() => undefined);
    if (fresh && fresh.revision === held.revision && available(held) && active.has(msg.id)) {
      client.send({ type: "readingPlace", requestId, threadId: held.threadId, place: fresh.place });
      return;
    }
    active.delete(msg.id);
  }
  client.send({ type: "readingPlace", requestId });
}
