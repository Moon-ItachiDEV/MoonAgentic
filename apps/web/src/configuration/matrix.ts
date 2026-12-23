import { mcpReaches, type McpServerInfo, type McpTool } from "@moonagentic/protocol";

export type LastProbe = { at: number; tools: McpTool[]; failedAt?: number };
export type Catalog = Record<string, LastProbe>;
export function entitlement(
  server: McpServerInfo,
  project: string,
  agent: string,
  review: boolean,
) {
  const scope = mcpReaches(server, project);
  const listed = !server.agentIds || server.agentIds.includes(agent);
  const role = !review || !!server.allRoles;
  const allowed = server.enabled && scope && listed && role;
  return {
    allowed,
    reason: [
      server.enabled ? "Activé" : "Désactivé",
      !scope
        ? server.projectIds
          ? "projet hors liste"
          : "projet exclu"
        : server.projectIds
          ? "projet inclus"
          : "tous les projets sauf exceptions",
      !listed ? "agent hors liste" : server.agentIds ? "agent choisi" : "tous les agents",
      !review ? "fil ou coordinateur" : role ? "revue comprise" : "revue exclue",
    ].join(" · "),
  };
}
/** A policy decides distribution. A discovery only records a past observation;
 * neither proves that a specific agent actually connected or used an input. */
export function matrixRows(
  before: McpServerInfo,
  after: McpServerInfo,
  projects: { id: string; name: string; locked?: boolean }[],
  agents: { id: string; name: string; available: boolean }[],
) {
  const rows = [];
  for (const p of projects)
    if (!p.locked)
      for (const a of agents)
        for (const review of [false, true]) {
          const prev = entitlement(before, p.id, a.id, review);
          const next = entitlement(after, p.id, a.id, review);
          rows.push({
            project: p.name,
            agent: a.name,
            available: a.available,
            review,
            prev,
            next,
            change: Number(next.allowed) - Number(prev.allowed),
          });
        }
  return rows;
}
