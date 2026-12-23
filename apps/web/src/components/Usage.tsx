import { usageText, usageCount } from "../i18n/messages/usage.ts";
import { tr } from "../i18n/text.ts";
import { region } from "../i18n/locale.ts";
// Réglages › Utilisation: what the agents' turns used this month, as each agent counted it,
// where it went, the threads that used the most, and what each subscription has left.
import type { AgentInfo, UsageRow } from "@moonagentic/protocol";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { connection, newId } from "../connection.ts";
import { modelNameOf } from "../model-label.ts";
import {
  changeText,
  costText,
  daysAsked,
  dayText,
  type MonthSpan,
  type MonthUsage,
  monthName,
  monthSpan,
  monthUsage,
  keyOf,
  type Slice,
  type SliceBy,
  slices,
  topThreads,
  tokensText,
} from "../usage.ts";
import { navigate, pathOf } from "../router.ts";
import { useShellState } from "../use-store.ts";
import { I } from "../v2/I.tsx";
import { PrefPage } from "../v2/Pref.tsx";
import { SubscriptionCards } from "./Subscriptions.tsx";
import "../v2/usage.css";

/** The tints groups take when they have none of their own, in order. */
const TINTS = ["moon", "violet", "mint", "sun", "coral", "sky", "rose", "slate"] as const;

type Loaded = { rows: UsageRow[]; since?: number | undefined };

function clientTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** The rows of this month and the one before, asked again when the connection opens or locks change. */
function useUsageRows(
  span: MonthSpan,
  open: boolean,
  lockedKey: string,
): Loaded | "loading" | "failed" {
  const [loaded, setLoaded] = useState<Loaded | "loading" | "failed">("loading");
  const days = daysAsked(span);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const timeZone = clientTimeZone();
    connection
      .ask({
        type: "usage",
        requestId: newId(),
        tzOffset: new Date().getTimezoneOffset(),
        ...(timeZone ? { timeZone } : {}),
        days,
      })
      .then((reply) => live && setLoaded({ rows: reply.rows, since: reply.since }))
      .catch(() => live && setLoaded("failed"));
    return () => {
      live = false;
    };
  }, [days, open, lockedKey]);
  return loaded;
}

