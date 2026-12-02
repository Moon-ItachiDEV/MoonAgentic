// A bot's menu: from a long press on it in the lists, with its last words above; or from « … »
// on its conversation and its profile, hanging from the button.
import type { Bot } from "@moonagentic/protocol";
import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { connection, newId } from "../connection.ts";
import { copyDiagnosticText } from "../diagnostics.ts";
import { BotMascot } from "./BotMascot.tsx";
import { askCompose } from "./data.ts";
import { botById, type BotsEnv, threadOf } from "./env.ts";
import { type BotIconName, Bzi } from "./icons.tsx";
import { failed, notify } from "./toast.ts";
import { chatFrom, type BotView } from "./view.ts";

interface Row {
  k: string;
  label: string;
  icon: BotIconName;
  red?: boolean;
  run: () => void;
}

/** Asks before deleting a bot: its memory and routines go with it. */
export function askDeleteBot(env: BotsEnv, bot: Bot, view: BotView): void {
  env.confirm({
    title: `Supprimer ${bot.name} ?`,
    text: "Sa mémoire et ses routines partent avec lui. Son dossier reste sur le PC.",
    action: "Supprimer",
    run: async () => {
      await connection.request({ type: "bot.delete", requestId: newId(), botId: bot.id });
      if (view.v !== "home" && view.v !== "hidden" && view.botId === bot.id) {
        env.go({ v: "home" });
      }
      notify(`${bot.name} supprimé`);
    },
  });
}

/** Keeps the bot as a template, offered when a bot is made. */
export function shareBot(bot: Bot): void {
  connection
    .ask({ type: "bot.share", requestId: newId(), botId: bot.id })
    .then(() => notify(`Modèle de ${bot.name} ajouté aux modèles`), failed);
}

const update = (botId: string, change: Record<string, unknown>) =>
  connection.ask({ type: "bot.update", requestId: newId(), botId, ...change }).catch(failed);

export function BotMenu(props: {
  env: BotsEnv;
  view: BotView;
  botId: string;
  chat: boolean;
  onClose: () => void;
}) {
  const { env, view, onClose } = props;
  const bot = botById(env, props.botId);
  const [more, setMore] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState(300);
  useLayoutEffect(() => {
    if (card.current) setCardHeight(card.current.offsetHeight);
  }, [bot?.id]);
  if (!bot) return null;
  const thread = threadOf(env, bot);
  const act = (run: () => void) => () => {
    onClose();
    run();
  };
  const item = (row: Row) => (
    <button key={row.k} className={`bzmi${row.red ? " red" : ""}`} onClick={act(row.run)}>
      <Bzi n={row.icon} />
      <span>{row.label}</span>
    </button>
  );
  const rename = () => env.openSheet({ k: "edit", botId: bot.id, focus: true });
  const library = () => env.openSheet({ k: "lib", botId: bot.id });
  const remove = () => askDeleteBot(env, bot, view);

  const unread = !!thread?.unread;
  const unreadRow: Row = {
    k: "unread",
    label: unread ? "Marquer comme lu" : "Marquer comme non lu",
    icon: "unread",
    run: () => void update(bot.id, { unread: !unread }),
  };

  if (props.chat) {
    const rows: Row[] = [];
    if (view.v !== "profile") {
      rows.push({
        k: "prof",
        label: "Voir le profil",
        icon: "prof",
        run: () => env.go({ v: "profile", botId: bot.id, ...fromOf(view) }),
      });
    }
    rows.push(unreadRow);
    if (!bot.main) rows.push({ k: "ren", label: "Renommer", icon: "ren", run: rename });
    rows.push(
      {
        k: "find",
        label: "Rechercher dans la conversation",
        icon: "find",
        run: () => {
          askCompose(bot.id, { search: true });
          if (view.v !== "chat") env.go(chatFrom(view, bot.id));
        },
      },
      { k: "lib", label: "Bibliothèque", icon: "lib", run: library },
      { k: "tpl", label: "Partager comme modèle…", icon: "share", run: () => shareBot(bot) },
    );
    if (!bot.main)
      rows.push({ k: "del", label: "Supprimer", icon: "trash", red: true, run: remove });
    return (
      <>
        <div className="bzscrim clear" onClick={onClose} />
        <div className="bzctx chat" role="menu" aria-label={`Actions de ${bot.name}`}>
          <div className="bzmenu">{rows.map(item)}</div>
        </div>
      </>
    );
  }

  const rows: Row[] = [
    unreadRow,
    {
      k: "pin",
      label: bot.pinned ? "Désépingler" : "Épingler",
      icon: "pin",
      run: () =>
        void update(bot.id, { pinned: !bot.pinned }).then(() =>
          notify(bot.pinned ? `${bot.name} désépinglé` : `${bot.name} épinglé`),
        ),
    },
    {
      k: "sec",
      label: "Nouvelle section",
      icon: "sec",
      run: () => env.openSheet({ k: "sec", botId: bot.id }),
    },
    { k: "tpl", label: "Partager comme modèle…", icon: "share", run: () => shareBot(bot) },
  ];
  if (!bot.main) {
    rows.push(
      { k: "ren", label: "Renommer", icon: "ren", run: rename },
      {
        k: "hide",
        label: bot.hidden ? "Ne plus masquer" : "Masquer",
        icon: "eyeoff",
        red: !bot.hidden,
        run: () => {
          const hide = !bot.hidden;
          void update(bot.id, { hidden: hide });
          // The last hidden one shown again: their page has nothing left to show.
          if (!hide && view.v === "hidden" && !env.bots.some((b) => b.hidden && b.id !== bot.id)) {
            env.go({ v: "home" });
          }
        },
      },
    );
  }
  return (
    <>
      <div className="bzscrim" onClick={onClose} />
      <div
        className={`bzctx${more ? " sub" : ""}`}
        style={{ "--ch": `${cardHeight}px` } as CSSProperties}
        role="menu"
        aria-label={`Actions de ${bot.name}`}
      >
        <div className="bzprev" ref={card}>
          <div className="bzph">
            <BotMascot bot={bot} />
            <b>{bot.name}</b>
          </div>
          {thread?.summary && (
            <div className="bzpb">
              <div className="bzm">
                <span className="bzclamp">{thread.summary}</span>
              </div>
            </div>
          )}
        </div>
        <div className="bzmenu">
          <div className="bzmr">
            {rows.map(item)}
            <button className="bzmi" aria-expanded={more} onClick={() => setMore(!more)}>
              <Bzi n="dots" />
              <span>Plus</span>
              <Bzi n="chev" />
            </button>
          </div>
          <div className="bzsub" inert={!more}>
            <button className="bzmi bzsh" onClick={() => setMore(false)}>
              <Bzi n="dots" />
              <span>Plus</span>
              <Bzi n="chevd" />
            </button>
            <i className="bzsep" />
            {item({
              k: "copy",
              label: "Copier l'ID",
              icon: "copy",
              run: () => {
                // Where the browser lends no clipboard at all, the ID is said instead.
                void copyDiagnosticText(bot.profile).then((copied) =>
                  notify(copied ? "ID copié" : `ID : ${bot.profile}`),
                );
              },
            })}
            {!bot.main &&
              item({ k: "del", label: "Supprimer", icon: "trash", red: true, run: remove })}
          </div>
        </div>
      </div>
    </>
  );
}

/** Where the bot's conversation was opened from, kept by its other pages. */
export const fromOf = (view: BotView): { from?: string } =>
  view.v !== "home" && view.v !== "hidden" && view.from ? { from: view.from } : {};
