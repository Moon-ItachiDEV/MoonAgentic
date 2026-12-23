import { serverText } from "../i18n/messages/server.ts";
import { usageText } from "../i18n/messages/usage.ts";
import { tr } from "../i18n/text.ts";
import { stamp } from "../i18n/locale.ts";
import type { AgentInfo, FavoriteRef, QuotaScenario, Role } from "@moonagentic/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import { connection, newId } from "../connection.ts";
import { ROLE_TEXT } from "../role-text.ts";
import { Sheet } from "../v2/Sheet.tsx";

export function QuotaForecast({
  projectId,
  agents,
  onClose,
}: {
  projectId: string;
  agents: AgentInfo[];
  onClose: () => void;
}) {
  const threads = useSyncExternalStore(connection.subscribe, () => connection.getState().threads);
  const [selected, select] = useState("");
  const [unknown, setUnknown] = useState(false);
  const [tick, setTick] = useState(0);
  const [answer, setAnswer] = useState<{ at: number; lines: QuotaScenario[] }>();
  const [error, setError] = useState("");
  const name = (m: FavoriteRef) => {
    const a = agents.find((a) => a.id === m.agentId);
    return (
      (a?.name ?? m.agentId) +
      " · " +
      (a?.models?.find((x) => x.id === m.model)?.name ?? (m.model || tr("defaultModel")))
    );
  };
  // Without a thread, each line is a role, sent by its id.
  const heading = (label: string) =>
    (selected ? undefined : ROLE_TEXT[label as Role]?.title) ?? label;
  useEffect(() => {
    let live = true;
    setAnswer(undefined);
    setError("");
    void connection
      .ask({
        type: "project.quotaPreview",
        projectId,
        requestId: newId(),
        unknown,
        ...(selected ? { threadId: selected } : {}),
      })
      .then(
        (reply) => {
          if (live) setAnswer(reply);
        },
        () => {
          if (live) setError(usageText("simulationUnavailableCheckProjectConnection"));
        },
      );
    return () => {
      live = false;
    };
  }, [projectId, selected, unknown, tick]);
  return (
    <Sheet
      open
      title={usageText("simulateLimit")}
      onClose={onClose}
      sub={usageText("readOnlyNoSessionStarted")}
    >
      <div className="detail-page">
        <label>
          {usageText("modelReachesLimit")}
          <select value={selected} onChange={(e) => select(e.target.value)}>
            <option value="">{usageText("allRolesMainModels")}</option>
            {threads
              .filter((t) => t.projectId === projectId && !t.bot)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
          </select>
        </label>
        <label className="check-line">
          <input type="checkbox" checked={unknown} onChange={(e) => setUnknown(e.target.checked)} />
          {usageText("assumeAllQuotasUnknown")}
        </label>
        <small>{usageText("whenLimitsFollowOneAnother")}</small>
        <button className="b2 soft press" onClick={() => setTick((n) => n + 1)}>
          {usageText("computeAgainDataMemory")}
        </button>
        {error && <p role="alert">{error}</p>}
        {answer && <small>{usageText("simulation", stamp(answer.at))}</small>}
        {answer?.lines.map((row) => {
          let rank = 0;
          return (
            <section className="detail-card" key={row.label}>
              <h4>{heading(row.label)}</h4>
              {row.primary && <p>{usageText("simulatedLimit", name(row.primary))}</p>}
              {row.unavailable ? (
                <p>{serverText(row.unavailable)}</p>
              ) : (
                <>
                  {row.choices.map((m, i) => (
                    <div key={i}>
                      <p>
                        <b>
                          {m.reason ? usageText("ruledOut") : tr("benchRound", ++rank)} ·{" "}
                          {name(m.ref)}
                        </b>{" "}
                        · {m.via === "role" ? usageText("role") : usageText("project")}
                      </p>
                      {m.reason && <p>{serverText(m.reason)}</p>}
                      <small>
                        {m.quota === "unknown"
                          ? usageText("unknownQuota")
                          : m.quota === "spent"
                            ? usageText("limitReached")
                            : usageText("noKnownActiveLimit")}
                        {m.readAt && usageText("reading") + stamp(m.readAt)}
                        {m.reset && usageText("resetPlanned") + stamp(m.reset)}
                      </small>
                      {m.extra.map((s, n) => (
                        <p key={n}>{s.split(" · ").map(serverText).join(" · ")}</p>
                      ))}
                      {m.losses.map((s, n) => (
                        <p key={n}>{serverText(s)}</p>
                      ))}
                      {!m.reason && (
                        <p>
                          {m.back
                            ? row.returnAt
                              ? usageText("returnChecked") + stamp(row.returnAt + 60_000)
                              : usageText("automaticReturnPlannedDateUnknown")
                            : usageText("noAutomaticReturnAfterSuccess")}
                        </p>
                      )}
                    </div>
                  ))}
                  <p>
                    {rank ? usageText("afterFallbacksRunOut") : usageText("noEligibleFallback")} ·{" "}
                    {row.resume ? usageText("waitCheckQuotaAgain") : usageText("stopResumeHand")}
                  </p>
                </>
              )}
            </section>
          );
        })}
        <small>{usageText("returnDateDependsLatestReading")}</small>
        <button className="b2 soft press" onClick={onClose}>
          {usageText("closeSimulation")}
        </button>
      </div>
    </Sheet>
  );
}
