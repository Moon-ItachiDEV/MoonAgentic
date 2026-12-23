import { scheduleText } from "../i18n/messages/server.ts";
import { botsText } from "../i18n/messages/bots.ts";
import { tr } from "../i18n/text.ts";
import { region } from "../i18n/locale.ts";
// The sheets over the bots' pages: make a bot (as in his video) or change its look, the
// templates, about the hidden ones, a routine's runs, a bot's library, settings and section.
import {
  BOT_ACCESSES,
  type Bot,
  type BotAccess,
  type BotColor,
  type BotFile,
  type BotShape,
  type BotTemplate,
} from "@moonagentic/protocol";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Markdown } from "../components/Markdown.tsx";
import { connection, newId } from "../connection.ts";
import { I } from "../v2/I.tsx";
import type { IconName } from "../v2/sprite.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { BotMascot } from "./BotMascot.tsx";
import { askDeleteBot } from "./BotMenu.tsx";
import { useRoutines } from "./data.ts";
import { botById, type BotSheet, type BotsEnv, hermesAgent, threadOf } from "./env.ts";
import { Bzi } from "./icons.tsx";
import { fileSize, runLabel, uniqueName } from "./model.ts";
import type { MascotApi } from "./motion.ts";
import { COLORS, shapes, tintOf } from "./shapes.ts";
import { failed, notify } from "./toast.ts";

const ACCESS: Record<BotAccess, [label: () => string, icon: IconName]> = {
  terminal: [() => "Terminal", "code"],
  files: [() => tr("files"), "folder"],
  web: [() => "Web", "search"],
  browser: [() => botsText("accessBrowser"), "ext"],
  computer: [() => botsText("accessComputer"), "target"],
  moonagentic: [() => "MoonAgentic", "moon"],
};

const update = (botId: string, change: Record<string, unknown>) =>
  connection.ask({ type: "bot.update", requestId: newId(), botId, ...change });

export function BotSheets(props: { env: BotsEnv; sheet: BotSheet | null; onClose: () => void }) {
  const { env, sheet, onClose } = props;
  const is = <K extends BotSheet["k"]>(k: K): Extract<BotSheet, { k: K }> | undefined =>
    sheet?.k === k ? (sheet as Extract<BotSheet, { k: K }>) : undefined;
  const made = is("new");
  const edit = is("edit");
  const editBot = edit && botById(env, edit.botId);
  const hist = is("hist");
  const lib = is("lib");
  const libBot = lib && botById(env, lib.botId);
  const libLast = useRef<Bot>(undefined);
  if (libBot) libLast.current = libBot;
  const libShown = libLast.current;
  const set = is("set");
  const setBot = set && botById(env, set.botId);
  const sec = is("sec");
  const secBot = sec && botById(env, sec.botId);
  return (
    <>
      <Sheet open={!!made} onClose={onClose} label={botsText("createNewBot")} className="btsh">
        {made && (
          <LookSheet
            key={made.template?.id ?? "new"}
            env={env}
            {...(made.template ? { template: made.template } : {})}
            onClose={onClose}
          />
        )}
      </Sheet>
      <Sheet open={!!editBot} onClose={onClose} label={botsText("editBot")} className="btsh">
        {editBot && (
          <LookSheet
            key={editBot.id}
            env={env}
            bot={editBot}
            focus={!!edit?.focus}
            onClose={onClose}
          />
        )}
      </Sheet>
      <Sheet open={!!is("tpl")} onClose={onClose} label={tr("botTemplates")} className="btsh">
        {is("tpl") && (
          <TemplatesSheet
            env={env}
            onClose={onClose}
            onPick={(template) => env.openSheet({ k: "new", template })}
          />
        )}
      </Sheet>
      <Sheet open={!!is("hidinfo")} onClose={onClose} label={tr("aboutHidden")} className="btsh">
        {is("hidinfo") && <HiddenInfo onClose={onClose} />}
      </Sheet>
      <Sheet open={!!hist} onClose={onClose} title={botsText("history")} tall>
        {hist && <History env={env} botId={hist.botId} routineId={hist.routineId} />}
      </Sheet>
      {/* Its own sheet: its pages turn inside it, and it keeps its bot while it closes. */}
      <Library {...(libShown ? { bot: libShown } : {})} open={!!libBot} onClose={onClose} />
      <Sheet open={!!setBot} onClose={onClose} title={setBot ? setBot.name : ""} tall>
        {setBot && (
          <Settings
            env={env}
            bot={setBot}
            onDelete={() => {
              onClose();
              askDeleteBot(env, setBot, { v: "home" });
            }}
          />
        )}
      </Sheet>
      <Sheet open={!!secBot} onClose={onClose} title="Section">
        {secBot && <Section env={env} bot={secBot} onDone={onClose} />}
      </Sheet>
    </>
  );
}

