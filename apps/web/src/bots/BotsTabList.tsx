import { tr } from "../i18n/text.ts";
// The bots shown above the phone's « Bots » tab. Fetched on its own with the bots' styles, so
// the home page does not carry the mascots.
import type { Bot, Thread } from "@moonagentic/protocol";
import { useMemo } from "react";
import { BotMascot } from "./BotMascot.tsx";
import { rowLine, tabBots } from "./model.ts";
import "./bots.css";

export default function BotsTabList(props: {
  bots: readonly Bot[];
  threads: readonly Thread[];
  onOpenBot: (id: string) => void;
}) {
  const rows = useMemo(() => tabBots(props.bots, props.threads), [props.bots, props.threads]);
  return (
    <>
      {rows.map((row) => {
        const line = rowLine(row);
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
              {line.text && <small className={line.quiet ? "bzwk" : undefined}>{line.text}</small>}
            </span>
            {row.thread?.unread && !row.thread.archived && (
              <span className="cur" role="img" aria-label={tr("unread")} />
            )}
          </button>
        );
      })}
    </>
  );
}
