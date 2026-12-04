// What the phone's « Bots » tab lists above it: a few bots, then « Tous les bots ». Fetched on
// its own with the bots' styles, so the home page does not carry the mascots.
import type { Bot, Thread } from "@moonagentic/protocol";
import { useMemo } from "react";
import { BotMascot } from "./BotMascot.tsx";
import { BotsNavIcon } from "./icons.tsx";
import { rowLine, tabBots } from "./model.ts";
import "./bots.css";

export default function BotsTabList(props: {
  bots: readonly Bot[];
  threads: readonly Thread[];
  onOpenBot: (id: string) => void;
  onOpenBots: () => void;
}) {
  const rows = useMemo(() => tabBots(props.bots, props.threads), [props.bots, props.threads]);
  return (
    <>
      {rows.map((row) => {
        const line = rowLine(row).text;
        return (
          <button
            key={row.bot.id}
            className="pi2 tbb"
            role="menuitem"
            onClick={() => props.onOpenBot(row.bot.id)}
          >
            <BotMascot bot={row.bot} />
            <span className="nm">
              {row.bot.name}
              {line && <small>{line}</small>}
            </span>
            {row.thread?.unread && !row.thread.archived && (
              <span className="cur" role="img" aria-label="Non lu" />
            )}
          </button>
        );
      })}
      <button className="pi2 add" role="menuitem" onClick={props.onOpenBots}>
        <BotsNavIcon s={19} />
        <span className="nm">Tous les bots</span>
      </button>
    </>
  );
}
