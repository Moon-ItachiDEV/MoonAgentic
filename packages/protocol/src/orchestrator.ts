/**
 * A model made to split work and hand it out (« Orchestrator (Neon) »), by its id or its
 * name. It coordinates; it is never the one to do a thread's, a team role's or a review's work.
 */
export const isOrchestrator = (text: string): boolean => /orchestrat/i.test(text);

/** The same, for a model of an agent's list. */
export const isOrchestratorModel = (model: { id: string; name: string }): boolean =>
  isOrchestrator(model.id) || isOrchestrator(model.name);
