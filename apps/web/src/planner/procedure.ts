import { proceduresText } from "../i18n/messages/procedures.ts";
// A template can only describe public actions and ordinal edges. The binding
// (target, paths in the objective, agents, date) never goes into local storage.
export const actions = [
  () => proceduresText("actionScope"),
  () => proceduresText("actionRisks"),
  () => proceduresText("actionChanges"),
  () => proceduresText("actionTests"),
  () => proceduresText("actionReview"),
  () => proceduresText("actionNotes"),
  () => proceduresText("actionDecision"),
  () => proceduresText("actionSpeed"),
  () => proceduresText("actionDocs"),
  () => proceduresText("actionMobile"),
];
export type Phase = { action: number; after?: number; pause: boolean };
export const delivery: Phase[] = Array.from({ length: 7 }, (_, i) => ({
  action: i,
  ...(i ? { after: i - 1 } : {}),
  pause: i === 2 || i === 6,
}));
export function template(input: unknown): Phase[] | undefined {
  if (!Array.isArray(input) || !input.length || input.length > 30) return;
  const safe: Phase[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") return;
    const { action, pause, after } = raw;
    if (!Number.isInteger(action) || !actions[action] || typeof pause !== "boolean") return;
    if (after !== undefined && (!Number.isInteger(after) || after < 0 || after >= safe.length))
      return;
    safe.push({ action, pause, ...(after === undefined ? {} : { after }) });
  }
  return safe;
}
export function bindPlan(
  phases: Phase[],
  objective: string,
  roles: Record<number, string>,
  evidence: string,
) {
  return phases.map(({ action, after, pause }, i) => ({
    text: [
      actions[action]!(),
      objective.trim(),
      evidence.trim() && proceduresText("requestedEvidence", evidence.trim()),
    ]
      .filter(Boolean)
      .join("\n"),
    ...(after === undefined ? {} : { after }),
    pause,
    ...(roles[i] ? { agentId: roles[i] } : {}),
  }));
}
