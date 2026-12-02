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

/** Réglages › Utilisation. */
export function Usage({ agents }: { agents: AgentInfo[] }) {
  const span = useMemo(() => monthSpan(), []);
  const loaded = useUsageRows(span);
  const { projects, threads, bots } = useShellState();
  const [by, setBy] = useState<SliceBy>("projects");
  const [focus, setFocus] = useState<{ by: SliceBy; key: string }>();
  const month = monthName(span.today);

  const rows = typeof loaded === "object" ? loaded.rows : [];
  const since = typeof loaded === "object" ? loaded.since : undefined;
  const use = monthUsage(rows, span, since);
  const groups = slices(rows, span, since, by);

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
    return twin && agent !== name ? `${name} · ${agent}` : name;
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
    ? slices(rows, span, since, focus.by).findIndex((s) => s.key === focus.key)
    : -1;
  const focusName = focus ? named(focus.by, focus.key, Math.max(0, focusRank)) : undefined;
  const focusUse = focus ? monthUsage(rows, span, since, focus) : undefined;
  const top = topThreads(rows, span, focus);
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
          <div className="usg-seg" role="radiogroup" aria-label="Grouper par">
            {(["projects", "models"] as const).map((b) => (
              <button key={b} role="radio" aria-checked={by === b} onClick={() => setBy(b)}>
                {b === "projects" ? "Projets" : "Modèles"}
              </button>
            ))}
          </div>
        </div>
        <div className="ins usg-list">
          {groups.length === 0 ? (
            <div className="it ro usg-none">
              {loaded === "loading" ? "Lecture…" : `Aucun tour compté en ${month}`}
            </div>
          ) : (
            groups.map((g: Slice, rank) => {
              const { name, tint } = named(by, g.key, rank);
              const on = focus?.by === by && focus.key === g.key;
              return (
                <button
                  key={g.key}
                  className={`it usg-row${on ? " on" : ""}`}
                  style={{ "--c": tint } as CSSProperties}
                  aria-pressed={on}
                  onClick={() => setFocus(on ? undefined : { by, key: g.key })}
                >
                  <span className="usg-nm">
                    <i className="usg-sw" />
                    {name}
                  </span>
                  <span className="usg-bar" aria-hidden="true">
                    <i
                      style={{ width: `${Math.max(1.5, (g.tokens / groups[0]!.tokens) * 100)}%` }}
                    />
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
