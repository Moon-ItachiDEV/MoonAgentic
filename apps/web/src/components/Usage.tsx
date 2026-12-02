// Réglages › Utilisation: what the agents' turns used this month, as each agent counted it,
// where it went, the threads that used the most, and what each subscription has left.
import type { AgentInfo, UsageRow } from "@moonagentic/protocol";
import { type CSSProperties, useEffect, useMemo, useState } from "react";
import { connection, newId } from "../connection.ts";
import { modelNameOf } from "../model-label.ts";
import {
  changeText,
  costText,
  daysAsked,
  dayText,
  type MonthSpan,
  type MonthUsage,
  modelKey,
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
import { QuotaList } from "./Subscriptions.tsx";

/** The tints groups take when they have none of their own, in order. */
const TINTS = ["moon", "violet", "mint", "sun", "coral", "sky", "rose", "slate"] as const;

type Loaded = { rows: UsageRow[]; since?: number | undefined };

/** The rows of this month and the one before, asked again when the page comes back. */
function useUsageRows(span: MonthSpan): Loaded | "loading" | "failed" {
  const [loaded, setLoaded] = useState<Loaded | "loading" | "failed">("loading");
  const days = daysAsked(span);
  useEffect(() => {
    let live = true;
    connection
      .ask({
        type: "usage",
        requestId: newId(),
        tzOffset: new Date().getTimezoneOffset(),
        days,
      })
      .then((reply) => live && setLoaded({ rows: reply.rows, since: reply.since }))
      .catch(() => live && setLoaded("failed"));
    return () => {
      live = false;
    };
  }, [days]);
  return loaded;
}

/** The month's tokens added up day by day, the pace ahead dashed, as the card at the top. */
function MonthChart({ use, span }: { use: MonthUsage; span: MonthSpan }) {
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
  const ticks = [0, 7, 14, 22, days - 1].filter((t, i, all) => t < days && all.indexOf(t) === i);
  return (
    <div className="usg-chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="usg-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--accent)" stopOpacity="0.16" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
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
      {last && (
        <i
          className="usg-dot"
          style={{ left: `${(last[0] / W) * 100}%`, top: `${(last[1] / H) * 100}%` }}
        />
      )}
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
          <i key={i} className="later" />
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
  return <span className={`usg-ch${change >= 0 ? " up" : " dn"}`}>{changeText(change)}</span>;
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
                <i style={{ width: `${Math.max(1.5, (g.tokens / groups[0]!.tokens) * 100)}%` }} />
              </span>
              <b className="usg-v">{tokensText(g.tokens)}</b>
              <span className="usg-pc">{Math.round(g.share * 100)} %</span>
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
  const loaded = useUsageRows(span);
  const { projects, threads, bots } = useShellState();
  const [focus, setFocus] = useState<{ by: SliceBy; key: string }>();
  const month = monthName(span.today);

  const rows = typeof loaded === "object" ? loaded.rows : [];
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
  const modelKeys = new Set(rows.map(modelKey));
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
        name: project?.name ?? "Projet supprimé",
        tint: `var(--pc-${project?.color ?? TINTS[rank % TINTS.length]})`,
      };
    }
    return { name: modelName(key), tint: `var(--pc-${TINTS[rank % TINTS.length]})` };
  };
  const threadName = (id: string) => {
    const thread = threads.find((t) => t.id === id);
    if (!thread) return "Fil supprimé";
    if (thread.bot) return bots.find((b) => b.id === thread.bot)?.name ?? thread.title;
    if (thread.kind === "coordinator") return "Coordinateur";
    return thread.title;
  };
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? "Projet supprimé";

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

  return (
    <PrefPage text={`Ce que tes agents ont consommé en ${month}, compté par chacun d'eux.`}>
      <section className="usg-hero" aria-label={`Tokens en ${month}`}>
        <span className="usg-lb">Tokens en {month}</span>
        <div className="usg-big">
          <b>{loaded === "loading" ? "…" : tokensText(use.tokens)}</b>
          {cost && <span>{cost} annoncés</span>}
          <Change change={use.change} />
        </div>
        <p className="usg-pace">
          {loaded === "failed"
            ? "Lecture impossible pour l'instant."
            : use.forecast !== undefined
              ? `À ce rythme, ${tokensText(use.forecast)} d'ici le ${dayText(span.end)}`
              : since === undefined || use.from > span.start
                ? `Compté depuis le ${dayText(use.from)}`
                : " "}
        </p>
        <MonthChart use={use} span={span} />
        <div className="usg-stats">
          <div>
            <span>Tours</span>
            <b>{use.turns.toLocaleString("fr-FR")}</b>
          </div>
          <div>
            <span>Fils</span>
            <b>{use.threads.toLocaleString("fr-FR")}</b>
          </div>
          <div>
            <span>Par tour</span>
            <b>{use.turns ? tokensText(use.tokens / use.turns) : "—"}</b>
          </div>
          <div>
            <span>Modèles</span>
            <b>{new Set(rows.filter((r) => r.day >= span.start).map(modelKey)).size}</b>
          </div>
        </div>
      </section>

      <section className="pfs" aria-label="Où c'est parti">
        <div className="pfh">
          <div className="pfht">
            <h2>Où c'est parti</h2>
          </div>
        </div>
        <SliceList
          by="projects"
          slices={projectSlices}
          named={named}
          focus={focus}
          onFocus={setFocus}
          empty={loaded === "loading" ? "Lecture…" : `Aucun tour compté en ${month}`}
        />
      </section>

      <section className="pfs" aria-label="Modèles utilisés">
        <div className="pfh">
          <div className="pfht">
            <h2>Modèles utilisés</h2>
          </div>
        </div>
        <SliceList
          by="models"
          slices={modelSlices}
          named={named}
          focus={focus}
          onFocus={setFocus}
          title={(g) => bareName(g.key)}
          detail={(g) => {
            const agent = agentOf(g.key);
            const spent = costText(g.cost);
            return [
              agent !== bareName(g.key) ? agent : undefined,
              `${g.turns.toLocaleString("fr-FR")} tour${g.turns > 1 ? "s" : ""}`,
              `${tokensText(g.tokens / Math.max(1, g.turns))} par tour`,
              spent,
            ]
              .filter(Boolean)
              .join(" · ");
          }}
          empty={loaded === "loading" ? "Lecture…" : `Aucun tour compté en ${month}`}
        />
      </section>

      <section className="pfs" aria-label="Ce qui a le plus consommé">
        <div className="pfh">
          <div className="pfht">
            <h2>{focusName ? focusName.name : "Ce qui a le plus consommé"}</h2>
          </div>
          {focus && (
            <button className="usg-x" onClick={() => setFocus(undefined)}>
              Tout voir
            </button>
          )}
        </div>
        {focus && focusUse && focusName && (
          <div className="ins usg-focus">
            <div className="usg-ft">
              <b>{tokensText(focusUse.tokens)}</b>
              <span>
                {use.tokens ? Math.round((focusUse.tokens / use.tokens) * 100) : 0} % de {month}
              </span>
              <Change change={focusUse.change} />
            </div>
            {mix.length > 0 && (
              <div className="usg-mix">
                <span className="usg-lb">{mixBy === "models" ? "Modèles" : "Projets"}</span>
                {mix.map((m, rank) => {
                  const known = (mixBy === "models" ? modelSlices : projectSlices).findIndex(
                    (x) => x.key === m.key,
                  );
                  const { name, tint } = named(mixBy, m.key, known < 0 ? rank : known);
                  return (
                    <span key={m.key} style={{ "--c": tint } as CSSProperties}>
                      <i className="usg-sw" />
                      {name}
                      <em>{Math.round(m.share * 100)} %</em>
                    </span>
                  );
                })}
              </div>
            )}
            <span className="usg-lb">Jour par jour</span>
            <DayBars use={focusUse} span={span} tint={focusName.tint} />
            <span className="usg-lb sm">
              {dayText(span.start)} – {dayText(span.today)}
            </span>
          </div>
        )}
        <div className="ins">
          {top.length === 0 ? (
            <div className="it ro usg-none">
              {loaded === "loading" ? "Lecture…" : `Aucun tour compté en ${month}`}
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
                      {t.turns} tour{t.turns > 1 ? "s" : ""} · {projectName(t.projectId)}
                      {t.models.length > 0 && ` · ${modelsText(t.models)}`}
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
      <section className="pfs" aria-label="Abonnements">
        <div className="pfh">
          <div className="pfht">
            <h2>Abonnements</h2>
          </div>
        </div>
        <div className="usg-quotas">
          <QuotaList agents={agents} />
        </div>
      </section>
    </PrefPage>
  );
}
