import type { ClientMessage } from "@moonagentic/protocol";
import { expect, it } from "vitest";
import { Store } from "../src/store.ts";
import { PublishedArtifacts } from "../src/published-artifacts.ts";
import { missionCriteria } from "../src/hub/mission-criteria.ts";
import { useCleanup } from "./helpers.ts";
const cleanup = useCleanup();
type Request = Extract<ClientMessage, { type: "thread.missionCriteria" }>;
type Edit = NonNullable<Request["change"]>["action"];
function setup() {
  const store = new Store(":memory:");
  cleanup.first(async () => {
    store.close();
  });
  store.addProject({ id: "p", name: "Exigences", path: ".", createdAt: 1 });
  store.addThread({
    id: "t",
    projectId: "p",
    agentId: "demo",
    title: "Mission",
    permissionMode: "supervised",
    status: "idle",
    createdAt: 1,
    updatedAt: 2,
  });
  const host = {
    store,
    published: new PublishedArtifacts(cleanup.dir("moon-criteria-")),
    lockedThread: () => false,
  };
  const client = { send: () => {}, deviceId: "appareil-test" };
  const read = (expected = "empty", action?: Edit) =>
    missionCriteria(host, client, {
      type: "thread.missionCriteria",
      requestId: "req",
      threadId: "t",
      change: action ? { expected, action } : undefined,
    });
  return { host, read, store };
}
it("keeps authors and criteria separate from ten plan edits, reviews only a replaced artifact, and pins earlier decisions", async () => {
  const { host, read, store } = setup();
  const proto = {
    threadId: "t",
    kind: "html" as const,
    title: "Vue",
    name: "vue.html",
    ext: ".html",
    bytes: Buffer.from("<p>v1</p>"),
  };
  const v1 = await host.published.publish(proto);
  const file = v1.artifact.id;
  store.putItem("t", { id: "a", kind: "agent", text: "note signée", at: 3 });
  let result = await read("empty", { type: "add", text: "Mobile" });
  result = await read(result.revision, { type: "add", text: "Documentation" });
  const original = result.criteria;
  for (let i = 0; i < 10; i++) {
    store.updateThread("t", {
      plan: { from: "agent", entries: [{ content: String(i), status: "completed" }] },
    });
    expect((await read()).criteria).toEqual(original);
  }
  store.updateThread("t", { plan: undefined });
  expect((await read()).criteria).toEqual(original);
  expect(original.map((c) => [c.author, c.state])).toEqual(
    Array(2).fill(["Demandeur · appareil appareil", "missing"]),
  );
  const proof = {
    type: "verdict",
    criterion: original[0]!.id,
    kind: "artifact",
    id: file,
    version: "1",
    decision: "accepted",
  } as const;
  result = await read(result.revision, proof);
  const answer = {
    type: "verdict",
    criterion: original[1]!.id,
    kind: "answer",
    id: "a",
    version: result.choices.find((e) => e.kind === "answer")!.version,
    decision: "refused",
  } as const;
  result = await read(result.revision, answer);
  expect(result.criteria.map((c) => c.state)).toEqual(["accepted", "refused"]);
  await host.published.publish({ ...proto, id: file, bytes: Buffer.from("v2") });
  expect((await read()).criteria.map((c) => c.state)).toEqual(["changed", "refused"]);
  expect((await read()).artifacts[0]?.versions?.map((v) => v.n)).toEqual([1, 2]);
  await expect(read(result.revision, proof)).rejects.toThrow("changé");
  result = await read(result.revision, { ...proof, version: "2", decision: "review" });
  expect(result.criteria[0]!.history.map((v) => v.evidence.version)).toEqual(["2", "1"]);
  store.putItem("t", { id: "a", kind: "agent", text: "modifiée", at: 3 });
  expect((await read()).criteria.map((c) => c.state)).toEqual(["review", "changed"]);
  store.removeItemsFrom("t", "a");
  expect((await read()).criteria.map((c) => c.state)).toEqual(["review", "missing"]);
});
it("refuses stale screens, a concurrent lock and evidence from another thread", async () => {
  const { host, read } = setup();
  const state = await read("empty", { type: "add", text: "Preuve" });
  await expect(read("empty", { type: "remove", criterion: state.criteria[0]!.id })).rejects.toThrow(
    "autre appareil",
  );
  await expect(
    read(state.revision, {
      type: "verdict",
      criterion: state.criteria[0]!.id,
      id: "other",
      kind: "answer",
      version: "0",
      decision: "accepted",
    }),
  ).rejects.toThrow("changé");
  let calls = 0;
  host.lockedThread = () => ++calls > 1;
  await expect(
    read(state.revision, { type: "remove", criterion: state.criteria[0]!.id }),
  ).rejects.toThrow("inaccessible");
  host.lockedThread = () => false;
  expect((await read()).criteria).toHaveLength(1);
});
