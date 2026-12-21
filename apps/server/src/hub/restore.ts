// Checkpoint step-back (restore) flow and crash-recovery replay for interrupted restores.
import type { ServerMessage, Thread, Workspace } from "@moonagentic/protocol";
import type { Attachments } from "../attachments.ts";
import { protect } from "./restore-preview.ts";
import {
  dropCheckpoints,
  restoreCheckpoint,
  restoreSelectedPaths,
  saveCheckpoint,
} from "../git.ts";
import { describe } from "../session.ts";
import { isRecord, type Store } from "../store.ts";
import { checkpointRef, undoneRef, type PendingRestore } from "./helpers.ts";

export interface RestoreHost {
  readonly store: Store;
  readonly attachments: Attachments;
  requireLiveThread(threadId: string): Thread;
  exclusive<T>(threadId: string, reason: string, work: () => Promise<T>): Promise<T>;
  parkSession(threadId: string): Promise<void>;
  forgetSession(threadId: string): Promise<void>;
  flushText(threadId: string): void;
  dropHeld(threadId: string): void;
  broadcast(message: ServerMessage): void;
  timelineCut(threadId: string): void;
}

export function pendingRestores(store: Store): Record<string, PendingRestore> {
  return store.recordSetting(
    "pendingRestores",
    (r): r is PendingRestore =>
      isRecord(r) && typeof r.itemId === "string" && typeof r.tree === "string",
  );
}

export function setPendingRestore(
  store: Store,
  threadId: string,
  restore: PendingRestore | undefined,
): void {
  const { [threadId]: _done, ...others } = pendingRestores(store);
  store.setSetting("pendingRestores", restore ? { ...others, [threadId]: restore } : others);
}

export async function finishRestore(
  host: RestoreHost,
  threadId: string,
  workspace: Workspace,
  { itemId, tree, checked }: PendingRestore,
  replay = false,
): Promise<void> {
  host.flushText(threadId);
  if (checked) {
    if (!checked.applied) {
      await restoreSelectedPaths(
        workspace.path,
        { ...checked, target: tree },
        checked.workPaths,
        checked.indexPaths,
        replay,
      );
      setPendingRestore(host.store, threadId, {
        itemId,
        tree,
        checked: { ...checked, applied: true },
      });
    }
  } else await restoreCheckpoint(workspace.path, tree);
  // The messages, the thread and the note of the step back change together, or not at all.
  const { removed, thread } = host.store.transaction(() => {
    const removed = host.store.removeItemsFrom(threadId, itemId);
    // Going back to before a move keeps the thread in its project: the move stays told.
    const moved = removed.find((i) => i.kind === "moved");
    if (moved) host.store.putItem(threadId, moved);
    // Going back before a hand-off goes back to the agent of that time, on its defaults.
    const handoff = removed.find((i) => i.kind === "handoff");
    // The agent's plan shown atop the thread was one of the messages gone: the one still
    // there before it takes its place, or none.
    const kept = host.store.getThread(threadId)?.plan;
    const planGone = !!kept?.item && removed.some((i) => i.id === kept.item);
    const before = planGone
      ? host.store.listItems(threadId).findLast((i) => i.kind === "plan")
      : undefined;
    const thread = host.store.updateThread(threadId, {
      ...(planGone
        ? {
            plan:
              before?.kind === "plan" && before.entries.length
                ? {
                    entries: before.entries,
                    from: before.from === "tool" ? ("tool" as const) : ("agent" as const),
                    item: before.id,
                  }
                : undefined,
          }
        : {}),
      status: "idle",
      usage: undefined,
      error: null,
      ...(handoff
        ? {
            agentId: handoff.from,
            model: undefined,
            settings: undefined,
            settingsApplied: undefined,
            canCompact: undefined,
            commands: undefined,
          }
        : {}),
    });
    setPendingRestore(host.store, threadId, undefined);
    return { removed, thread };
  });
  // What waited to be written came after the message gone back to: it goes with the rest,
  // and so does the end of a turn that waited, which would put the thread back as it was.
  host.dropHeld(threadId);
  // The images of the messages taken out go too: the composer got them back to send again.
  host.attachments.remove(
    threadId,
    removed.flatMap((i) => (i.kind === "user" ? (i.images ?? []).map((image) => image.id) : [])),
  );
  host.broadcast({ type: "thread", thread });
  host.timelineCut(threadId);
  // A ref left behind only keeps an old tree alive, so failing here is harmless.
  await dropCheckpoints(
    workspace.path,
    removed.flatMap((i) =>
      // Those from before a move share the move's ref, which stays for the others.
      i.kind === "user" && i.checkpoint && !i.beforeMove ? [checkpointRef(threadId, i.id)] : [],
    ),
  ).catch(() => undefined);
}

/** Finishes the steps back that were under way when the server stopped. */
export async function finishPendingRestores(host: RestoreHost): Promise<void> {
  for (const [threadId, restore] of Object.entries(pendingRestores(host.store))) {
    const workspace = host.store.getThread(threadId)?.workspace;
    if (!workspace) {
      setPendingRestore(host.store, threadId, undefined);
      continue;
    }
    await host
      .exclusive(threadId, "Attends la fin du retour en arrière.", () =>
        finishRestore(host, threadId, workspace, restore, true),
      )
      .catch(() => undefined);
  }
}

/** Steps a thread's workspace and timeline back to a user message's saved checkpoint. */
export async function restoreThread(
  host: RestoreHost,
  threadId: string,
  itemId: string,
  expected?: string,
): Promise<void> {
  const workspace = host.requireLiveThread(threadId).workspace;
  const item = host.store.getItem(threadId, itemId);
  const tree = item?.kind === "user" ? item.checkpoint : undefined;
  if (!workspace || !tree) throw new Error("Ce message n'a pas de point de retour.");
  await host.exclusive(threadId, "Attends la fin du retour en arrière.", async () => {
    // The agent stops first, so nothing it started holds a file about to change (Windows),
    // while keeping its saved session if the preview turns out to be stale.
    await host.parkSession(threadId);
    // What the step back takes away is kept first: the last turn's files and those put
    // there by hand since are in no message's checkpoint. Without it, no step back.
    const pending: PendingRestore = { itemId, tree };
    try {
      if (expected !== undefined) {
        const { work, index, nextIndex, files, bytes } = await protect(
          host,
          threadId,
          workspace,
          { kind: "turn", itemId },
          expected,
        );
        pending.checked = {
          work,
          bytes,
          index,
          nextIndex,
          workPaths: files.filter((f) => f.current !== f.proposed).map((f) => f.path),
          indexPaths: files.filter((f) => f.staged !== f.nextIndex).map((f) => f.path),
        };
      } else await saveCheckpoint(workspace.path, undoneRef(threadId, Date.now()));
    } catch (error) {
      throw new Error(
        `Retour en arrière annulé : les fichiers actuels n'ont pas pu être gardés d'abord (${describe(error)}).`,
      );
    }
    await host.forgetSession(threadId);
    // Files and messages go back together: written down first, a step back that a stop
    // cuts in half is finished when the server starts again.
    setPendingRestore(host.store, threadId, pending);
    try {
      await finishRestore(host, threadId, workspace, pending);
    } catch (error) {
      // A failure the user sees is theirs to retry: it is not replayed at the next start.
      setPendingRestore(host.store, threadId, undefined);
      throw error;
    }
  });
}
