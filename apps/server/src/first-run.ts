import type { ClientMessage, FirstRunResult } from "@moonagentic/protocol";
import { constants } from "node:fs";
import { access, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agents } from "./agents.ts";
import type { AgentCatalog } from "./catalog.ts";

type Query = Extract<ClientMessage, { type: "first.check" }>;
interface Local {
  project: (id: string) => string | undefined;
  agents: Pick<Agents, "launch">;
  catalog: Pick<AgentCatalog, "discover" | "list">;
}
export async function firstCheck(q: Query, local: Local): Promise<FirstRunResult> {
  if (q.step === "folder" || q.step === "access") {
    const dir = q.projectId && local.project(q.projectId);
    if (!dir) return "no-project";
    if (q.step === "folder") {
      try {
        return (await stat(dir)).isDirectory() ? "ok" : "not-directory";
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
      }
    }
    try {
      await access(dir, constants.R_OK | constants.X_OK);
    } catch {
      return "unreadable";
    }
    try {
      await access(dir, constants.W_OK);
      return "ok";
    } catch {
      return "read-only";
    }
  }
  if (!q.agentId) return "no-agent";
  if (q.step === "agent") {
    // Resolve only the requested command. No child is launched here.
    try {
      local.agents.launch(q.agentId);
      return "ok";
    } catch {
      return "unavailable";
    }
  }
  if (!q.confirmSession) return "consent";
  // As in Connections, discovery never approves a request and never sends a user turn.
  // Give it an empty working directory instead of the selected project.
  let cwd: string | undefined;
  try {
    cwd = await mkdtemp(join(tmpdir(), "moonagentic-check-"));
    await local.catalog.discover(q.agentId, cwd);
    const check = local.catalog.list().find((a) => a.id === q.agentId)?.check;
    return check?.ok ? "ok" : check?.signInNeeded ? "sign-in" : "session-failed";
  } catch {
    return "session-failed";
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}
