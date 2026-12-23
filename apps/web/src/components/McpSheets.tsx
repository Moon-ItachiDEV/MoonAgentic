import { settingsText } from "../i18n/messages/settings.ts";
import { tr } from "../i18n/text.ts";
import { stamp } from "../i18n/locale.ts";
import { Matrix } from "../configuration/Matrix.tsx";
import type { Catalog, LastProbe } from "../configuration/matrix.ts";
import {
  mcpPolicyKey,
  type AgentInfo,
  type McpServerInfo,
  type McpTool,
  type Project,
} from "@moonagentic/protocol";
import { useEffect, useRef, useState } from "react";
import { connection, newId } from "../connection.ts";
import { mcpServerInput } from "../mcp-input.ts";
import { type McpScope, mcpScopeLabel, scopeOf } from "../mcp-scope.ts";
import { I } from "../v2/I.tsx";
import { Sheet } from "../v2/Sheet.tsx";
import { type Confirmation, ConfirmDialog } from "./ConfirmDialog.tsx";

/** Who gets a server: every project or some of them, and a review's reviewers too or not. */
function ScopeRows({
  scope,
  projects,
  onChange,
}: {
  scope: McpScope;
  projects: Project[];
  onChange: (scope: McpScope) => void;
}) {
  const [open, setOpen] = useState(false);
  // Every project but some: those are ticked, so that one more is left out or let back in.
  const picked = new Set(
    scope.projectIds ??
      (scope.exceptProjectIds?.length
        ? projects.map((p) => p.id).filter((id) => !scope.exceptProjectIds?.includes(id))
        : []),
  );
  const { exceptProjectIds: _except, ...listed } = scope;
  return (
    <>
      <div className="ins">
        <button
          type="button"
          className="it"
          aria-expanded={open}
          aria-label={settingsText(
            "projects",
            mcpScopeLabel({ ...scope, allRoles: false }, projects),
          )}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="tx">{tr("projects")}</span>
          <span className="rt">
            {mcpScopeLabel({ ...scope, allRoles: false }, projects)}
            <I n={open ? "down" : "right"} s={15} />
          </span>
        </button>
        {open && (
          <>
            <button
              type="button"
              className="it fva"
              aria-pressed={scope.projectIds === null && !scope.exceptProjectIds?.length}
              onClick={() => onChange({ ...listed, projectIds: null })}
            >
              <span className="tx">{tr("allProjects")}</span>
              <span className="fvc">
                <I n="check" s={14} />
              </span>
            </button>
            {projects.map((p) => (
              <button
                key={p.id}
                type="button"
                className="it fva"
                aria-pressed={picked.has(p.id)}
                onClick={() =>
                  onChange({
                    ...listed,
                    projectIds: projects
                      .map((o) => o.id)
                      .filter((id) => (id === p.id ? !picked.has(id) : picked.has(id))),
                  })
                }
              >
                <span className="tx">{p.name}</span>
                <span className="fvc">
                  <I n="check" s={14} />
                </span>
              </button>
            ))}
          </>
        )}
        <div className="it ro">
          <span className="tx">
            {settingsText("reviewersToo")}
            <small>{settingsText("reviewersJudgeReview")}</small>
          </span>
          <button
            type="button"
            className="tog"
            role="switch"
            aria-checked={scope.allRoles}
            aria-label={settingsText("alsoReviewersJudgeReview")}
            onClick={() => onChange({ ...scope, allRoles: !scope.allRoles })}
          />
        </div>
      </div>
    </>
  );
}

/**
 * Which agents get a server, one switch each: `null` for every agent, the list once the user
 * leaves one out. An agent added later gets the servers that are for every agent.
 */
