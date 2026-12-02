// The bots' list, the hidden ones, and a bot's profile, routines and routine: as the mockup.
import type { Bot } from "@moonagentic/protocol";
import { type CSSProperties, useEffect, useMemo, useState } from "react";
import { connection, newId } from "../connection.ts";
import { modelNameOf } from "../model-label.ts";
import { I } from "../v2/I.tsx";
import { BotMascot } from "./BotMascot.tsx";
import { fromOf, shareBot } from "./BotMenu.tsx";
import { askCompose, dropRoutine, setRoutineActive, useRoutines } from "./data.ts";
import { botById, type BotsEnv, hermesAgent, threadOf } from "./env.ts";
import { BackIcon, Bzi, GalleryIcon, HelpIcon, SearchIcon, SentIcon } from "./icons.tsx";
import { type BotRow, botList, nextRun, routinesLine, rowTime } from "./model.ts";
import { tintOf } from "./shapes.ts";
import { failed, notify } from "./toast.ts";
import type { BotView } from "./view.ts";

const tint = (bot: Bot) => tintOf(bot.color) as CSSProperties;

/** What a line of the list says under the bot's name. */
function rowLine(row: BotRow): { text: string; quiet?: boolean } {
  const { bot, thread } = row;
  if (bot.setup?.state === "making") return { text: "Se prépare sur le PC…", quiet: true };
  if (bot.setup?.state === "failed") return { text: "Pas prêt", quiet: true };
  if (thread?.status === "running") return { text: "Au travail…", quiet: true };
  if (thread?.status === "waiting") return { text: "T'attend", quiet: true };
  return { text: thread?.summary ?? "" };
}

function Row({ row, onOpen }: { row: BotRow; onOpen: () => void }) {
  const { bot, thread } = row;
  const line = rowLine(row);
  return (
    <button className="bzrow" data-bot={bot.id} onClick={onOpen}>
      <BotMascot bot={bot} />
      <span className="bzrt">
        <span className="bzrn">
          <b>{bot.name}</b>
          {thread?.unread && <i className="bzdot" role="img" aria-label="Non lu" />}
          <time>{rowTime(thread?.updatedAt ?? bot.createdAt)}</time>
        </span>
        <span className="bzrl">
          {bot.sent && !line.quiet && <SentIcon />}
          <span className={line.quiet ? "bzwk" : undefined}>{line.text}</span>
        </span>
      </span>
    </button>
  );
}

