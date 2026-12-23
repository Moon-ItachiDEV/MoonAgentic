import { appText } from "./i18n/messages/app.ts";
import type { AgentInfo, Favorites } from "@moonagentic/protocol";
import { findModel, isNeonOrchestrator } from "./default-models.ts";

/** A model to start the favorites from, with what the app already uses it for. */
export interface FavoriteSuggestion {
  agentId: string;
  model: string;
  /** What the app picks it for by default, in the user's words. */
  roles: string[];
}

/**
 * Who the app picks by default, in the order the wheel would show them: the project
 * coordinator (`coordinatorDefault`), then the conversations started outside any project
 * (`looseDefault`).
 */
const PICKS: { role: string; test: (text: string) => boolean }[] = [
  {
    get role() {
      return appText("projectCoordinator");
    },
    test: isNeonOrchestrator,
  },
  {
    get role() {
      return appText("conversationsOutsideProjects");
    },
    test: (t) => /hydrogen/i.test(t),
  },
];

/**
 * The models the app already picks by default, among the ones the agents said they offer:
 * nothing is suggested before an agent gave its list. Favorites already starred are left out.
 */
export function favoriteSuggestions(
  agents: AgentInfo[],
  favorites: Favorites,
): FavoriteSuggestion[] {
  const out: FavoriteSuggestion[] = [];
  for (const { role, test } of PICKS) {
    const pick = findModel(agents, test);
    if (!pick?.model || (favorites[pick.agentId] ?? []).includes(pick.model)) continue;
    const same = out.find((s) => s.agentId === pick.agentId && s.model === pick.model);
    if (same) same.roles.push(role);
    else out.push({ agentId: pick.agentId, model: pick.model, roles: [role] });
  }
  return out;
}
