// How agents and threads are described to the user: pure, so it is easy to test.
import type { AgentInfo } from "@moonagentic/protocol";

/** What Connexions says about an agent, from the last time it was started. */
export function agentStatus(agent: AgentInfo): { tone: "ok" | "warn" | "err" | ""; label: string } {
  if (!agent.available) return { tone: "", label: "Pas installé" };
  const check = agent.check;
  if (!check) return { tone: "", label: "Pas encore vérifié" };
  if (check.ok) return { tone: "ok", label: "Prêt" };
  if (check.signInNeeded) return { tone: "warn", label: "Connexion requise" };
  return { tone: "err", label: "Erreur au démarrage" };
}
