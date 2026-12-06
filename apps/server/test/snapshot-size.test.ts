// Audit of 2026-11-25, N7: deduplicating per-thread slash command lists in connection snapshots.
import path from "node:path";
import { packSnapshot, type Snapshot, type Thread, unpackSnapshot } from "@moonagentic/protocol";
import { describe, expect, it } from "vitest";
import { Agents } from "../src/agents.ts";
import { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { TestClient, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

const commands = (agent: string) =>
  Array.from({ length: 25 }, (_, i) => ({
    name: `${agent}-${i}`,
    description: `Ce que fait la commande ${i} : une description d'une ligne comme en donnent les agents`,
  }));

describe("snapshot command deduplication (N7)", () => {
  it("deduplicates command lists over the wire and round-trips empty/invalid indices safely", async () => {
    const dir = cleanup.dir("moonagentic-snapshot-");
    const store = new Store(":memory:");
    store.addProject({ id: "p", name: "p", path: dir, createdAt: 1 });
    store.transaction(() => {
      for (let t = 0; t < 3000; t++) {
        store.addThread({
          id: `fil-${t}`,
          projectId: "p",
          title: `Fil numéro ${t} sur un sujet ou un autre`,
          agentId: "demo",
          status: "idle",
          permissionMode: "full",
          ...(t % 100 === 0 ? {} : { commands: commands(t % 2 ? "claude" : "codex") }),
          ...(t < 2500 ? { archived: true } : {}),
          summary: "Le début de ce que l'agent a dit en dernier, pour les listes de fils.",
          createdAt: t,
          updatedAt: t,
        });
      }
    });
    const hub = new Hub(store, new Agents({ demo: true }), {
      worktreesDir: path.join(dir, "worktrees"),
      homeDir: dir,
      prWatchMs: 0,
    });
    cleanup.first(async () => {
      await hub.close();
      store.close();
    });
    await hub.recovered;
    const client = new TestClient();
    hub.connect(client)();
    const message = client.last("snapshot");
    expect(JSON.stringify(message).length).toBeLessThan(2_000_000);
    expect(message.snapshot.commandLists).toHaveLength(2);
    expect(unpackSnapshot(JSON.parse(JSON.stringify(message.snapshot))).threads).toEqual(
      JSON.parse(JSON.stringify(hub.snapshot().threads)),
    );

    const thread = (id: string, extra: Partial<Thread>) =>
      ({ id, projectId: "p", title: id, agentId: "demo", status: "idle", ...extra }) as Thread;
    const listed = [{ name: "compact", description: "Résume la conversation" }];
    const snapshot = {
      threads: [
        thread("vide", { commands: [] }),
        thread("liste", { commands: listed }),
        thread("rien", {}),
      ],
    } as unknown as Snapshot;
    expect(unpackSnapshot(JSON.parse(JSON.stringify(packSnapshot(snapshot)))).threads).toEqual(
      snapshot.threads,
    );
    const odd = {
      threads: [
        thread("hors", { commandList: 5 }),
        thread("negatif", { commandList: -1 }),
        thread("demi", { commandList: 0.5 }),
        thread("texte", { commandList: 1 }),
      ],
      commandLists: [listed, "pas une liste"],
    } as unknown as Snapshot;
    for (const t of unpackSnapshot(odd).threads) {
      expect(t.commands, t.id).toBeUndefined();
      expect("commandList" in t, t.id).toBe(false);
    }
  });
});
