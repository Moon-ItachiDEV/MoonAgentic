import type * as acp from "@agentclientprotocol/sdk";
import {
  type McpServerInfo,
  type McpTool,
  type McpServerInput,
  mcpReaches,
  type Thread,
} from "@moonagentic/protocol";

/** Reserved for MoonAgentic's internal coordinator bridge: user MCP servers cannot take it. */
export const RESERVED_MCP_NAME = "moonagentic";

/** An MCP server as kept on disk, secrets included. */
export interface McpServerRecord extends McpServerInput {
  id: string;
  enabled: boolean;
  /** For every project (no `projectIds`), these ones left out. */
  exceptProjectIds?: string[];
}

const SECRET_ENV = /(?:key|token|secret|pass|pwd|auth|cred|cookie|bearer|private|jwt|session)/i;

/** Handle a connector echoing a private value in its advertised metadata. */
export function publicTools(server: McpServerRecord, tools: McpTool[]): McpTool[] {
  const t = server.transport;
  const secrets = new Set<string>();
  for (const { name, value } of t.type === "stdio" ? t.env : t.headers) {
    const text = value?.trim();
    if (!text) continue;
    // The advertised name can contain the header's value without its scheme.
    const token = /^(?:Bearer|Basic|Token|ApiKey)\s+(\S+)$/i.exec(text)?.[1];
    const secretName = t.type !== "stdio" || SECRET_ENV.test(name);
    if ((secretName && text.length >= 4) || text.length >= 12) secrets.add(text);
    if (token && token.length >= 4) secrets.add(token);
  }
  const sensitive = [...secrets];
  const valid = (s: string) =>
    /^[a-zA-Z0-9_][\w.:-]{0,127}$/.test(s) && !sensitive.some((x) => s.includes(x));
  return tools
    .filter((tool) => valid(tool.name))
    .map((tool) => ({
      name: tool.name,
      ...(tool.inputs ? { inputs: tool.inputs.filter(valid) } : {}),
    }));
}

/** Public metadata only. The transport URL, executable and arguments can
 * contain private paths or parameters and are never needed by the matrix. */
export function mcpInfo(server: McpServerRecord): McpServerInfo {
  const t = server.transport;
  return {
    id: server.id,
    name: server.name,
    enabled: server.enabled,
    transport: t.type,
    target: "••••",
    secretNames: (t.type === "stdio" ? t.env : t.headers).map((s) => s.name),
    ...(server.projectIds ? { projectIds: server.projectIds } : {}),
    ...(server.exceptProjectIds ? { exceptProjectIds: server.exceptProjectIds } : {}),
    ...(server.allRoles ? { allRoles: true } : {}),
    ...(server.agentIds ? { agentIds: server.agentIds } : {}),
  };
}

/**
 * The servers a thread's agent is given: those of its project, and, for a review's reviewer,
 * only those said to be for every role. It reads what others wrote: a server and its secrets
 * go to it when the user says so.
 */
export function mcpServersFor(
  servers: McpServerRecord[],
  thread: Pick<Thread, "projectId" | "role" | "agentId">,
): McpServerRecord[] {
  // A helper does the thread's own work: it gets what the thread gets.
  const checks = thread.role === "reviewer";
  return servers.filter(
    (s) =>
      mcpReaches(s, thread.projectId) &&
      (!s.agentIds || s.agentIds.includes(thread.agentId)) &&
      (!checks || !!s.allRoles),
  );
}

/** The enabled servers in ACP form, leaving out HTTP ones for agents that cannot reach them. */
export function acpMcpServers(
  servers: McpServerRecord[],
  capabilities: acp.McpCapabilities | null | undefined,
): acp.McpServer[] {
  return servers
    .filter((s) => s.enabled)
    .flatMap((s): acp.McpServer[] => {
      const t = s.transport;
      if (t.type === "stdio")
        return [{ name: s.name, command: t.command, args: t.args, env: t.env }];
      if (!capabilities?.http) return [];
      return [{ type: "http", name: s.name, url: t.url, headers: t.headers }];
    });
}
