import type { PullRequestInfo, Thread } from "@moonagentic/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { connection, newId } from "./connection.ts";
import { prStates } from "./pr-states.ts";
import { isPageHidden, onPageVisibility } from "./visibility.ts";

/** How often GitHub is asked again while an open pull request is on screen. */
const REFRESH_MS = 20_000;

/**
 * The pull request of the thread's branch, as GitHub describes it: asked on opening, after
 * each push (`stamp` changes), then again every few seconds while it is open.
 */
export function usePullRequest(thread: Thread, stamp: unknown) {
  const [pr, setPr] = useState<PullRequestInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const asking = useRef(false);
  const generation = useRef(0);
  const branch = thread.workspace?.base ? thread.workspace.branch : undefined;

  const take = useCallback((reply: { pr?: PullRequestInfo; error?: string }) => {
    setPr(reply.pr ?? null);
    setError(reply.error ?? null);
    if (reply.pr) prStates.learn(reply.pr.url, reply.pr.state);
  }, []);

  /** Set when asked again while an answer is on its way: that answer may already be stale. */
  const again = useRef(false);
  const refresh = useCallback(async () => {
    if (!branch) return;
    const request = generation.current;
    if (asking.current) {
      again.current = true;
      return;
    }
    asking.current = true;
    setLoading(true);
    try {
      do {
        again.current = false;
        const reply = await connection.ask({
          type: "workspace.pr",
          requestId: newId(),
          threadId: thread.id,
        });
        if (generation.current !== request) return;
        if (!again.current) take(reply);
      } while (again.current);
    } catch {
      // no connection right now: what was last known stays, the next round asks again
    } finally {
      if (generation.current === request) {
        asking.current = false;
        setLoading(false);
      }
    }
  }, [branch, thread.id, take]);

  useEffect(() => {
    setPr(null);
    setError(null);
    generation.current++;
    asking.current = false;
    again.current = false;
    setLoading(false);
    return () => {
      generation.current++;
    };
  }, [thread.id, branch]);
  useEffect(() => {
    void refresh();
  }, [refresh, stamp, thread.pr?.checkedHead]);

  const live = pr?.state === "open" || pr?.state === "draft";
  useEffect(() => {
    if (!live) return;
    const again = () => !isPageHidden() && void refresh();
    const timer = setInterval(again, REFRESH_MS);
    const unwatch = onPageVisibility(again);
    return () => {
      clearInterval(timer);
      unwatch();
    };
  }, [live, refresh]);

  const merge = useCallback(async () => {
    if (!pr) return;
    const request = generation.current;
    const reply = await connection.ask({
      type: "workspace.mergePr",
      requestId: newId(),
      threadId: thread.id,
      number: pr.number,
      head: pr.head,
      ...(!pr.checks.some((c) => c.state === "passed") ? { allowUntested: true as const } : {}),
    });
    if (request !== generation.current) return;
    if (reply.error) {
      // What GitHub refused is shown in the box; the state behind it is read again.
      void refresh();
      throw new Error(reply.error);
    }
    generation.current++;
    asking.current = false;
    setLoading(false);
    take(reply);
  }, [pr, thread.id, refresh, take]);

  // The thread can learn of a new push from polling before a slow read finishes.
  const behind =
    thread.pr?.checkedHead && pr?.url === thread.pr.url && pr.head !== thread.pr.checkedHead;
  return { pr: behind ? null : pr, error, loading, refresh, merge };
}
