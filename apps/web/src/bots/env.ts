// What every page of the bots is given: the server's state, and the ways to move between pages.
import type { AgentInfo, Bot, BotTemplate, HermesStatus, Thread } from "@moonagentic/protocol";
import type { ReactNode } from "react";
import type { Confirmation } from "../components/ConfirmDialog.tsx";
import type { SettingsSection } from "../router.ts";
import type { BotView } from "./view.ts";

/** A sheet over the bots' pages. */
export type BotSheet =
  | { k: "new"; template?: BotTemplate }
  | { k: "edit"; botId: string; focus?: boolean }
  | { k: "tpl" }
  | { k: "hidinfo" }
  | { k: "hist"; botId: string; routineId: string }
  | { k: "lib"; botId: string }
  | { k: "set"; botId: string }
  | { k: "sec"; botId: string };

export interface BotsEnv {
  bots: Bot[];
  threads: Thread[];
  agents: AgentInfo[];
  hermes: HermesStatus | null;
  routinesRev: Record<string, number>;
  /** The server has said what it holds: a bot not in the list is gone, not coming. */
  ready: boolean;
  online: boolean;
  /** The side bar is always there: no menu button. */
  wide: boolean;
  /** Goes to a page of the bots. */
  go: (view: BotView) => void;
  /** Goes back from the page shown. */
  back: () => void;
  /** The menu of a bot: from a long press (`chat` false), or from « … » on its pages. */
  openCtx: (botId: string, chat: boolean) => void;
  openSheet: (sheet: BotSheet) => void;
  confirm: (confirmation: Confirmation) => void;
  /** Opens the side bar, on a phone. */
  menu: () => void;
  /** What the bot's conversation waits for from the user: its questions and permissions. */
  decision: (thread: Thread) => ReactNode;
  openSettings: (section: SettingsSection) => void;
}

/** A bot and its conversation. */
export const botById = (env: Pick<BotsEnv, "bots">, id: string): Bot | undefined =>
  env.bots.find((b) => b.id === id);

export const threadOf = (
  env: Pick<BotsEnv, "threads">,
  bot: Bot | undefined,
): Thread | undefined => (bot ? env.threads.find((t) => t.id === bot.threadId) : undefined);

/** Hermes, the agent every bot runs on. */
export const hermesAgent = (env: Pick<BotsEnv, "agents">): AgentInfo | undefined =>
  env.agents.find((a) => a.id === "hermes");

/** Says something, then lets it go: a short line at the bottom of the screen. */
export { notify as toast } from "./toast.ts";
