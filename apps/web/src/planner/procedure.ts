// A template can only describe public actions and ordinal edges. The binding
// (target, paths in the objective, agents, date) never goes into local storage.
export const actions = [
  "Définir le périmètre et les critères de réussite",
  "Vérifier les prérequis et lister les risques",
  "Préparer les changements dans le projet",
  "Exécuter les tests et joindre leurs résultats",
  "Relire les changements et signaler les blocages",
  "Préparer les notes de livraison et le retour arrière",
  "Vérifier les preuves et proposer une décision de livraison",
  "Comparer les performances avant et après",
  "Mettre à jour la documentation",
  "Contrôler l’accessibilité et le parcours mobile",
] as const;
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
      actions[action],
      objective.trim(),
      evidence.trim() && `Preuve demandée · ${evidence.trim()}`,
    ]
      .filter(Boolean)
      .join("\n"),
    ...(after === undefined ? {} : { after }),
    pause,
    ...(roles[i] ? { agentId: roles[i] } : {}),
  }));
}
