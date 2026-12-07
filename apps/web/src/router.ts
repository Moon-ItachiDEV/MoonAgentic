import { useSyncExternalStore } from "react";

export type SettingsSection =
  | "general"
  | "notifications"
  | "appearance"
  | "agents"
  | "mascots"
  | "privacy"
  | "preferences"
  | "subscriptions"
  | "mcp"
  | "skills"
  | "memory"
  | "remote"
  | "hermes"
  | "activity";
export const SETTINGS_SECTIONS: SettingsSection[] = [
  "general",
  "notifications",
  "appearance",
  "agents",
  "mascots",
  "privacy",
  "preferences",
  "subscriptions",
  "mcp",
  "skills",
  "memory",
  "remote",
  "hermes",
  "activity",
];

export type Route =
  | { name: "home" }
  /** A project's page, with one of its threads open beside its coordinator when given. */
  | { name: "project"; projectId: string; threadId?: string }
  | { name: "thread"; threadId: string }
  /** Every project of the user's, and where a new one starts. */
  | { name: "projects" }
  /**
   * The pages, images and PDFs the agents made: one project's alone, or, with none given,
   * every project's, grouped by section.
   */
  | { name: "artifacts"; projectId?: string }
  /** The pull requests of the threads, open and merged. */
  | { name: "prs" }
  /** The Planner: its home page, or the agenda of a day. */
  | { name: "planner"; view?: "agenda" }
  /** The bots: their list, or the page of the hidden ones. */
  | { name: "bots"; hidden?: boolean }
  /**
   * A bot's conversation, or its profile, its routines or one of them. `from` says where its
   * conversation was opened from: the hidden ones, or another bot's conversation
   * (`bot:<id>`), where « back » leads; kept with the browser's history, not in the address.
   */
  | {
      name: "bot";
      botId: string;
      page?: BotPage;
      routineId?: string;
      from?: string;
    }
  | { name: "settings"; section: SettingsSection };

export type BotPage = "profile" | "routines" | "routine";

/** What this app keeps with each entry of the browser's history. */
interface Kept {
  /** The address of the entry before, for « back » to go to it rather than add one. */
  prev?: string;
  from?: string;
}
const kept = (): Kept => {
  const state: unknown = history.state;
  return state && typeof state === "object" ? (state as Kept) : {};
};

const parse = (pathname: string, from: unknown = kept().from): Route => {
  const settings = /^\/reglages(?:\/([a-z]+))?$/.exec(pathname);
  if (settings) {
    // « Modèles » and « Coordinateur » were merged into « Préférences »: their old links lead there.
    const asked =
      settings[1] === "models" || settings[1] === "coordinator" ? "preferences" : settings[1];
    const section = SETTINGS_SECTIONS.find((s) => s === asked) ?? "general";
    return { name: "settings", section };
  }
  const match = /^\/t\/([^/]+)$/.exec(pathname);
  try {
    if (match?.[1]) return { name: "thread", threadId: decodeURIComponent(match[1]) };
  } catch {
    // an address no thread can have
  }
  const arts = /^\/p\/([^/]+)\/artefacts$/.exec(pathname);
  try {
    if (arts?.[1]) return { name: "artifacts", projectId: decodeURIComponent(arts[1]) };
  } catch {
    // an address no project can have
  }
  const project = /^\/p\/([^/]+)(?:\/f\/([^/]+))?$/.exec(pathname);
  try {
    if (project?.[1]) {
      return {
        name: "project",
        projectId: decodeURIComponent(project[1]),
        ...(project[2] ? { threadId: decodeURIComponent(project[2]) } : {}),
      };
    }
  } catch {
    // an address no project can have
  }
  const bot = /^\/b\/([^/]+)(?:\/(profil|routines)(?:\/([^/]+))?)?$/.exec(pathname);
  try {
    if (bot?.[1] && !(bot[3] && bot[2] !== "routines")) {
      const page: BotPage | undefined =
        bot[2] === "profil" ? "profile" : bot[3] ? "routine" : bot[2] ? "routines" : undefined;
      return {
        name: "bot",
        botId: decodeURIComponent(bot[1]),
        ...(page ? { page } : {}),
        ...(bot[3] ? { routineId: decodeURIComponent(bot[3]) } : {}),
        ...(typeof from === "string" && from ? { from } : {}),
      };
    }
  } catch {
    // an address no bot can have
  }
  if (pathname === "/bots") return { name: "bots" };
  if (pathname === "/bots/masquees") return { name: "bots", hidden: true };
  if (pathname === "/projets") return { name: "projects" };
  if (pathname === "/artefacts") return { name: "artifacts" };
  if (pathname === "/pull-requests") return { name: "prs" };
  if (pathname === "/planner") return { name: "planner" };
  if (pathname === "/planner/agenda") return { name: "planner", view: "agenda" };
  return { name: "home" };
};

/** The page an address shows; `from` as the browser's history keeps it with that entry. */
export const routeOfPath = (pathname: string, from?: string): Route =>
  parse(pathname, from ?? null);

const listeners = new Set<() => void>();
let current = parse(location.pathname);
window.addEventListener("popstate", () => {
  current = parse(location.pathname, kept().from);
  for (const l of listeners) l();
});

/** The address of a bot's page. */
const botPath = (route: Extract<Route, { name: "bot" }>): string => {
  const at = `/b/${encodeURIComponent(route.botId)}`;
  if (route.page === "profile") return `${at}/profil`;
  if (route.page === "routine" && route.routineId) {
    return `${at}/routines/${encodeURIComponent(route.routineId)}`;
  }
  return route.page ? `${at}/routines` : at;
};

/** The address of a route. */
export const pathOf = (route: Route): string =>
  route.name === "bot"
    ? botPath(route)
    : route.name === "bots"
      ? route.hidden
        ? "/bots/masquees"
        : "/bots"
      : route.name === "thread"
        ? `/t/${encodeURIComponent(route.threadId)}`
        : route.name === "project"
          ? `/p/${encodeURIComponent(route.projectId)}${
              route.threadId ? `/f/${encodeURIComponent(route.threadId)}` : ""
            }`
          : route.name === "settings"
            ? `/reglages/${route.section}`
            : route.name === "projects"
              ? "/projets"
              : route.name === "artifacts"
                ? route.projectId
                  ? `/p/${encodeURIComponent(route.projectId)}/artefacts`
                  : "/artefacts"
                : route.name === "prs"
                  ? "/pull-requests"
                  : route.name === "planner"
                    ? route.view === "agenda"
                      ? "/planner/agenda"
                      : "/planner"
                    : "/";

export function navigate(route: Route, options: { replace?: boolean } = {}): void {
  const path = pathOf(route);
  const from = route.name === "bot" && route.from ? { from: route.from } : {};
  if (path !== location.pathname) {
    if (options.replace) {
      const { prev } = kept();
      history.replaceState({ ...(prev ? { prev } : {}), ...from }, "", path);
    } else history.pushState({ prev: location.pathname, ...from }, "", path);
  } else if (kept().from !== (route.name === "bot" ? route.from : undefined)) {
    const { prev } = kept();
    history.replaceState({ ...(prev ? { prev } : {}), ...from }, "", path);
  }
  current = route;
  for (const l of listeners) l();
}

/**
 * Goes back to `parent`: through the browser's history when it is the page just before, so
 * its own « back » does not come here again; else in place of this page.
 */
export function navigateBack(parent: Route): void {
  if (kept().prev === pathOf(parent) && history.length > 1) history.back();
  else navigate(parent, { replace: true });
}

export function useRoute(): Route {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
