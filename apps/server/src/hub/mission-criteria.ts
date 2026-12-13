import { createHash, randomUUID } from "node:crypto";
import type {
  ClientMessage,
  MissionChecklist,
  MissionCriterion,
  MissionEvidence,
  MissionVerdict,
} from "@moonagentic/protocol";
import { listed } from "../published-artifacts.ts";
import type { DispatchHost } from "./dispatch.ts";
import { type Client } from "./helpers.ts";
import { section } from "./mission-notes.ts";

type Host = Pick<DispatchHost, "store" | "published" | "lockedThread">;
type Request = Extract<ClientMessage, { type: "thread.missionCriteria" }>;
export function missionAuthor(client: Client) {
  return client.deviceId
    ? "Demandeur · appareil " + client.deviceId.slice(0, 8)
    : "Demandeur · ordinateur";
}
const key = (e: Pick<MissionEvidence, "kind" | "id">) => e.kind + ":" + e.id;
export async function missionCriteria(
  host: Host,
  client: Client,
  { threadId, change }: Request,
): Promise<MissionChecklist> {
  const { store } = host;
  const thread = store.getThread(threadId);
  if (!thread || host.lockedThread(threadId)) throw new Error("Mission indisponible.");
  const published = await host.published.list(threadId);
  if (host.lockedThread(threadId) || store.projectOfThread(threadId) !== thread.projectId)
    throw new Error("Mission inaccessible.");
  const saved = section<MissionCriterion[]>(store, threadId, "criteria", []);
  let revision = saved.revision;
  const rows = saved.value;
  const refs = new Set(rows.flatMap((r) => r.history.map((h) => key(h.evidence))));
  // Include older proofs already in use even when the chooser has reached its limit.
  published.sort((a, b) => b.versions.at(-1)!.at - a.versions.at(-1)!.at);
  const artifacts = published
    .filter((a, i) => i < 50 || refs.has("artifact:" + a.id))
    .map((a) => listed(a, thread));
  const choices: MissionEvidence[] = artifacts.map((a) => {
    const v = a.versions!.at(-1)!;
    return {
      id: a.id!,
      kind: "artifact",
      label: a.title ?? a.path,
      version: String(v.n),
      at: v.at,
    };
  });
  const latest = store.db
    .prepare(
      `SELECT id FROM items WHERE thread_id=? AND json_valid(data) AND json_extract(data,'$.kind')='agent' ORDER BY seq DESC LIMIT 51`,
    )
    .all(threadId) as { id: string }[];
  const answers = new Set(latest.slice(0, 50).map((r) => r.id));
  for (const ref of refs) if (ref.startsWith("answer:")) answers.add(ref.slice(7));
  for (const id of answers) {
    const item = store.getItem(threadId, id);
    if (item?.kind !== "agent") continue;
    const version = createHash("sha256").update(item.text).digest("hex");
    choices.push({
      id,
      kind: "answer",
      label: item.text.trim().slice(0, 120) || "Réponse",
      at: item.at,
      version,
    });
  }
  const offered = new Map(choices.map((c) => [key(c), c]));
  if (change) {
    const { action, expected } = change;
    const by = missionAuthor(client);
    if (action.type === "add") {
      if (rows.length >= 50) throw new Error("La mission a déjà 50 critères.");
      rows.push({
        id: randomUUID(),
        text: action.text,
        author: by,
        created: Date.now(),
        history: [],
      });
    } else {
      const index = rows.findIndex((r) => r.id === action.criterion);
      if (index < 0) throw new Error("Ce critère n’existe plus.");
      if (action.type === "remove") rows.splice(index, 1);
      else {
        const evidence = offered.get(key(action));
        if (!evidence || evidence.version !== action.version)
          throw new Error("Cette preuve a changé. Vérifie la nouvelle version avant de décider.");
        if (
          evidence.kind === "answer" &&
          (thread.status === "running" || thread.status === "waiting")
        )
          throw new Error("Attends la fin du tour avant de retenir une réponse.");
        const row = rows[index]!;
        const vote: MissionVerdict = { evidence, decision: action.decision, at: Date.now(), by };
        row.history = [vote, ...row.history.slice(0, 29)];
      }
    }
    revision = saved.save(rows, expected);
  }
  const criteria = rows.map((r): MissionChecklist["criteria"][number] => {
    const last = r.history[0];
    const live = last && offered.get(key(last.evidence));
    return {
      ...r,
      state:
        !last || !live
          ? "missing"
          : last.evidence.version !== live.version
            ? "changed"
            : last.decision,
    };
  });
  return {
    revision,
    criteria,
    choices,
    artifacts,
    capped: published.length > 50 || latest.length > 50,
  };
}
