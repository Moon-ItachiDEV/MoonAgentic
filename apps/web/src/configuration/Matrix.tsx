import { profilesText } from "../i18n/messages/profiles.ts";
import { tr } from "../i18n/text.ts";
import { stamp } from "../i18n/locale.ts";
import type { AgentInfo, McpServerInfo, Project } from "@moonagentic/protocol";
import { useState, useMemo } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { matrixRows, type Catalog } from "./matrix.ts";

export function Matrix({
  servers,
  projects,
  agents,
  catalog,
  draft,
  onClose,
  apply,
  busy,
  error,
}: {
  servers: McpServerInfo[];
  projects: Project[];
  agents: AgentInfo[];
  catalog: Catalog;
  draft?: McpServerInfo;
  onClose: () => void;
  apply?: () => void;
  busy?: boolean;
  error?: string;
}) {
  const [id, choose] = useState(servers[0]?.id),
    [q, search] = useState(""),
    [changesOnly, filter] = useState(!!draft),
    [count, more] = useState(50);
  const server = servers.find((s) => s.id === id);
  const rows = useMemo(
    () => (server ? matrixRows(server, draft ?? server, projects, agents) : []),
    [server, draft, projects, agents],
  );
  const seen = server ? catalog[server.id] : undefined;
  const found = rows.filter(
    (row) =>
      (!changesOnly || !!row.change) &&
      (row.project + " " + row.agent).toLowerCase().includes(q.trim().toLowerCase()),
  );
  const when = (at: number) => stamp(at);
  return (
    <Sheet
      open
      tall
      onClose={onClose}
      title={tr("mcpAccess")}
      sub={
        draft
          ? profilesText("beforeAfterChange")
          : profilesText("viewedWithoutAnyExternalConnection")
      }
    >
      <div className="detail-page">
        {servers.length > 1 && (
          <label>
            {profilesText("connector")}
            <select value={id} onChange={(e) => choose(e.target.value)}>
              {servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {server ? (
          <>
            <h3>
              {server.name} · {server.transport.toUpperCase()}
            </h3>
            <p>{profilesText("currentConnectionUnknownScopeShows")}</p>
            {server.transport === "http" && (
              <p>{profilesText("whetherReceivedAlsoDependsAgents")}</p>
            )}
            <p>
              {profilesText(
                "connectionInputs",
                server.secretNames.length
                  ? server.secretNames.map((k) => k + " = ••••").join(", ")
                  : profilesText("noDeclaredSecret"),
              )}
            </p>
            {seen?.failedAt && <p>{profilesText("checkFailed", when(seen.failedAt))}</p>}
            {seen?.at ? (
              <details className="detail-card" open>
                <summary>
                  {profilesText("latestListTools", seen.tools.length, when(seen.at))}
                </summary>
                {seen.tools.map((tool, i) => (
                  <p key={i}>
                    <strong>{tool.name}</strong> ·{" "}
                    {tool.inputs?.length
                      ? profilesText("announcedFields") + tool.inputs.join(", ")
                      : profilesText("inputsNotSpecified")}
                  </p>
                ))}
                <small>{profilesText("sameDistributionRuleAppliesAll")}</small>
              </details>
            ) : (
              <p>{profilesText("unknownToolsActiveCheckRun")}</p>
            )}
            {draft && (
              <>
                <h4>
                  {profilesText(
                    "accessesAddedRemoved",
                    rows.filter((r) => r.change > 0).length,
                    rows.filter((r) => r.change < 0).length,
                  )}
                </h4>
                <p>{profilesText("goBackPreviousScopeUse")}</p>
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={changesOnly}
                    onChange={(e) => filter(e.target.checked)}
                  />
                  {profilesText("changesOnly")}
                </label>
              </>
            )}
            <label>
              {profilesText("projectAgent")}
              <input type="search" value={q} onChange={(e) => search(e.target.value)} />
            </label>
            <small>{profilesText("rowsThreadsReviews", found.length)}</small>
            {found.slice(0, count).map((row, i) => (
              <details className="detail-card" key={i}>
                <summary>
                  {row.project} × {row.agent} ·{" "}
                  {row.review ? profilesText("review") : profilesText("thread")} ·{" "}
                  {row.change > 0
                    ? profilesText("gains")
                    : row.change < 0
                      ? profilesText("loses")
                      : row.next.allowed
                        ? profilesText("planned")
                        : profilesText("excludedRow")}
                </summary>
                {draft && <p>{profilesText("before", row.prev.reason)}</p>}
                <p>
                  {draft ? profilesText("after") : ""}
                  {row.next.reason}
                </p>
                {!row.available && <p>{profilesText("agentUnavailableMachine")}</p>}
              </details>
            ))}
            {found.length > count && (
              <button type="button" className="b2 soft press" onClick={() => more(count + 50)}>
                {tr("showRest")}
              </button>
            )}
          </>
        ) : (
          <p>{profilesText("connectorUnavailable")}</p>
        )}
        {error && <p role="alert">{error}</p>}
        {apply && server && (
          <button type="button" className="b2 ink press" disabled={busy} onClick={apply}>
            {profilesText("applyScope")}
          </button>
        )}
        <button type="button" className="b2 soft press" disabled={busy} onClick={onClose}>
          {tr("back")}
        </button>
      </div>
    </Sheet>
  );
}