/** The bots' home: the pinned ones, then the others by their last activity, then the hidden. */
export function BotsHome(props: { env: BotsEnv; query: string; onQuery: (q: string) => void }) {
  const { env } = props;
  const list = useMemo(
    () => botList(env.bots, env.threads, props.query),
    [env.bots, env.threads, props.query],
  );
  const open = (bot: Bot) => env.go({ v: "chat", botId: bot.id });
  const hermes = hermesAgent(env);
  const none = !env.bots.length;
  return (
    <>
      <div className="bztop">
        <button className="gb glass press bzmn" aria-label="Menu" onClick={env.menu}>
          <I n="menu2" s={22} />
        </button>
        <span />
        <button
          className="gb glass press"
          aria-label="Nouveau bot"
          disabled={none}
          onClick={() => env.openSheet({ k: "new" })}
        >
          <I n="plus" s={22} />
        </button>
      </div>
      {none ? (
        env.ready && (
          <div className="bzhello">
            <BotMascot bot={{ shape: "soleil", color: "bleu" }} live="hero" big />
            {hermes?.available ? (
              <>
                <h2>Hermes arrive</h2>
                <p>Il est sur le PC : ses bots apparaissent ici dans un instant.</p>
              </>
            ) : (
              <>
                <h2>Hermes n'est pas là</h2>
                <p>
                  Chaque bot est un agent Hermes. Installe Hermes sur le PC qui fait tourner
                  MoonAgentic, puis reviens ici.
                </p>
                <button className="bngo press" onClick={() => env.openSettings("hermes")}>
                  Réglages de Hermes
                </button>
              </>
            )}
          </div>
        )
      ) : (
        <div className="bzscroll">
          <div className="bzcol">
            {list.pins.length > 0 && (
              <div className={`bzpins n${Math.min(list.pins.length, 3)}`}>
                {list.pins.map(({ bot, thread }) => (
                  <button
                    key={bot.id}
                    className="bzpin press"
                    data-bot={bot.id}
                    onClick={() => open(bot)}
                  >
                    <BotMascot bot={bot} live="idle" />
                    <span className="bzpn">
                      {thread?.unread && <i className="bzdot" role="img" aria-label="Non lu" />}
                      <span>{bot.name}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            <div className="bzlist">
              {list.free.map((row) => (
                <Row key={row.bot.id} row={row} onOpen={() => open(row.bot)} />
              ))}
            </div>
            {list.sections.map((section) => (
              <div key={section.name}>
                <div className="bzsec">{section.name}</div>
                <div className="bzlist">
                  {section.rows.map((row) => (
                    <Row key={row.bot.id} row={row} onOpen={() => open(row.bot)} />
                  ))}
                </div>
              </div>
            ))}
            {list.hidden.length > 0 && (
              <button className="bzhid" onClick={() => env.go({ v: "hidden" })}>
                Discussions masquées<span>{list.hidden.length}</span>
                <I n="right" s={15} />
              </button>
            )}
          </div>
        </div>
      )}
      {!none && (
        <div className="bzbot hm">
          <button
            className="gb glass press bzgal"
            aria-label="Modèles de bots"
            onClick={() => env.openSheet({ k: "tpl" })}
          >
            <GalleryIcon />
          </button>
          <label className="bzsearch glass">
            <SearchIcon />
            <input
              type="search"
              placeholder="Rechercher"
              value={props.query}
              autoComplete="off"
              aria-label="Rechercher un bot"
              onChange={(e) => props.onQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && props.query) {
                  e.preventDefault();
                  props.onQuery("");
                }
              }}
            />
          </label>
        </div>
      )}
    </>
  );
}

/** « Discussions masquées »: still at work, out of the list. */
export function BotHidden(props: { env: BotsEnv; current: boolean }) {
  const { env, current } = props;
  const hidden = useMemo(() => botList(env.bots, env.threads).hidden, [env.bots, env.threads]);
  const none = env.ready && !hidden.length;
  useEffect(() => {
    if (current && none) env.go({ v: "home" });
  }, [current, none]);
  return (
    <>
      <div className="bztop hd">
        <button className="gb glass press" aria-label="Retour" onClick={env.back}>
          <BackIcon />
        </button>
        <span className="bzwho glass ttl">
          <b>Discussions masquées</b>
        </span>
        <button
          className="gb glass press"
          aria-label="À propos des discussions masquées"
          onClick={() => env.openSheet({ k: "hidinfo" })}
        >
          <HelpIcon />
        </button>
      </div>
      <div className="bzscroll hidl">
        <div className="bzcol">
          {hidden.map(({ bot, thread }) => (
            <div key={bot.id} className="bzhr">
              <button
                className="bzhb"
                data-bot={bot.id}
                onClick={() => env.go({ v: "chat", botId: bot.id, from: "hidden" })}
              >
                <BotMascot bot={bot} />
                <b>{bot.name}</b>
                {thread?.unread && <i className="bzdot" role="img" aria-label="Non lu" />}
              </button>
              <button
                className="bzun press"
                onClick={() => {
                  connection
                    .ask({ type: "bot.update", requestId: newId(), botId: bot.id, hidden: false })
                    .catch(failed);
                  if (hidden.length === 1) env.go({ v: "home" });
                }}
              >
                Ne plus masquer
              </button>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

/** A page of a bot that is gone: the list, in its place. */
function useGone(env: BotsEnv, bot: Bot | undefined, current: boolean): void {
  const gone = env.ready && !bot;
  useEffect(() => {
    if (current && gone) env.go({ v: "home" });
  }, [current, gone]);
}

type BotPageView = Extract<BotView, { botId: string }>;

/** A bot's profile: its library, its computer, its model, its routines, its notifications. */
export function BotProfile(props: { env: BotsEnv; view: BotPageView; current: boolean }) {
  const { env, view } = props;
  const bot = botById(env, view.botId);
  useGone(env, bot, props.current);
  const thread = threadOf(env, bot);
  const routines = useRoutines(bot?.id, env.routinesRev[view.botId] ?? 0);
  const [files, setFiles] = useState<number>();
  useEffect(() => {
    if (!bot) return;
    let alive = true;
    void connection
      .whenOpen()
      .then(() => connection.ask({ type: "bot.files", requestId: newId(), botId: bot.id }))
      .then((reply) => alive && setFiles(reply.files.length))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bot?.id]);
  // Hermes's own: whether his Discord gateway runs.
  useEffect(() => {
    if (bot?.main && !env.hermes) connection.send({ type: "hermes.get" });
  }, [bot?.main, !env.hermes]);
  if (!bot) return null;
  const settings = () => env.openSheet({ k: "set", botId: bot.id });
  const row = (
    icon: Parameters<typeof Bzi>[0]["n"],
    label: string,
    value: string,
    run: () => void,
  ) => (
    <button className="bzpr" onClick={run}>
      <Bzi n={icon} />
      <span>{label}</span>
      {value && <em>{value}</em>}
      <Bzi n="chev" />
    </button>
  );
  const model = modelNameOf(hermesAgent(env)?.models, thread?.model) ?? "Par défaut";
  const gateway = env.hermes?.gateway;
  return (
    <>
      <div className="bztop pf">
        <button className="gb glass press" aria-label="Retour" onClick={env.back}>
          <I n="left" s={22} />
        </button>
        <span />
        <span className="bztr">
          <button
            className="gb glass press"
            aria-label="Partager comme modèle"
            onClick={() => shareBot(bot)}
          >
            <Bzi n="share" />
          </button>
          <button
            className="gb glass press"
            aria-label="Actions"
            onClick={() => env.openCtx(bot.id, true)}
          >
            <Bzi n="dots" />
          </button>
        </span>
      </div>
      <div className="bzscroll bzprof" style={tint(bot)}>
        <div className="bzcol">
          <div className="bzpfh">
            <BotMascot bot={bot} live="idle" />
            <h2>{bot.name}</h2>
            {!bot.main && (
              <button
                className="bzmod press"
                onClick={() => env.openSheet({ k: "edit", botId: bot.id })}
              >
                Modifier
              </button>
            )}
          </div>
          <div className="bzcard">
            {row("lib", "Bibliothèque", files ? String(files) : "", () =>
              env.openSheet({ k: "lib", botId: bot.id }),
            )}
            {row(
              "pc",
              "Ordinateur",
              thread?.status === "running" ? "Au travail" : "Inactif",
              settings,
            )}
          </div>
          <div className="bzlab">Configurer le bot</div>
          <div className="bzcard">
            {bot.main &&
              row(
                "talk",
                "Discord",
                gateway ? (gateway.running ? "Connecté" : "Arrêté") : "",
                settings,
              )}
            {row("model", "Modèle", model, settings)}
            {row("clock", "Routines", routinesLine(routines?.routines), () =>
              env.go({ v: "routines", botId: bot.id, ...fromOf(view) }),
            )}
          </div>
          <div className="bzcard">
            <div className="bzpr nt">
              <span>Notifications</span>
              <button
                className="bzsw"
                role="switch"
                aria-checked={bot.notify}
                aria-label="Notifications"
                onClick={() => {
                  navigator.vibrate?.(5);
                  connection
                    .ask({
                      type: "bot.update",
                      requestId: newId(),
                      botId: bot.id,
                      notify: !bot.notify,
                    })
                    .catch(failed);
                }}
              />
            </div>
          </div>
          <p className="bzcap">Recevoir une notification quand ce bot termine ou t'attend</p>
        </div>
      </div>
    </>
  );
}

/** A bot's routines: each with its switch, then « Nouvelle routine », asked in its conversation. */
export function BotRoutines(props: { env: BotsEnv; view: BotPageView; current: boolean }) {
  const { env, view } = props;
  const bot = botById(env, view.botId);
  useGone(env, bot, props.current);
  const now = useRoutines(bot?.id, env.routinesRev[view.botId] ?? 0);
  if (!bot) return null;
  const list = now?.routines ?? [];
  return (
    <>
      <div className="bzfade pg" />
      <div className="bztop hd">
        <button className="gb glass press" aria-label="Retour" onClick={env.back}>
          <BackIcon />
        </button>
        <span className="bzttl">Routines</span>
        <span />
      </div>
      <div className="bzscroll rts" style={tint(bot)}>
        <div className="bzcol">
          {list.length > 0 && (
            <div className="bzcard rl">
              {list.map((r) => (
                <div key={r.id} className="bzrr">
                  <button
                    className="bzrb"
                    onClick={() =>
                      env.go({ v: "routine", botId: bot.id, routineId: r.id, ...fromOf(view) })
                    }
                  >
                    <Bzi n="clock" />
                    <span>
                      <b>{r.name}</b>
                      <small>{r.when}</small>
                    </span>
                  </button>
                  <button
                    className="bzsw"
                    role="switch"
                    aria-checked={r.active}
                    aria-label={r.name}
                    onClick={() => {
                      navigator.vibrate?.(5);
                      setRoutineActive(bot.id, r.id, !r.active);
                    }}
                  />
                </div>
              ))}
            </div>
          )}
          <div className="bzcard rl">
            <button
              className="bzra blue"
              onClick={() => {
                askCompose(bot.id, { text: "Crée une routine : " });
                env.go({ v: "chat", botId: bot.id, ...fromOf(view) });
              }}
            >
              Nouvelle routine
            </button>
          </div>
          {now?.error && <p className="bzrts-note">{now.error}</p>}
        </div>
      </div>
    </>
  );
}

/** One routine: on or off, what the bot is told, when it runs, what it did, and its actions. */
export function BotRoutine(props: {
  env: BotsEnv;
  view: Extract<BotView, { v: "routine" }>;
  current: boolean;
}) {
  const { env, view, current } = props;
  const bot = botById(env, view.botId);
  useGone(env, bot, current);
  const now = useRoutines(bot?.id, env.routinesRev[view.botId] ?? 0);
  const routine = now?.routines?.find((r) => r.id === view.routineId);
  // Deleted, here or by the bot: its list in its place.
  const gone = !!bot && !!now?.routines && !now.loading && !routine;
  useEffect(() => {
    if (current && gone) env.go({ v: "routines", botId: view.botId, ...fromOf(view) });
  }, [current, gone]);
  if (!bot) return null;
  return (
    <>
      <div className="bzfade pg" />
      <div className="bztop hd">
        <button className="gb glass press" aria-label="Retour" onClick={env.back}>
          <BackIcon />
        </button>
        <span className="bzttl">{routine?.name ?? ""}</span>
        <span />
      </div>
      <div className="bzscroll rts" style={tint(bot)}>
        {routine && (
          <div className="bzcol">
            <div className="bzcard rl">
              <div className="bzra">
                Actif
                <button
                  className="bzsw"
                  role="switch"
                  aria-checked={routine.active}
                  aria-label="Actif"
                  onClick={() => {
                    navigator.vibrate?.(5);
                    setRoutineActive(bot.id, routine.id, !routine.active);
                  }}
                />
              </div>
            </div>
            <div className="bzlab rl">Instruction</div>
            <div className="bzcard rl">
              <p className="bzins">{routine.instruction}</p>
            </div>
            <div className="bzlab rl">Planification</div>
            <div className="bzcard rl">
              <div className="bzra">{routine.when}</div>
              <div className="bzra two">
                <span>Prochaine exécution</span>
                <em>{routine.active ? nextRun(routine.next) : "En pause"}</em>
              </div>
            </div>
            <div className="bzcard rl">
              <button
                className="bzra"
                onClick={() => env.openSheet({ k: "hist", botId: bot.id, routineId: routine.id })}
              >
                Historique des exécutions
                <Bzi n="chev" />
              </button>
            </div>
            <div className="bzcard rl">
              <button
                className="bzra blue"
                onClick={() =>
                  connection
                    .ask({
                      type: "bot.routineRun",
                      requestId: newId(),
                      botId: bot.id,
                      routineId: routine.id,
                    })
                    .then(() => notify(`« ${routine.name} » se lance`), failed)
                }
              >
                Lancer maintenant
              </button>
              <button
                className="bzra blue"
                onClick={() => {
                  askCompose(bot.id, { text: `Modifie la routine « ${routine.name} » : ` });
                  env.go({ v: "chat", botId: bot.id, ...fromOf(view) });
                }}
              >
                Modifier la routine
              </button>
            </div>
            <div className="bzcard rl">
              <button
                className="bzra red"
                onClick={() =>
                  env.confirm({
                    title: `Supprimer « ${routine.name} » ?`,
                    text: `${bot.name} ne la lancera plus.`,
                    action: "Supprimer",
                    run: async () => {
                      await connection.request({
                        type: "bot.routineDelete",
                        requestId: newId(),
                        botId: bot.id,
                        routineId: routine.id,
                      });
                      dropRoutine(bot.id, routine.id);
                    },
                  })
                }
              >
                Supprimer la routine
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
