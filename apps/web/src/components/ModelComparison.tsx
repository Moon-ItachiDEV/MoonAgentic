import { ROLES, type Role } from "@moonagentic/protocol";
import { useState, useSyncExternalStore } from "react";
import { connection } from "../connection.ts";
import { stamp } from "../i18n/locale.ts";
import { tr } from "../i18n/text.ts";
import { compareForRole } from "../model-comparison.ts";
import { ROLE_TEXT } from "../role-text.ts";
import type { ComparisonSource } from "./CompareModels.tsx";

export default function ModelComparison({ agents, agent, model }: ComparisonSource) {
  const [role, setRole] = useState<Role>("orchestrateur");
  const [choices, choose] = useState<string[]>();
  const settings = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().coordinator,
  );
  const { models, main, backup, initial } = compareForRole(
    agents,
    settings,
    role,
    agent ? { agentId: agent.id, model } : undefined,
  );
  const selected = choices ?? initial;
  const swap = (i: number, id: string) => {
    const next = [...selected];
    const other = next.indexOf(id);
    if (id && other >= 0) next[other] = next[i] ?? "";
    next[i] = id;
    choose(next);
  };
  const time = (at?: number) => (at ? stamp(at) : tr("compareModelsNoCheck"));
  return (
    <div className="detail-page comparison">
      <p>{tr("compareModelsIntro")}</p>
      <label>
        {tr("compareModelsRole")}
        <select
          value={role}
          onChange={(e) => {
            setRole(e.target.value as Role);
            choose(undefined);
          }}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_TEXT[r].title}
            </option>
          ))}
        </select>
      </label>
      <p>{ROLE_TEXT[role].text}</p>
      {!models.size ? (
        <p role="status">{tr("compareModelsNoData")}</p>
      ) : (
        <>
          <div className="comparison-grid">
            {[0, 1, 2].map((i) => {
              const item = models.get(selected[i] ?? "");
              const title = tr("compareModelsSlot", i + 1);
              const offered = (kind: "mode" | "effort") => {
                if (!item?.settings) return tr("compareModelsUnknown");
                const values = item.settings
                  .filter((s) => s.kind === kind)
                  .flatMap((s) => s.choices.map((c) => c.name || c.id));
                return values.length ? [...new Set(values)].join(" · ") : tr("compareModelsAbsent");
              };
              return (
                <section className="detail-card" key={i} aria-label={title}>
                  <label>
                    {title}
                    <select
                      aria-label={title}
                      value={item?.id ?? ""}
                      onChange={(e) => swap(i, e.target.value)}
                    >
                      <option value="">{tr("compareModelsEmpty")}</option>
                      {[...models.values()].map(({ agent: a, model: m, id }) => (
                        <option key={id} value={id}>
                          {a.name} · {m.name || m.id}
                        </option>
                      ))}
                    </select>
                  </label>
                  {item && (
                    <>
                      <h3>{item.model.name || item.model.id}</h3>
                      <p>
                        {item.agent.name} ·{" "}
                        {item.id === main
                          ? tr("compareModelsMain")
                          : item.id === backup
                            ? tr("compareModelsBackup")
                            : tr("compareModelsOther")}
                      </p>
                      {!item.agent.available && <strong>{tr("compareModelsMissing")}</strong>}
                      {item.agent.modelsError && <p>{tr("compareModelsFailed")}</p>}
                      {item.model.description && <p>{item.model.description}</p>}
                      <dl>
                        <dt>{tr("compareModelsOffered")}</dt>
                        <dd>{offered("mode")}</dd>
                        <dt>{tr("compareModelsEffort")}</dt>
                        <dd>{offered("effort")}</dd>
                        <dt>{tr("compareModelsAt")}</dt>
                        <dd>{time(item.verified)}</dd>
                        <dt>{tr("compareModelsList")}</dt>
                        <dd>{time(item.agent.modelsAt)}</dd>
                      </dl>
                      {!item.settings && <small>{tr("compareModelsLimited")}</small>}
                    </>
                  )}
                  {!item && selected[i] && (
                    <small role="status">{tr("compareModelsMissing")}</small>
                  )}
                </section>
              );
            })}
          </div>
          <small>{tr("compareModelsOtherInfo")}</small>
        </>
      )}
    </div>
  );
}