/* ---------- Make a bot, or change its look: its name, its shape and its colour ---------- */

function LookSheet(props: {
  env: BotsEnv;
  bot?: Bot;
  template?: BotTemplate;
  focus?: boolean;
  onClose: () => void;
}) {
  const { env, bot, template } = props;
  const [name, setName] = useState(bot?.name ?? template?.name ?? "");
  const [shape, setShape] = useState<BotShape>(bot?.shape ?? template?.shape ?? "soleil");
  const [color, setColor] = useState<BotColor>(bot?.color ?? template?.color ?? "bleu");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const hero = useRef<MascotApi | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(typing.current), []);
  useEffect(() => {
    if (!props.focus) return;
    const timer = setTimeout(() => {
      field.current?.focus({ preventScroll: true });
      field.current?.select();
    }, 380);
    return () => clearTimeout(timer);
  }, []);
  const clean = name.replace(/\s+/g, " ").trim();
  const save = async () => {
    if (!clean || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (bot) {
        await connection.ask({
          type: "bot.update",
          requestId: newId(),
          botId: bot.id,
          ...(clean !== bot.name ? { name: clean } : {}),
          shape,
          color,
        });
        props.onClose();
        return;
      }
      const final = uniqueName(clean, env.bots);
      const id = await connection.request({
        type: "bot.create",
        requestId: newId(),
        name: final,
        shape,
        color,
        ...(template ? { template: template.id } : {}),
      });
      props.onClose();
      if (id) env.go({ v: "chat", botId: id });
      notify(botsText("created", final));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <div className="bnw" style={tintOf(color) as CSSProperties}>
      <div className="bnh">
        <button className="gb glass press" aria-label={tr("close")} onClick={props.onClose}>
          <Bzi n="x" />
        </button>
        <h3>{bot ? botsText("editBot") : botsText("createNewBot")}</h3>
      </div>
      <div className="bnhero">
        <BotMascot
          bot={{ shape, color }}
          big
          inherit
          live={bot ? "idle" : "hero"}
          onApi={(api) => {
            hero.current = api;
          }}
        />
      </div>
      <input
        ref={field}
        className="bnname"
        value={name}
        placeholder={botsText("nameBot")}
        autoComplete="off"
        maxLength={20}
        aria-label={botsText("botName")}
        enterKeyHint="done"
        disabled={busy}
        onChange={(e) => {
          setName(e.target.value);
          const h = hero.current;
          if (!h) return;
          h.hop(1.6);
          h.look(0, 0.13, 900);
          h.eye(false);
          clearTimeout(typing.current);
          typing.current = setTimeout(() => {
            if (field.current?.value.trim()) hero.current?.eye(true);
          }, 750);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          }
        }}
      />
      <div className="bngrid">
        {shapes().map((s) => (
          <button
            key={s.id}
            className="press"
            aria-pressed={shape === s.id}
            aria-label={s.label()}
            onClick={() => {
              setShape(s.id);
              navigator.vibrate?.(5);
            }}
          >
            <BotMascot bot={{ shape: s.id, color }} inherit ring />
          </button>
        ))}
      </div>
      <div className="bncol">
        {COLORS.map(([id, label]) => (
          <button
            key={id}
            className="press"
            aria-pressed={color === id}
            aria-label={label()}
            style={{ "--bc": `var(--bk-${id})` } as CSSProperties}
            onClick={() => {
              setColor(id);
              hero.current?.tint();
              navigator.vibrate?.(5);
            }}
          />
        ))}
      </div>
      {error && (
        <p className="bnerr" role="alert">
          {error}
        </p>
      )}
      <button className="bngo press" disabled={!clean || busy} onClick={() => void save()}>
        {bot ? botsText("save") : botsText("create")}
      </button>
    </div>
  );
}

/* ---------- Templates: the app's, then the user's own ---------- */