/** The month's tokens added up day by day, the pace ahead dashed, as the card at the top. */
function MonthChart({
  use,
  span,
  loading,
}: {
  use: MonthUsage;
  span: MonthSpan;
  loading: boolean;
}) {
  const W = 600;
  const H = 120;
  const days = span.end - span.start + 1;
  const x = (i: number) => (days > 1 ? (i / (days - 1)) * W : 0);
  const top = Math.max(use.forecast ?? 0, use.tokens, 1);
  const y = (v: number) => H - 6 - (v / top) * (H - 18);
  let sum = 0;
  const first = use.from - span.start;
  const points = use.daily.flatMap((v, i) => {
    sum += v;
    return i < first ? [] : [[x(i), y(sum)] as const];
  });
  const line = points.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)} ${py.toFixed(1)}`);
  const last = points.at(-1);
  const area = last
    ? `${line.join(" ")} L${last[0].toFixed(1)} ${H} L${points[0]![0].toFixed(1)} ${H} Z`
    : "";
  const ticks = Array.from({ length: 5 }, (_, k) => Math.round(((days - 1) * k) / 4)).filter(
    (t, i, all) => t < days && all.indexOf(t) === i,
  );
  return (
    <div className="usg-chart">
      <div className="usg-plot">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="usg-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--fg)" stopOpacity="0.16" />
              <stop offset="1" stopColor="var(--fg)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <line className="usg-base" x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} />
          {area && <path d={area} fill="url(#usg-fill)" />}
          {line.length > 1 && <path className="usg-line" d={line.join(" ")} />}
          {last && use.forecast !== undefined && span.today < span.end && (
            <path
              className="usg-ahead"
              d={`M${last[0].toFixed(1)} ${last[1].toFixed(1)} L${W} ${y(use.forecast).toFixed(1)}`}
            />
          )}
        </svg>
        {!loading && last && (
          <i
            className="usg-dot"
            style={{ left: `${(last[0] / W) * 100}%`, top: `${(last[1] / H) * 100}%` }}
          />
        )}
      </div>
      <div className="usg-ticks">
        {ticks.map((t) => (
          <span key={t} style={{ left: `${(x(t) / W) * 100}%` }}>
            {dayText(span.start + t)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Each day's tokens as a bar, the days still to come as a dotted line. */
function DayBars({ use, span, tint }: { use: MonthUsage; span: MonthSpan; tint: string }) {
  const days = span.end - span.start + 1;
  const top = Math.max(...use.daily, 1);
  return (
    <div className="usg-bars" style={{ "--c": tint } as CSSProperties} aria-hidden="true">
      {Array.from({ length: days }, (_, i) => {
        const v = use.daily[i];
        return v === undefined ? (
          <i key={i} className="usg-later" />
        ) : (
          <i key={i} style={{ height: v ? `${Math.max(4, (v / top) * 100)}%` : 0 }} />
        );
      })}
    </div>
  );
}

/** Its name, and its tint, for a group. */
interface Named {
  name: string;
  tint: string;
}

function Change({ change }: { change: number | undefined }) {
  if (change === undefined) return null;
  const pct = Math.round(change * 100);
  return <span className={`usg-ch${pct >= 0 ? " up" : " dn"}`}>{changeText(change)}</span>;
}

/** The month's use by project or by model: a line each, the most first; one opens its detail. */
function SliceList(props: {
  by: SliceBy;
  slices: Slice[];
  named: (by: SliceBy, key: string, rank: number) => Named;
  focus: { by: SliceBy; key: string } | undefined;
  onFocus: (focus: { by: SliceBy; key: string } | undefined) => void;
  detail?: (slice: Slice) => string;
  /** Its own title, when the line says more under it. */
  title?: (slice: Slice) => string;
  empty: string;
}) {
  const { by, slices: groups } = props;
  const maxTokens = groups[0]?.tokens ?? 0;
  return (
    <div className="ins usg-list">
      {groups.length === 0 ? (
        <div className="it ro usg-none">{props.empty}</div>
      ) : (
        groups.map((g, rank) => {
          const { name: named, tint } = props.named(by, g.key, rank);
          const name = props.title?.(g) ?? named;
          const on = props.focus?.by === by && props.focus.key === g.key;
          const detail = props.detail?.(g);
          const barWidth = maxTokens > 0 ? Math.max(1.5, (g.tokens / maxTokens) * 100) : 0;
          return (
            <button
              key={g.key}
              className={`it usg-row${on ? " on" : ""}${detail ? " two" : ""}`}
              style={{ "--c": tint } as CSSProperties}
              aria-pressed={on}
              onClick={() => props.onFocus(on ? undefined : { by, key: g.key })}
            >
              <span className="usg-nm">
                <i className="usg-sw" />
                <span className="usg-nt">
                  {name}
                  {detail && <small>{detail}</small>}
                </span>
              </span>
              <span className="usg-bar" aria-hidden="true">
                <i style={{ width: `${barWidth}%` }} />
              </span>
              <b className="usg-v">{tokensText(g.tokens)}</b>
              <span className="usg-pc">{tr("percent", Math.round(g.share * 100))}</span>
              <Change change={g.change} />
              <I n="right" s={14} className="usg-go" />
            </button>
          );
        })
      )}
    </div>
  );
}

/** Réglages › Utilisation. */
export function Usage({ agents }: { agents: AgentInfo[] }) {
  const span = useMemo(() => monthSpan(), []);
  const { status, projects, threads, bots } = useShellState();
  const lockedIds = useMemo(
    () =>
      projects
        .filter((p) => p.locked)
        .map((p) => p.id)
        .sort(),
    [projects],
  );
  const lockedKey = lockedIds.join(",");
  const lockedSet = useMemo(() => new Set(lockedIds), [lockedIds]);
  const loaded = useUsageRows(span, status === "open", lockedKey);
  const [by, setBy] = useState<SliceBy>("projects");
  const [focus, setFocus] = useState<{ by: SliceBy; key: string }>();
  // Drop focus immediately if the focused project becomes locked.
  useEffect(() => {
    if (focus?.by === "projects" && lockedSet.has(focus.key)) setFocus(undefined);
  }, [focus, lockedSet]);
  // A model picked from the bar at the top: its detail is brought into view once drawn.
  const reveal = useRef(false);
  const focusRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!reveal.current || !focus) return;
    reveal.current = false;
    focusRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focus]);
  const month = monthName(span.today);

  const rows = useMemo(
    () =>
      typeof loaded === "object" ? loaded.rows.filter((r) => !lockedSet.has(r.projectId)) : [],
    [loaded, lockedSet],
  );
  const since = typeof loaded === "object" ? loaded.since : undefined;
  const use = monthUsage(rows, span, since);
  const projectSlices = slices(rows, span, since, "projects");
  const modelSlices = slices(rows, span, since, "models");

  const bareName = (key: string) => {
    const [agentId = "", model] = key.split("\u0000");
    const agent = agents.find((a) => a.id === agentId);
    return modelNameOf(agent?.models, model || undefined) ?? agent?.name ?? agentId;
  };
  // Two agents may offer a model of the same name: each then says whose it is.
  const modelKeys = new Set(modelSlices.map((s) => s.key));
  const modelName = (key: string) => {
    const name = bareName(key);
    const twin = [...modelKeys].some((k) => k !== key && bareName(k) === name);
    const agentId = key.split("\u0000")[0];
    const agent = agents.find((a) => a.id === agentId)?.name ?? agentId;
    return twin && agent !== name ? `${name} (${agent})` : name;
  };
  const named = (by: SliceBy, key: string, rank: number): Named => {
    if (by === "projects") {
      const project = projects.find((p) => p.id === key);
      return {
        name: project?.name ?? usageText("deletedProject"),
        tint: `var(--pc-${project?.color ?? TINTS[rank % TINTS.length]})`,
      };
    }
    return { name: modelName(key), tint: `var(--pc-${TINTS[rank % TINTS.length]})` };
  };
  const threadName = (id: string) => {
    const thread = threads.find((t) => t.id === id);
    if (!thread) return tr("deletedThread");
    if (thread.bot) return bots.find((b) => b.id === thread.bot)?.name ?? thread.title;
    if (thread.kind === "coordinator") return tr("coordinator");
    return thread.title;
  };
  const projectName = (id: string) =>
    projects.find((p) => p.id === id)?.name ?? usageText("deletedProject");

  const focusRank = focus
    ? (focus.by === "projects" ? projectSlices : modelSlices).findIndex((s) => s.key === focus.key)
    : -1;
  const focusName = focus ? named(focus.by, focus.key, Math.max(0, focusRank)) : undefined;
  const focusUse = focus ? monthUsage(rows, span, since, focus) : undefined;
  const top = topThreads(rows, span, focus);
  // Within the project or model looked at: its models, or its projects.
  const mixBy: SliceBy = focus?.by === "projects" ? "models" : "projects";
  const mix = focus
    ? slices(
        rows.filter((r) => keyOf(r, focus.by) === focus.key),
        span,
        since,
        mixBy,
      )
    : [];
  const agentOf = (key: string) => {
    const agentId = key.split("\u0000")[0] ?? "";
    return agents.find((a) => a.id === agentId)?.name ?? agentId;
  };
  const modelsText = (keys: string[]) =>
    keys.length > 2
      ? `${keys.slice(0, 2).map(modelName).join(", ")} +${keys.length - 2}`
      : keys.map(modelName).join(", ");
  const cost = costText(use.cost);

  const modelDetail = (g: Slice) => {
    const agent = agentOf(g.key);
    const spent = costText(g.cost);
    return [
      agent !== bareName(g.key) ? agent : undefined,
      usageCount("turns", g.turns, g.turns.toLocaleString(region())),
      spent,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const tintOf = (of: SliceBy, key: string, rank: number) => {
    const known = (of === "models" ? modelSlices : projectSlices).findIndex((x) => x.key === key);
    return named(of, key, known < 0 ? rank : known);
  };
  /** What an agent used this month, for its subscription card. */
  const agentMonth = (agentId: string) => {
    const mine = modelSlices.filter((g) => g.key.split("\u0000")[0] === agentId);
    const tokens = mine.reduce((sum, g) => sum + g.tokens, 0);
    const spent: Record<string, number> = {};
    for (const g of mine) {
      for (const [currency, amount] of Object.entries(g.cost)) {
        spent[currency] = (Object.hasOwn(spent, currency) ? spent[currency]! : 0) + amount;
      }
    }
    const spentText = costText(spent);
    if (!tokens && !spentText) return undefined;
    const agentName = agents.find((a) => a.id === agentId)?.name ?? agentId;
    return {
      ...(tokens > 0 ? { tokens: tokensText(tokens) } : {}),
      cost: spentText,
      models: mine
        .filter((g) => g.key.split("\u0000")[1] || bareName(g.key) !== agentName)
        .map((g) => bareName(g.key)),
    };
  };

  return (
    <PrefPage text={usageText("whatAgentsSpentAccordingTheir", month)}>
      <section className="usg-hero" aria-label={usageText("tokens", month)}>
        <span className="usg-lb">{usageText("tokens", month)}</span>
        <div className="usg-big">
          <b>{loaded === "loading" ? "…" : tokensText(use.tokens)}</b>
          {cost && <span>{usageText("announced", cost)}</span>}
          <Change change={use.change} />
        </div>
        <p className="usg-pace">
          {loaded === "loading"
            ? " "
            : loaded === "failed"
              ? usageText("cantReadRightNow")
              : use.forecast !== undefined
                ? usageText("rate", tokensText(use.forecast), dayText(span.end))
                : since === undefined || use.from > span.start
                  ? usageText("countedSince", dayText(use.from))
                  : " "}
        </p>
        <MonthChart use={use} span={span} loading={loaded === "loading"} />
        <div className="usg-stats">
          <div>
            <span>{usageText("turns2")}</span>
            <b>{use.turns.toLocaleString(region())}</b>
          </div>
          <div>
            <span>{tr("threads")}</span>
            <b>{use.threads.toLocaleString(region())}</b>
          </div>
          <div>
            <span>{usageText("perTurn")}</span>
            <b>{use.turns ? tokensText(use.tokens / use.turns) : "—"}</b>
          </div>
          <div>
            <span>{usageText("models")}</span>
            <b>{modelSlices.length}</b>
          </div>
        </div>
        {modelSlices.length > 0 && (
          <div className="usg-mx" aria-label={usageText("model")}>
            {use.tokens > 0 && (
              <div className="usg-mxb">
                {modelSlices.map((g, rank) => (
                  <i
                    key={g.key}
                    style={{
                      width: `${g.share * 100}%`,
                      background: named("models", g.key, rank).tint,
                    }}
                  />
                ))}
              </div>
            )}
            <div className="usg-mxl">
              {modelSlices.map((g, rank) => (
                <button
                  key={g.key}
                  className="usg-mxk"
                  onClick={() => {
                    reveal.current = true;
                    setBy("models");
                    setFocus({ by: "models", key: g.key });
                  }}
                >
                  <i style={{ background: named("models", g.key, rank).tint }} />
                  {modelName(g.key)}
                  <b>{tr("percent", Math.round(g.share * 100))}</b>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="pfs" aria-label={usageText("whereWent")}>
        <div className="pfh">
          <div className="pfht">
            <h2>{usageText("whereWent")}</h2>
          </div>
          <div className="usg-seg" role="radiogroup" aria-label={usageText("group")}>
            {(["projects", "models"] as const).map((b) => (
              <button
                key={b}
                role="radio"
                aria-checked={by === b}
                onClick={() => {
                  setBy(b);
                  setFocus(undefined);
                }}
              >
                {b === "projects" ? tr("projects") : usageText("models")}
              </button>
            ))}
          </div>
        </div>
        <SliceList
          by={by}
          slices={by === "projects" ? projectSlices : modelSlices}
          named={named}
          focus={focus}
          onFocus={setFocus}
          {...(by === "models"
            ? { title: (g: Slice) => bareName(g.key), detail: modelDetail }
            : {})}
          empty={loaded === "loading" ? usageText("reading2") : usageText("noTurnCounted", month)}
        />
      </section>

      <section className="pfs" aria-label={usageText("whatUsedMost")}>
        <div className="pfh">
          <div className="pfht">
            <h2>{focusName ? focusName.name : usageText("whatUsedMost")}</h2>
          </div>
          {focus && (
            <button className="usg-x" onClick={() => setFocus(undefined)}>
              {tr("seeEverything")}
            </button>
          )}
        </div>
        {focus && focusUse && focusName && (
          <div className="ins usg-focus" ref={focusRef}>
            <div className="usg-ft">
              <b>{tokensText(focusUse.tokens)}</b>
              <span>
                {usageText(
                  "of",
                  use.tokens ? Math.round((focusUse.tokens / use.tokens) * 100) : 0,
                  month,
                )}
              </span>
              <Change change={focusUse.change} />
            </div>
            <span className="usg-lb">{usageText("dayDay")}</span>
            <DayBars use={focusUse} span={span} tint={focusName.tint} />
            <span className="usg-lb sm">
              {dayText(span.start)} – {dayText(span.today)}
            </span>
            {mix.length > 0 && (
              <>
                <span className="usg-lb usg-spl">
                  {mixBy === "models" ? usageText("modelsUsed") : tr("projects")}
                </span>
                <div className="usg-split">
                  {mix.map((m, rank) => {
                    const { name, tint } = tintOf(mixBy, m.key, rank);
                    const mixMax = mix[0]?.tokens ?? 0;
                    const barWidth = mixMax > 0 ? (m.tokens / mixMax) * 100 : 0;
                    return (
                      <div key={m.key} className="usg-sr" style={{ "--c": tint } as CSSProperties}>
                        <span className="usg-sn">
                          <i />
                          {name}
                        </span>
                        <span className="usg-sb" aria-hidden="true">
                          <i style={{ width: `${barWidth}%` }} />
                        </span>
                        <b>{tokensText(m.tokens)}</b>
                        <span>{tr("percent", Math.round(m.share * 100))}</span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
        <div className="ins">
          {top.length === 0 ? (
            <div className="it ro usg-none">
              {loaded === "loading" ? usageText("reading2") : usageText("noTurnCounted", month)}
            </div>
          ) : (
            top.map((t) => {
              const spent = costText(t.cost);
              const known = threads.some((th) => th.id === t.threadId);
              const body = (
                <>
                  <span className="tx">
                    {threadName(t.threadId)}
                    <small>
                      {usageCount(
                        "turns3",
                        t.turns,
                        t.turns,
                        projectName(t.projectId),
                        (t.models.length > 0 && ` · ${modelsText(t.models)}`) || "",
                      )}
                    </small>
                  </span>
                  <span className="usg-tv">
                    <b>{tokensText(t.tokens)}</b>
                    {spent && <small>{spent}</small>}
                  </span>
                </>
              );
              return known ? (
                <a
                  key={t.threadId}
                  className="it usg-th"
                  href={pathOf({ name: "thread", threadId: t.threadId })}
                  onClick={(e) => {
                    e.preventDefault();
                    navigate({ name: "thread", threadId: t.threadId });
                  }}
                >
                  {body}
                </a>
              ) : (
                <div key={t.threadId} className="it ro usg-th">
                  {body}
                </div>
              );
            })
          )}
        </div>
      </section>
      <SubscriptionCards agents={agents} month={agentMonth} />
    </PrefPage>
  );
}
