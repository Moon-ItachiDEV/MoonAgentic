import { tr } from "./i18n/text.ts";
// How agents and threads are described to the user: pure, so it is easy to test.
import type { AgentInfo } from "@moonagentic/protocol";

/** What Connexions says about an agent, from the last time it was started. */
export function agentStatus(agent: AgentInfo): { tone: "ok" | "warn" | "err" | ""; label: string } {
  if (!agent.available) return { tone: "", label: tr("installMissing") };
  const check = agent.check;
  if (!check) return { tone: "", label: tr("unverified") };
  if (check.ok) return { tone: "ok", label: tr("ready") };
  if (check.signInNeeded) return { tone: "warn", label: tr("login") };
  return { tone: "err", label: tr("launchError") };
}
