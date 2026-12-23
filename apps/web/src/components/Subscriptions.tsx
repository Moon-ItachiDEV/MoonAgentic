import { serverText } from "../i18n/messages/server.ts";
import { usageText } from "../i18n/messages/usage.ts";
import { tr } from "../i18n/text.ts";
import type { AgentInfo, AgentQuota, QuotaWindow } from "@moonagentic/protocol";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { connection, newId } from "../connection.ts";
import { useQuotas } from "../use-quotas.ts";
import { formatPercent, formatReset, quotaLevel, readAgo } from "../quotas.ts";
import { useTick } from "../use-tick.ts";
import { I } from "../v2/I.tsx";
import { usageColor } from "../v2/Ring.tsx";
import "../v2/privacy.css";
import "../v2/preferences.css";
import "../v2/usage.css";

/** Redraws now and then, so « Lu il y a » and the times stay true. */
const useMinute = (): number => useTick(30_000);

function linkHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** One window: its name, the share used, a bar, and when it frees up. */
function WindowRow({ w, now }: { w: QuotaWindow; now: number }) {
  const level = quotaLevel(w.usedPercent);
  const [name, ...rest] = serverText(w.label).split(", ");
  return (
    <div className={`qrow ${level}`} style={{ "--qc": usageColor(w.usedPercent) } as CSSProperties}>
      <div className="qh">
        <span className="l">
          {name}
          {rest.length > 0 && <em>{rest.join(", ")}</em>}
        </span>
        <span className="p">{formatPercent(w.usedPercent)}</span>
      </div>
      <div
        className="qb"
        role="meter"
        aria-label={serverText(w.label)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, Math.round(w.usedPercent))}
        aria-valuetext={formatPercent(w.usedPercent)}
      >
        <i style={{ width: `${Math.min(100, w.usedPercent)}%` }} />
      </div>
      {(w.resetsAt || level !== "ok") && (
        <div className="qr">
          {level === "full" && <b className="qf">{usageText("limitReached2")}</b>}
          {level === "warn" && <b className="qf">{usageText("nearlyUsedUp")}</b>}
          {w.resetsAt && (
            <>
              {usageText("freesUp")}
              <b>{formatReset(w.resetsAt, now)}</b>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Asks the server to read an agent's limits again, or every agent's; `busy` holds while it does. */
function useReread(agentId?: string): [boolean, () => void] {
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const reread = () => {
    if (busy) return;
    setBusy(true);
    connection
      .ask({ type: "quotas.refresh", requestId: newId(), ...(agentId ? { agentId } : {}) })
      .catch(() => undefined)
      .finally(() => {
        if (mounted.current) setBusy(false);
      });
  };
  return [busy, reread];
}

function QuotaCard({ agent, quota, now }: { agent: AgentInfo; quota: AgentQuota; now: number }) {
  const [asking, reread] = useReread(agent.id);
  const readable = quota.state === "ok";
  const loading = quota.state === "loading" || asking;
  const canRefresh = !quota.fixed && quota.state !== "none" && quota.state !== "loading";
  const sub =
    quota.plan ??
    (quota.state === "loading"
      ? undefined
      : quota.state === "none"
        ? usageText("noSubscription")
        : usageText("limitsCantRead"));
  const read = loading
    ? usageText("reading2")
    : quota.readAt !== undefined
      ? readAgo(quota.readAt, now)
      : undefined;
  return (
    <section className="qsec" aria-label={agent.name}>
      <div className="uhead">
        <span className="un">
          <b>{agent.name}</b>
          {sub && <small>{sub}</small>}
        </span>
        {canRefresh ? (
          <button
            className={`rd${loading || !readable ? " ld" : ""}`}
            aria-label={usageText("readLimitsAgain", agent.name)}
            title={usageText("readAgainNow")}
            disabled={asking}
            onClick={reread}
          >
            {read ?? usageText("readAgain")}
          </button>
        ) : (
          read && <span className={`rd${loading ? " ld" : ""}`}>{read}</span>
        )}
      </div>
      {readable && (quota.windows.length > 0 || quota.extras.length > 0) && (
        <div className="ins qcard">
          {quota.windows.map((w) => (
            <WindowRow key={w.label} w={w} now={now} />
          ))}
          {quota.extras.map((x) => (
            <div key={x.label} className="qkv">
              <span>{serverText(x.label)}</span>
              <b>{serverText(x.value)}</b>
            </div>
          ))}
        </div>
      )}
      {readable && quota.note && (
        <p className="qnote">{usageText("previousFigures", quota.note)}</p>
      )}
      {!readable && quota.state !== "loading" && (quota.note || quota.link) && (
        <div className="ins">
          {quota.note && (
            <div className="it ro">
              <span className="tx">
                <small>{quota.note}</small>
              </span>
            </div>
          )}
          {quota.link && (
            <a className="it" href={quota.link} target="_blank" rel="noreferrer">
              <span className="tx">{usageText("view", linkHost(quota.link))}</span>
              <I n="ext" s={15} />
            </a>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * What is left of each subscription, read from the agent itself: one group per installed agent
 * MoonAgentic knows how to ask. `first` puts an agent at the top (the one in use).
 */
export function QuotaList({ agents, first }: { agents: AgentInfo[]; first?: string | undefined }) {
  const quotas = useQuotas();
  const now = useMinute();
  const shown = quotas.flatMap((q) => {
    const agent = agents.find((a) => a.id === q.agentId);
    return agent ? [{ agent, quota: q }] : [];
  });
  if (first) shown.sort((a, b) => Number(b.agent.id === first) - Number(a.agent.id === first));
  if (!shown.length) return <p className="snone">{usageText("noReadableLimit")}</p>;
  return (
    <>
      {shown.map(({ agent, quota }) => (
        <QuotaCard key={agent.id} agent={agent} quota={quota} now={now} />
      ))}
    </>
  );
}

/** What an agent used this month, under its card in Réglages › Utilisation. */
export interface AgentMonth {
  tokens?: string | undefined;
  cost?: string | undefined;
  models: string[];
}

/** One window of a subscription card: its name, the share used, a thin bar, when it frees. */
function SubWindow({ w, now }: { w: QuotaWindow; now: number }) {
  const level = quotaLevel(w.usedPercent);
  const [name, ...rest] = serverText(w.label).split(", ");
  return (
    <div className={`usg-q ${level}`}>
      <div className="usg-qh">
        <span className="usg-ql">
          {name}
          {rest.length > 0 && <em>{rest.join(", ")}</em>}
        </span>
        <b>{level === "full" ? usageText("reached") : formatPercent(w.usedPercent)}</b>
      </div>
      <span
        className="usg-qb"
        role="meter"
        aria-label={serverText(w.label)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, Math.round(w.usedPercent))}
        aria-valuetext={formatPercent(w.usedPercent)}
      >
        <i style={{ width: `${Math.min(100, Math.max(w.usedPercent, 1.5))}%` }} />
      </span>
      {w.resetsAt !== undefined && (
        <small>
          {level === "full" ? usageText("back2") : usageText("freesUp")}
          {formatReset(w.resetsAt, now)}
        </small>
      )}
    </div>
  );
}

/**
 * Réglages › Utilisation › Abonnements: a card per agent whose limits could be read, the tightest
 * window first, with what the agent used this month; the others in a list saying why they have
 * none. « Actualiser » reads them all again.
 */
export function SubscriptionCards(props: {
  agents: AgentInfo[];
  month: (agentId: string) => AgentMonth | undefined;
}) {
  const quotas = useQuotas();
  const now = useMinute();
  const [asking, reread] = useReread();
  const shown = quotas.flatMap((q) => {
    const agent = props.agents.find((a) => a.id === q.agentId);
    return agent ? [{ agent, quota: q }] : [];
  });
  const carded = shown.filter(
    ({ quota }) => quota.state === "loading" || (quota.state === "ok" && quota.windows.length > 0),
  );
  const listed = shown.filter((s) => !carded.includes(s));
  const canRefresh = shown.some(({ quota }) => !quota.fixed && quota.state !== "none");
  return (
    <section className="pfs" aria-label={usageText("subscriptions")}>
      <div className="pfh">
        <div className="pfht">
          <h2>{usageText("subscriptions")}</h2>
        </div>
        {canRefresh && (
          <button className="pfb press" disabled={asking} onClick={reread}>
            <I n="refresh" s={15} />
            {asking ? usageText("reading2") : tr("refresh")}
          </button>
        )}
      </div>
      {shown.length === 0 && <p className="snone">{usageText("noReadableLimit")}</p>}
      {carded.length > 0 && (
        <div className="usg-subs">
          {carded.map(({ agent, quota }) => {
            const loading = quota.state === "loading" || asking;
            const windows = [...quota.windows].sort((a, b) => b.usedPercent - a.usedPercent);
            const worst = windows[0]?.usedPercent;
            const read = loading
              ? usageText("reading2")
              : quota.readAt !== undefined
                ? readAgo(quota.readAt, now)
                : undefined;
            const month = props.month(agent.id);
            return (
              <section
                key={agent.id}
                className={`ins usg-sub${loading ? " ld" : ""}`}
                aria-label={agent.name}
              >
                <div className="usg-subh">
                  <span className="usg-subn">
                    <b>{agent.name}</b>
                    <small>{[quota.plan, read].filter(Boolean).join(" · ")}</small>
                  </span>
                  {worst !== undefined && (
                    <span className={`usg-subm ${quotaLevel(worst)}`}>{formatPercent(worst)}</span>
                  )}
                </div>
                {windows.map((w) => (
                  <SubWindow key={w.label} w={w} now={now} />
                ))}
                {quota.extras.map((x) => (
                  <div key={x.label} className="usg-q">
                    <div className="usg-qh">
                      <span className="usg-ql">{serverText(x.label)}</span>
                      <b>{serverText(x.value)}</b>
                    </div>
                  </div>
                ))}
                {quota.note && (
                  <small className="usg-subnote">{usageText("previousFigures", quota.note)}</small>
                )}
                {month && (
                  <div className="usg-subu">
                    <span>{usageText("month")}</span>
                    {month.tokens && <b>{month.tokens}</b>}
                    {month.cost && <b>{month.cost}</b>}
                    {month.models.length > 0 && (
                      <span className="usg-subum">{month.models.join(" · ")}</span>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
      {listed.length > 0 && (
        <div className="ins">
          {listed.map(({ agent, quota }) => {
            const why =
              quota.note ??
              (quota.state === "none"
                ? usageText("noSubscription")
                : usageText("doesntGiveLimits"));
            return quota.link ? (
              <a key={agent.id} className="it" href={quota.link} target="_blank" rel="noreferrer">
                <span className="tx">
                  {agent.name}
                  <small>{usageText("view2", why, linkHost(quota.link))}</small>
                </span>
                <I n="ext" s={15} />
              </a>
            ) : (
              <div key={agent.id} className="it ro">
                <span className="tx">
                  {agent.name}
                  <small>{why}</small>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