function AgentRows({
  agentIds,
  agents,
  onChange,
}: {
  agentIds: string[] | null;
  agents: AgentInfo[];
  onChange: (agentIds: string[] | null) => void;
}) {
  if (!agents.length) return null;
  const on = (id: string) => !agentIds || agentIds.includes(id);
  return (
    <>
      <div className="gl2">{tr("agents")}</div>
      <div className="ins">
        {agents.map((a) => (
          <div key={a.id} className="it ro">
            <span className="tx">{a.name}</span>
            <button
              type="button"
              className="tog"
              role="switch"
              aria-checked={on(a.id)}
              aria-label={settingsText("give", a.name)}
              onClick={() => {
                const next = agents
                  .map((o) => o.id)
                  .filter((id) => (id === a.id ? !on(id) : on(id)));
                onChange(next.length === agents.length ? null : next);
              }}
            />
          </div>
        ))}
      </div>
    </>
  );
}

/** Expanding only reads the last result; an active check needs a separate gesture. */
function ToolRows({
  server,
  seen,
  remember,
}: {
  server: McpServerInfo;
  seen?: LastProbe;
  remember: (probe: LastProbe) => void;
}) {
  const [open, setOpen] = useState(false);
  const [tools, setTools] = useState<McpTool[]>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // Each reading counts: one that answers after the server changed is not shown for it.
  const asked = useRef(0);
  useEffect(() => {
    asked.current += 1;
    setOpen(false);
    setTools(seen?.at ? seen.tools : undefined);
    setError(undefined);
    setBusy(false);
  }, [server.id, server.target]);
  const load = () => {
    const mine = ++asked.current;
    const still = () => mine === asked.current;
    setBusy(true);
    setError(undefined);
    connection
      .ask({ type: "mcp.tools", requestId: newId(), id: server.id })
      .then((reply) => {
        if (still()) {
          setTools(reply.tools);
          remember({ at: Date.now(), tools: reply.tools });
        }
      })
      .catch(() => {
        if (still()) {
          setError(settingsText("connectionNotConfirmed"));
          remember({ ...seen, at: seen?.at ?? 0, tools: seen?.tools ?? [], failedAt: Date.now() });
        }
      })
      .finally(() => still() && setBusy(false));
  };
  return (
    <>
      <button
        type="button"
        className="it"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <span className="tx">{settingsText("tools")}</span>
        <span className="rt">
          {busy ? (
            <span className="mst">
              <span className="t2-spin" />
              {settingsText("reading")}
            </span>
          ) : error ? (
            <span className="mer">{settingsText("error")}</span>
          ) : (
            (tools?.length ?? "")
          )}
          <I n={open ? "down" : "right"} s={15} />
        </span>
      </button>
      {open && (
        <div className="it ro">
          <span className="tx">
            <small>
              {settingsText(
                "checkStartsCommandContactsService",
                seen?.at
                  ? settingsText("lastReading") + stamp(seen.at) + ". "
                  : settingsText("unknownConnection"),
              )}
            </small>
          </span>
          <button type="button" className="b2 soft press" disabled={busy} onClick={load}>
            {settingsText("checkNow")}
          </button>
        </div>
      )}
      {open && error && (
        <div className="it ro">
          <span className="tx">
            <small className="erx">{error}</small>
          </span>
          <button type="button" className="b2 soft press" onClick={load} disabled={busy}>
            {tr("retry")}
          </button>
        </div>
      )}
      {open && tools && (
        <div className="chips wrap mtl" aria-label={settingsText("tools2", server.name)}>
          {tools.length ? (
            tools.map((t) => (
              <span key={t.name} className="ppill mono" title={t.description}>
                {t.name}
              </span>
            ))
          ) : (
            <span className="ppill">{settingsText("noTools")}</span>
          )}
        </div>
      )}
    </>
  );
}

