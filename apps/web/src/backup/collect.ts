import { MAX_PAGE_ITEMS } from "@moonagentic/protocol";
import { connection, newId } from "../connection.ts";
import { buildArchiveFiles } from "../data-export.ts";
/** The Markdown export and the portable backup must enforce the same visibility rules. */
export function collect(
  shouldStop: () => boolean,
  onProgress: (done: number, total: number) => void,
) {
  const state = connection.getState();
  const isAllowed = (thread: { id: string; projectId: string }) => {
    const live = connection.getState();
    if (live.projects.some((p) => p.id === thread.projectId && p.locked)) return false;
    return live.threads.some((t) => t.id === thread.id);
  };
  return buildArchiveFiles({
    threads: state.threads,
    projects: state.projects,
    agents: state.agents,
    bots: state.bots,
    shouldStop,
    isAllowed,
    page: async (threadId, before) => {
      const page = await connection.ask({
        type: "thread.page",
        requestId: newId(),
        threadId,
        before,
        size: MAX_PAGE_ITEMS,
        apart: true,
      });
      return { items: page.items, first: page.first, earlier: page.earlier };
    },
    onProgress,
  });
}
