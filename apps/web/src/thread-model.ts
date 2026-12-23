import { appText } from "./i18n/messages/app.ts";
import {
  agentSettingsFor,
  handoffRevision,
  inPlanMode,
  type AgentInfo,
  type ClientMessage,
  type Thread,
} from "@moonagentic/protocol";
import { connection, newId } from "./connection.ts";
import type { Route } from "./v2/ModelChip.tsx";

export type ProposedRoute = { key: string; threadId: string; route: Route };
const listeners = new Set<(data: ProposedRoute) => void>();
export function onHandoff(listener: (data: ProposedRoute) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Picking never changes the recipient. The app owns the confirmation sheet so it
// survives closing a picker and works in either pane.
export function setThreadModel(threadId: string, route: Route) {
  const data = { threadId, route, key: newId() };
  for (const listener of listeners) listener(data);
}

export function useThreadModel(thread: Thread | undefined): (route: Route | undefined) => void {
  return (route) => {
    if (thread && route) setThreadModel(thread.id, route);
  };
}

export function compareRoute(thread: Thread, route: Route, agents: AgentInfo[]) {
  const from = agents.find((a) => a.id === thread.agentId);
  const to = agents.find((a) => a.id === route.agentId);
  const model = route.model ?? (thread.agentId === route.agentId ? thread.model : to?.defaultModel);
  const old = agentSettingsFor(from, thread.model);
  const offered = agentSettingsFor(to, model);
  const now = old.find((s) => s.kind === "effort");
  const next = offered.find((s) => s.kind === "effort");
  const effort = now ? (thread.settings?.[now.id] ?? now.current) : undefined;
  const kept = effort && next?.choices.some((c) => c.id === effort) ? effort : undefined;
  const settings =
    route.settings && Object.keys(route.settings).length
      ? route.settings
      : kept && next
        ? { [next.id]: kept }
        : undefined;
  const planning =
    !!thread.pendingPlan ||
    inPlanMode(old, thread.settings) ||
    (!old.some((s) => s.kind === "mode") &&
      (thread.settings?.mode ?? thread.settings?.["session/set_mode"])?.toLowerCase() === "plan");
  return { from, to, model, effort, settings, planning, offered };
}

export async function confirmHandoff(
  t: Thread,
  to: AgentInfo,
  route: Route,
  planning: boolean,
  consent: boolean,
) {
  const { status, threads, agents } = connection.getState();
  const live = threads.find((x) => x.id === t.id);
  if (
    !live ||
    handoffRevision(t) !== handoffRevision(live) ||
    status !== "open" ||
    live.status === "running" ||
    live.status === "waiting" ||
    live.held ||
    live.queue?.length ||
    !agents.some((a) => a.id === route.agentId && a.name === to.name && a.available)
  )
    throw new Error(appText("threadAgentUnavailableReviewDestination"));
  if (t.agentId !== to.id && !consent) throw new Error(appText("confirmHistoryShouldPassed"));
  const command: Extract<ClientMessage, { type: "thread.handoff" }> = {
    type: "thread.handoff",
    threadId: t.id,
    expected: handoffRevision(t),
    agentId: to.id,
    targetName: to.name,
    planning,
    confirmHistory: consent,
    model: route.model,
    settings: route.settings,
    requestId: newId(),
  };
  return (await connection.ask(command, 90_000)).receipt;
}