/** One MCP server: on or off, what starts it, who gets it, and the way to remove it. */
export function McpServerSheet(props: {
  server: McpServerInfo | undefined;
  catalog: Catalog;
  remember: (id: string, probe: LastProbe) => void;
  projects: Project[];
  agents: AgentInfo[];
  onClose: () => void;
}) {
  const { server } = props;
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [preview, setPreview] = useState(false),
    [saving, setSaving] = useState(false);
  const [undo, setUndo] = useState<{ before: McpServerInfo; expected: string }>();
  const [problem, setProblem] = useState("");
  // No scope update is sent while editing the two axes.
  const [asked, setAsked] = useState<McpScope>();
  const [askedAgents, setAskedAgents] = useState<string[] | null>();
  const key = server ? mcpPolicyKey(server) : "";
  useEffect(() => {
    setAsked(undefined);
    setAskedAgents(undefined);
    setPreview(false);
    setProblem("");
  }, [key]);
  useEffect(() => {
    setUndo(undefined);
  }, [server?.id]);
  const draft: McpServerInfo | undefined = server && {
    ...server,
    ...(asked
      ? {
          projectIds: asked.projectIds ?? undefined,
          exceptProjectIds: asked.exceptProjectIds,
          allRoles: asked.allRoles,
        }
      : {}),
    ...(askedAgents !== undefined ? { agentIds: askedAgents ?? undefined } : {}),
  };
  const changed = !!draft && key !== mcpPolicyKey(draft);
  async function apply() {
    if (!server || !draft || saving || !changed) return;
    setSaving(true);
    setProblem("");
    try {
      await connection.ask({
        type: "mcp.applyScope",
        requestId: newId(),
        id: server.id,
        expected: key,
        ...scopeOf(draft),
        agentIds: draft.agentIds ?? null,
      });
      setUndo({ before: server, expected: mcpPolicyKey(draft) });
      setPreview(false);
      setAsked(undefined);
      setAskedAgents(undefined);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <Sheet open={!!server} onClose={props.onClose} title={server?.name ?? ""}>
        {server && (
          <div className="sbody">
            <div className="ins">
              <div className="it ro">
                <span className="tx">{tr("active")}</span>
                <button
                  className="tog"
                  role="switch"
                  aria-checked={server.enabled}
                  aria-label={settingsText("turn", server.name)}
                  onClick={() =>
                    connection.send({
                      type: "mcp.setEnabled",
                      id: server.id,
                      enabled: !server.enabled,
                    })
                  }
                />
              </div>
              <div className="it ro">
                <span className="tx">
                  {server.transport === "http" ? settingsText("address") : settingsText("command")}
                </span>
                <span className="rt mcv">
                  <span className="mono">
                    {server.transport === "http"
                      ? settingsText("httpAddressHidden")
                      : settingsText("stdioArgumentsHidden")}
                  </span>
                </span>
              </div>
              {server.secretNames.length > 0 && (
                <div className="it ro">
                  <span className="tx">Secrets</span>
                  <span className="rt mcv">
                    <span className="mono" title={server.secretNames.join(", ")}>
                      {server.secretNames.join(", ")}
                    </span>
                  </span>
                </div>
              )}
              {server.enabled && (
                <ToolRows
                  server={server}
                  seen={props.catalog[server.id]}
                  remember={(row) => props.remember(server.id, row)}
                />
              )}
            </div>
            <ScopeRows
              scope={asked ?? scopeOf(server)}
              projects={props.projects}
              onChange={setAsked}
            />
            <AgentRows
              agents={props.agents}
              agentIds={askedAgents !== undefined ? askedAgents : (server.agentIds ?? null)}
              onChange={setAskedAgents}
            />
            <div className="ins">
              <button type="button" className="it acc" onClick={() => setPreview(true)}>
                <span className="tx">
                  {changed ? settingsText("previewScope") : settingsText("viewMatrix")}
                  {changed && <small>{settingsText("pendingChanges")}</small>}
                </span>
              </button>
              {changed && (
                <button
                  type="button"
                  className="it"
                  onClick={() => {
                    setAsked(undefined);
                    setAskedAgents(undefined);
                  }}
                >
                  {settingsText("discardChanges")}
                </button>
              )}
              {!changed && undo?.expected === key && (
                <button
                  type="button"
                  className="it"
                  onClick={() => {
                    setAsked(scopeOf(undo.before));
                    setAskedAgents(undo.before.agentIds ?? null);
                    setPreview(true);
                  }}
                >
                  {settingsText("prepareRollback")}
                </button>
              )}
            </div>
            {preview && (
              <Matrix
                servers={[server]}
                projects={props.projects}
                agents={props.agents}
                draft={changed ? draft : undefined}
                catalog={props.catalog}
                onClose={() => setPreview(false)}
                apply={changed ? apply : undefined}
                busy={saving}
                error={problem}
              />
            )}
            <div className="ins">
              <button
                className="it dng"
                onClick={() =>
                  setConfirm({
                    title: settingsText("remove", server.name),
                    text: server.secretNames.length ? settingsText("secretsErased") : "",
                    action: tr("remove"),
                    run: () => {
                      if (!connection.send({ type: "mcp.remove", id: server.id })) {
                        throw new Error(tr("noConnection"));
                      }
                      props.onClose();
                    },
                  })
                }
              >
                <span className="tx">{settingsText("removeServer")}</span>
              </button>
            </div>
          </div>
        )}
      </Sheet>
      {confirm && <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />}
    </>
  );
}

/** « Ajouter un serveur »: a command or an address, its secrets, and who gets it. */
export function McpAddSheet(props: {
  open: boolean;
  projects: Project[];
  agents: AgentInfo[];
  onClose: () => void;
}) {
  const [agentIds, setAgentIds] = useState<string[] | null>(null);
  const [kind, setKind] = useState<"cmd" | "url">("cmd");
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [secrets, setSecrets] = useState("");
  const [scope, setScope] = useState<McpScope>({ projectIds: null, allRoles: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // An address typed under « Commande » is an address all the same.
  const http = kind === "url" || /^https?:\/\//i.test(target.trim());
  useEffect(() => {
    if (props.open) setError(null);
  }, [props.open]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (http && !/^https?:\/\//i.test(target.trim())) {
        throw new Error(settingsText("addressNotValid"));
      }
      await connection.request({
        type: "mcp.add",
        requestId: newId(),
        server: {
          ...mcpServerInput(name.trim(), target, secrets),
          ...(scope.projectIds ? { projectIds: scope.projectIds } : {}),
          ...(scope.allRoles ? { allRoles: true } : {}),
          ...(agentIds ? { agentIds } : {}),
        },
      });
      setAgentIds(null);
      setName("");
      setTarget("");
      setSecrets("");
      setScope({ projectIds: null, allRoles: false });
      props.onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={props.open} onClose={props.onClose} title={tr("addServer")}>
      <form className="sbody" onSubmit={submit}>
        <div className="seg" role="radiogroup" aria-label={settingsText("serverType")}>
          <button
            type="button"
            role="radio"
            aria-checked={!http}
            aria-pressed={!http}
            onClick={() => setKind("cmd")}
          >
            <I n="code" s={16} />
            {settingsText("command")}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={http}
            aria-pressed={http}
            onClick={() => setKind("url")}
          >
            <I n="wifi" s={16} />
            URL
          </button>
        </div>
        <div className="ins">
          <label className="it ro npf">
            <input
              aria-label={settingsText("name")}
              placeholder={settingsText("name")}
              autoComplete="off"
              spellCheck={false}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="sep" />
          <label className="it ro npf">
            <input
              className="mono"
              aria-label={http ? settingsText("address") : settingsText("command")}
              placeholder={http ? "https://…/mcp" : "npx -y @modelcontextprotocol/server-github"}
              autoComplete="off"
              spellCheck={false}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            />
          </label>
        </div>
        <div className="gl2">Secrets</div>
        <textarea
          className="rni mono mcps"
          rows={3}
          spellCheck={false}
          autoComplete="off"
          aria-label={
            http
              ? settingsText("secretHeadersOnePerLine")
              : settingsText("secretVariablesOnePerLine")
          }
          placeholder={http ? "Authorization: Bearer …" : "GITHUB_TOKEN=…"}
          value={secrets}
          onChange={(e) => setSecrets(e.target.value)}
        />
        <ScopeRows scope={scope} projects={props.projects} onChange={setScope} />
        <AgentRows agents={props.agents} agentIds={agentIds} onChange={setAgentIds} />
        {error && (
          <p className="pcw t-err" role="alert">
            {error}
          </p>
        )}
        <div className="mga">
          <button
            type="submit"
            className="b2 ink press"
            disabled={busy || !name.trim() || !target.trim()}
          >
            {tr("add")}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