function TemplatesSheet(props: {
  env: BotsEnv;
  onClose: () => void;
  onPick: (template: BotTemplate) => void;
}) {
  const [list, setList] = useState<BotTemplate[]>();
  useEffect(() => {
    let alive = true;
    void connection
      .whenOpen()
      .then(() => connection.ask({ type: "bot.templates", requestId: newId() }))
      .then((reply) => alive && setList(reply.templates), failed);
    return () => {
      alive = false;
    };
  }, []);
  const ours = list?.filter((t) => t.builtin) ?? [];
  const mine = list?.filter((t) => !t.builtin) ?? [];
  const card = (t: BotTemplate) => (
    <button className="bzif tp" onClick={() => props.onPick(t)}>
      <BotMascot bot={t} />
      <div>
        <b>{t.name}</b>
        <p>{t.description}</p>
      </div>
    </button>
  );
  return (
    <div className="bnw inf">
      <div className="bnh l">
        <button className="gb glass press" aria-label={tr("close")} onClick={props.onClose}>
          <Bzi n="x" />
        </button>
        <h3>{tr("botTemplates")}</h3>
      </div>
      {ours.length > 0 && (
        <div className="bzifc">
          {ours.map((t) => (
            <div key={t.id}>{card(t)}</div>
          ))}
        </div>
      )}
      {mine.length > 0 && (
        <>
          <div className="bzlabt">{botsText("myTemplates")}</div>
          <div className="bzifc">
            {mine.map((t) => (
              <div key={t.id} className="bzifw">
                {card(t)}
                <button
                  aria-label={botsText("removeTemplate", t.name)}
                  onClick={() =>
                    props.env.confirm({
                      title: botsText("removeTemplate2", t.name),
                      text: botsText("botsAlreadyMadeStay"),
                      action: tr("remove"),
                      run: async () => {
                        await connection.request({
                          type: "bot.templateDelete",
                          requestId: newId(),
                          templateId: t.id,
                        });
                        setList((now) => now?.filter((x) => x.id !== t.id));
                      },
                    })
                  }
                >
                  <Bzi n="trash" />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/* ---------- About the hidden ones ---------- */

function HiddenInfo(props: { onClose: () => void }) {
  const it = (icon: "ok" | "eyeoff" | "undo", title: string, text: string) => (
    <div className="bzif">
      <Bzi n={icon} />
      <div>
        <b>{title}</b>
        <p>{text}</p>
      </div>
    </div>
  );
  return (
    <div className="bnw inf">
      <div className="bnh l">
        <button className="gb glass press" aria-label={tr("close")} onClick={props.onClose}>
          <Bzi n="x" />
        </button>
        <h3>{tr("aboutHidden")}</h3>
      </div>
      <div className="bzifc">
        {it("ok", botsText("theyStayActive"), botsText("hiddenBotKeepsWorkingKeeps"))}
        {it(
          "eyeoff",
          botsText("onlyConversationListChanges"),
          botsText("hidingBotRemovesConversationList"),
        )}
        {it("undo", botsText("showAgainAnyTime"), botsText("tapUnhideNextHiddenBot"))}
      </div>
    </div>
  );
}

/* ---------- A routine's runs ---------- */

function History(props: { env: BotsEnv; botId: string; routineId: string }) {
  const { env } = props;
  const now = useRoutines(props.botId, env.routinesRev[props.botId] ?? 0);
  const routine = now?.routines?.find((r) => r.id === props.routineId);
  const runs = routine?.runs ?? [];
  return (
    <div className="sbody">
      {runs.length ? (
        <div className="ins">
          {runs.map((r) => (
            <div key={r.at} className="it ro">
              <span className="tx">{runLabel(r.at)}</span>
              <span className="rt">{r.failed ? botsText("failed2", r.summary) : r.summary}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="bzcap" style={{ margin: "6px 4px 20px" }}>
          {botsText("notRunYet")}
        </p>
      )}
    </div>
  );
}

/* ---------- A bot's library: what it wrote in its folder, opened here ---------- */

type Opened = Extract<Awaited<ReturnType<typeof readBotFile>>, { type: "botFile" }>;
const readBotFile = (botId: string, path: string) =>
  connection.ask({ type: "bot.readFile", requestId: newId(), botId, path });

function Library(props: { bot?: Bot; open: boolean; onClose: () => void }) {
  const { bot, open: shownNow } = props;
  const [files, setFiles] = useState<{ folder: string; files: BotFile[] }>();
  const [opened, setOpened] = useState<Opened | "busy">();
  // Each opening starts on the list, read again.
  useEffect(() => {
    if (!bot || !shownNow) return;
    setOpened(undefined);
    let alive = true;
    void connection
      .whenOpen()
      .then(() => connection.ask({ type: "bot.files", requestId: newId(), botId: bot.id }))
      .then((reply) => alive && setFiles({ folder: reply.folder, files: reply.files }), failed);
    return () => {
      alive = false;
    };
  }, [bot?.id, shownNow]);
  const open = (file: BotFile) => {
    if (!bot) return;
    setOpened("busy");
    readBotFile(bot.id, file.path).then(setOpened, (error: unknown) => {
      setOpened(undefined);
      failed(error);
    });
  };
  const shown = opened && opened !== "busy" ? opened : undefined;
  return (
    <Sheet
      open={shownNow && !!bot}
      onClose={props.onClose}
      title={shown ? shown.name : tr("library")}
      {...(!shown && files?.folder ? { sub: files.folder } : {})}
      {...(shown ? { onBack: () => setOpened(undefined) } : {})}
      tall
    >
      {bot && (
        <div className="sbody">
          {shown ? (
            <div className="bzfile">
              {shown.text !== undefined ? (
                /\.(md|markdown)$/i.test(shown.name) ? (
                  <Markdown text={shown.text} />
                ) : (
                  <pre>{shown.text}</pre>
                )
              ) : shown.url && shown.mime?.startsWith("image/") ? (
                <img src={shown.url} alt={shown.name} />
              ) : shown.url ? (
                <a className="b2 press" href={shown.url} target="_blank" rel="noreferrer">
                  {tr("open")}
                </a>
              ) : (
                <p className="bzcap" style={{ margin: "6px 4px 20px" }}>
                  {botsText("fileDoesntOpenHereS", bot.name)}
                </p>
              )}
            </div>
          ) : files?.files.length ? (
            <div className="ins">
              {files.files.map((f) => (
                <button
                  key={f.path}
                  className="it bzlibf"
                  disabled={opened === "busy"}
                  onClick={() => open(f)}
                >
                  <Bzi n="file" s={20} />
                  <span className="tx">
                    <b>{f.path}</b>
                    <small>
                      {fileSize(f.size)} · {runLabel(f.at)}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            files && (
              <p className="bzcap" style={{ margin: "6px 4px 20px" }}>
                {botsText("filesWritesAppearHere", bot.name)}
              </p>
            )
          )}
        </div>
      )}
    </Sheet>
  );
}

/* ---------- A bot's settings: model, personality, accesses, permissions, computer ---------- */

function Settings(props: { env: BotsEnv; bot: Bot; onDelete: () => void }) {
  const { env, bot } = props;
  const thread = threadOf(env, bot);
  const models = hermesAgent(env)?.models ?? [];
  const routines = useRoutines(bot.id, env.routinesRev[bot.id] ?? 0)?.routines ?? [];
  const [personality, setPersonality] = useState(bot.personality);
  const [pc, setPc] = useState<{ host: string; home?: string; error?: string }>();
  useEffect(() => {
    let alive = true;
    void connection
      .whenOpen()
      .then(() => connection.ask({ type: "bot.settings", requestId: newId(), botId: bot.id }))
      .then(
        (reply) =>
          alive &&
          setPc({
            host: reply.host,
            ...(reply.home ? { home: reply.home } : {}),
            ...(reply.error ? { error: reply.error } : {}),
          }),
        () => undefined,
      );
    return () => {
      alive = false;
    };
  }, [bot.id]);
  const full = thread?.permissionMode === "full";
  const savePersonality = () => {
    if (personality.trim() === bot.personality.trim()) return;
    update(bot.id, { personality }).then(() => notify(botsText("personalitySaved")), failed);
  };
  const row = (label: string, right: React.ReactNode) => (
    <div className="it ro">
      <span className="tx">{label}</span>
      {right}
    </div>
  );
  return (
    <div className="sbody bnw set bzset" style={tintOf(bot.color) as CSSProperties}>
      <div className="gl2">{tr("model")}</div>
      {models.length ? (
        <div className="chips wrap">
          {models.map((m) => (
            <button
              key={m.id}
              aria-pressed={thread?.model === m.id}
              onClick={() => update(bot.id, { model: m.id }).catch(failed)}
            >
              {m.name}
            </button>
          ))}
        </div>
      ) : (
        <p className="bzcap" style={{ margin: "0 4px 22px" }}>
          {botsText("hermesHasntGivenModelsYet")}
        </p>
      )}
      <div className="gl2">{botsText("personality")}</div>
      <div className="bpi">
        <textarea
          className="sta"
          rows={3}
          value={personality}
          maxLength={4000}
          placeholder={botsText("keepsWatchWebSumsUp")}
          aria-label={botsText("personality")}
          onChange={(e) => setPersonality(e.target.value)}
          onBlur={savePersonality}
        />
      </div>
      <div className="gl2">{botsText("whatCanUse")}</div>
      <div className="ins">
        {BOT_ACCESSES.map((access) => {
          const [name, icon] = ACCESS[access];
          const label = name();
          const on = bot.accesses.includes(access);
          return (
            <div key={access} className="it ro">
              <span className="ic">
                <I n={icon} s={18} />
              </span>
              <span className="tx">{label}</span>
              <button
                className="tog"
                role="switch"
                aria-checked={on}
                aria-label={label}
                disabled={!!bot.main && access !== "moonagentic"}
                onClick={() => {
                  navigator.vibrate?.(5);
                  const next = on
                    ? bot.accesses.filter((a) => a !== access)
                    : [...bot.accesses, access];
                  update(bot.id, { accesses: next }).catch(failed);
                }}
              />
            </div>
          );
        })}
      </div>
      {bot.main && (
        <p className="bzcap" style={{ margin: "-12px 4px 22px" }}>
          {botsText("hermessOtherAccessSetHermes")}
        </p>
      )}
      <div className="gl2">{botsText("permissions")}</div>
      <div className="seg">
        <button
          aria-pressed={!full}
          onClick={() => update(bot.id, { permission: "ask" }).catch(failed)}
        >
          <I n="hand" s={16} />
          {botsText("askMe")}
        </button>
        <button
          className="f"
          aria-pressed={full}
          onClick={() => update(bot.id, { permission: "full" }).catch(failed)}
        >
          <I n="bolt" s={16} />
          {tr("fullAccess")}
        </button>
      </div>
      {routines.length > 0 && (
        <>
          <div className="gl2">Routines</div>
          <div className="ins">
            {routines.map((r) => (
              <div key={r.id}>
                {row(r.name, <span className="rt">{scheduleText(r.when)}</span>)}
              </div>
            ))}
          </div>
        </>
      )}
      <div className="gl2">{botsText("pc")}</div>
      <div className="ins">
        {row(botsText("runs"), <span className="rt">{pc?.host ?? "…"}</span>)}
        {row(
          botsText("hermesProfile"),
          <span className="rt">
            <span className="mono">{bot.profile}</span>
          </span>,
        )}
        {bot.main &&
          row(
            "Discord",
            env.hermes?.gateway?.running ? (
              <span className="okp">{tr("connected")}</span>
            ) : (
              <span className="rt">{env.hermes?.gateway ? tr("stopped") : "…"}</span>
            ),
          )}
      </div>
      {pc?.error && (
        <p className="bzcap" style={{ margin: "-12px 4px 22px" }}>
          {pc.error}
        </p>
      )}
      {bot.main ? (
        <div className="ins">
          <button className="it" onClick={() => env.openSettings("hermes")}>
            <span className="tx">{tr("hermesSettings")}</span>
            <I n="right" s={15} />
          </button>
        </div>
      ) : (
        <div className="ins">
          <button className="it dng" onClick={props.onDelete}>
            <span className="tx">{botsText("deleteBot")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------- A bot's section of the list ---------- */

function Section(props: { env: BotsEnv; bot: Bot; onDone: () => void }) {
  const { env, bot } = props;
  const taken = [...new Set(env.bots.flatMap((b) => (b.section ? [b.section] : [])))].sort((a, b) =>
    a.localeCompare(b, region()),
  );
  const [name, setName] = useState("");
  const put = (section: string | null) => {
    update(bot.id, { section })
      .then(() =>
        notify(section ? botsText("moved", bot.name, section) : botsText("sectionRemoved")),
      )
      .catch(failed);
    props.onDone();
  };
  const clean = name.replace(/\s+/g, " ").trim();
  return (
    <div className="sbody">
      <label className="fld">
        <input
          value={name}
          maxLength={40}
          placeholder={botsText("sectionName")}
          aria-label={botsText("newSectionName")}
          autoComplete="off"
          enterKeyHint="done"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && clean) {
              e.preventDefault();
              put(clean);
            }
          }}
        />
      </label>
      {taken.length > 0 && (
        <div className="chips wrap" style={{ marginBottom: 22 }}>
          {taken.map((s) => (
            <button key={s} aria-pressed={bot.section === s} onClick={() => put(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
      <div className="cfa">
        <button className="b2 press" disabled={!clean} onClick={() => put(clean)}>
          {botsText("createSection")}
        </button>
        {bot.section && (
          <button className="b2 soft press" onClick={() => put(null)}>
            {botsText("remove", bot.section)}
          </button>
        )}
      </div>
    </div>
  );
}
