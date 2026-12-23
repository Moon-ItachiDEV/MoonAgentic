// On a paired screen without Web Push the open app is the only delivery path.
// Keep one pointer per alert while the phone is quiet. Re-evaluate the current
// state and local preferences after *each* asynchronous hop before displaying.
import {
  currentThreadNotice,
  onPhone,
  onComputer,
  quietNow,
  type Notice,
} from "@moonagentic/protocol";
import type { State } from "./state.ts";

type View = Pick<
  State,
  "ready" | "status" | "pairedDevice" | "notifications" | "threads" | "projects" | "bots"
>;
export function localNotices() {
  const held = new Map<string, { notice: Notice; interrupted: boolean }>();
  const hold = (source: Notice, interrupted: boolean) => {
    const notice = source.threadId ? { ...source, title: "", body: "" } : source;
    held.set(source.tag, { notice, interrupted });
  };
  return {
    clear: () => held.clear(),
    interrupted(source: Notice) {
      // Only a thread alert can be reconstructed from a new snapshot.
      if (source.threadId) hold(source, true);
    },
    forget: (tag: string) => held.delete(tag),
    waiting: () => held.size > 0,
    pending(state: View, now: number) {
      if (
        !held.size ||
        !state.ready ||
        state.status !== "open" ||
        (state.pairedDevice && quietNow(state.notifications, now))
      )
        return [];
      const list = [...held.values()];
      held.clear();
      return list
        .filter((entry) => entry.interrupted || state.pairedDevice)
        .map((entry) => entry.notice);
    },
    check(source: Notice, state: View, muted: (id: string) => boolean, now: number) {
      if (!state.ready || state.status !== "open") return;
      const { kind, threadId } = source;
      const { pairedDevice, notifications } = state;
      const permitted = pairedDevice ? onPhone : onComputer;
      if (kind !== "digest" && !permitted(notifications, kind)) return;
      let current = source;
      if (threadId) {
        const thread = state.threads.find((t) => t.id === threadId);
        if (!thread || (!thread.bot && muted(thread.projectId))) return;
        const project = state.projects.find((p) => p.id === thread.projectId);
        if (!project || project.locked || project.archived) return;
        const latest = currentThreadNotice(source, thread, state.bots);
        if (!latest) return;
        current = latest;
      }
      if (pairedDevice && quietNow(notifications, now)) {
        hold(current, false);
        return;
      }
      held.delete(current.tag);
      return current;
    },
  };
}
