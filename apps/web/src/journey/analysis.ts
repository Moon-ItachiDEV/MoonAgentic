import type { JourneyEvent, JourneyStage } from "@moonagentic/protocol";

// Closed vocabularies also bound what can leave in the diagnostic excerpt.
export const stages = {
  accepted: "pathAccepted",
  duplicate: "pathDuplicate",
  rejected: "pathRejected",
  queued: "pathQueued",
  saved: "pathSaved",
  prompt: "pathPrompt",
  waiting: "pathWaiting",
  resumed: "pathResumed",
  delegate: "pathDelegate",
  delegatedDone: "pathHelperDone",
  delegatedStopped: "pathHelperStopped",
  answer: "pathAnswer",
  done: "pathDone",
  cancelled: "pathCancelled",
  failed: "pathFailed",
  detached: "pathDetached",
  attached: "pathAttached",
  closedThread: "pathClosedThread",
  reopened: "pathReopened",
  sentUser: "pathSentUser",
  receivedUser: "pathReceivedUser",
  shownUser: "pathShownUser",
  sentAnswer: "pathSentAnswer",
  receivedAnswer: "pathReceivedAnswer",
  shownAnswer: "pathShownAnswer",
  cut: "pathCut",
} as const satisfies Record<JourneyStage, string>;
export const localStages = {
  input: "pathInput",
  submit: "pathSubmit",
  socket: "pathSocket",
  notSent: "pathNotSent",
  uncertain: "pathUncertain",
  confirmed: "pathConfirmed",
  disconnected: "pathDisconnected",
  reconnected: "pathReconnected",
  replayed: "pathReplayed",
} as const;
export type OriginEvent = { stage: keyof typeof localStages; ms: number };
export type Observation = JourneyEvent & { noticed: number };
export interface Trace {
  local: OriginEvent[];
  server: Observation[];
}
export function conclusion({ local, server }: Trace) {
  const hops = server.map((s) => s.stage);
  const has = (stage: JourneyStage) => hops.includes(stage);
  const active = (start: JourneyStage, end: JourneyStage) =>
    hops.lastIndexOf(start) > hops.lastIndexOf(end);
  if (local.some((s) => s.stage === "notSent")) return "pathNoSocket";
  if (!has("accepted")) return "pathNoServer";
  if (has("cut")) return "pathTruncated";
  if (has("rejected")) return "pathWasRefused";
  if (has("cancelled")) return "pathWasCancelled";
  if (has("failed")) return "pathAgentFailed";
  if (!has("saved")) return has("queued") ? "pathInQueue" : "pathNoSave";
  if (!has("shownUser") || active("answer", "shownAnswer")) {
    if (active("detached", "attached")) return "pathOffline";
    if (active("closedThread", "reopened")) return "pathNotOpen";
    const first = !has("shownUser");
    if (first ? !has("sentUser") : active("answer", "sentAnswer")) return "pathNoDispatch";
    if (first ? !has("receivedUser") : active("answer", "receivedAnswer")) return "pathNoReceipt";
    return "pathNoDisplay";
  }
  if (has("delegatedStopped")) return "pathHelperUnfinished";
  if (has("delegate") && !has("delegatedDone")) return "pathHelperWorking";
  if (has("done")) return has("answer") ? "pathComplete" : "pathNoText";
  if (active("waiting", "resumed")) return "pathNeedsInput";
  if (!has("prompt")) return "pathNotStarted";
  return has("answer") ? "pathOngoing" : "pathNoReply";
}

export function validTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 600000;
}
export function cleanEvent(event: JourneyEvent): JourneyEvent | undefined {
  if (
    !event ||
    typeof event.stage !== "string" ||
    !Object.hasOwn(stages, event.stage) ||
    !validTime(event.ms)
  )
    return;
  return {
    stage: event.stage,
    ms: event.ms,
    ...(validTime(event.renderMs) ? { renderMs: event.renderMs } : {}),
  };
}
export function excerpt(trace: Trace) {
  const local = trace.local
    .slice(0, 64)
    .filter(
      (e) => typeof e.stage === "string" && Object.hasOwn(localStages, e.stage) && validTime(e.ms),
    )
    .map((e) => ({ stage: e.stage, ms: e.ms }));
  const server = trace.server.slice(0, 64).flatMap((e) => {
    const event = cleanEvent(e);
    return event && validTime(e.noticed) ? [{ ...event, noticed: e.noticed }] : [];
  });
  return JSON.stringify(
    { version: 1, local, server, observation: conclusion({ local, server }) },
    null,
    2,
  );
}
