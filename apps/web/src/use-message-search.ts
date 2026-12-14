import { messageSearchState, type SearchHit } from "@moonagentic/protocol";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { connection, newId } from "./connection.ts";

/** Include the session, retry and thread in the request identity. Even A → B → A
 * must wait for the new A before Enter is allowed to jump to a message. */
export function useMessageSearch(query: string, threadId?: string) {
  const online = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().status === "open",
  );
  const [attempt, setAttempt] = useState(0);
  const q = query.trim();
  const state = messageSearchState(q);
  const request = useMemo(
    () => (state === "ready" && online ? { query: q, threadId, attempt } : null),
    [q, threadId, online, state, attempt],
  );
  const [result, setResult] = useState<{
    request: typeof request;
    hits?: SearchHit[];
    indexing?: boolean;
  }>();
  useEffect(() => {
    if (!request) return;
    let alive = true;
    let attempt = 0;
    const run = () => {
      connection
        .ask({
          type: "search",
          requestId: newId(),
          query: request.query,
          ...(request.threadId ? { threadId: request.threadId } : {}),
        })
        .then(
          (reply) => {
            if (!alive) return;
            // The host yields while indexing long histories. Keep showing any
            // usable hits and revisit only this exact query as indexing advances.
            if (reply.indexing && attempt < 10) {
              attempt++;
              if (reply.hits.length) setResult({ request, hits: reply.hits, indexing: true });
              timer = setTimeout(run, Math.min(150 * 2 ** attempt, 2000));
              return;
            }
            setResult({ request, hits: reply.hits, indexing: reply.indexing === true });
          },
          () => {
            if (alive) setResult({ request });
          },
        );
    };
    let timer = setTimeout(run, request.threadId ? 220 : 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [request]);
  const current = result?.request === request ? result : undefined;
  return {
    q,
    online,
    tooLong: state === "long",
    messageQuery: state === "ready",
    pending: !!request && !current,
    failed: !!current && !current.hits,
    hits: current?.hits,
    indexing: current?.indexing,
    retry: () => setAttempt((n) => n + 1),
  };
}
