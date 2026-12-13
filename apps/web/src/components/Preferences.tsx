import { tr } from "../i18n/text.ts";
// Réglages › Préférences: the models of each role with their backup, the favorites of the
// composer's wheel, and how much work runs at once. Every value is real and takes effect at once.
import {
  type AgentChoice,
  type AgentInfo,
  type CoordinatorSettings,
  DEFAULT_MAX_TURNS,
  DEFAULT_PARALLEL,
  type Favorites,
  MAX_MAX_TURNS,
  MAX_PARALLEL,
  type Role,
  ROLES,
  type RoleSlot,
  rolePick,
} from "@moonagentic/protocol";
import { useState } from "react";
import { connection } from "../connection.ts";
import { modelNameOf } from "../model-label.ts";
import { parseRouteValue, routeChoices, routeValue } from "../route-choices.ts";
import { type Choice, ChoiceRow } from "../v2/ChoiceRow.tsx";
import { PrefPage, PrefRow, PrefSection } from "../v2/Pref.tsx";
import { ModelFavorites } from "./ModelFavorites.tsx";

/** Each role as the user reads it, with what it does. */
export const ROLE_TEXT: Record<Role, { title: string; text: string }> = {
  orchestrateur: {
    get title() {
      return tr("orchestrator");
    },
    get text() {
      return tr("orchestratorHint");
    },
  },
  builder: {
    get title() {
      return tr("builder");
    },
    get text() {
      return tr("builderHint");
    },
  },
  reviewer: {
    get title() {
      return tr("reviewer");
    },
    get text() {
      return tr("reviewerHint");
    },
  },
  recherche: {
    get title() {
      return tr("searchTitle");
    },
    get text() {
      return tr("researcherHint");
    },
  },
  tests: {
    get title() {
      return tr("ops");
    },
    get text() {
      return tr("opsHint");
    },
  },
  redaction: {
    get title() {
      return tr("writing");
    },
    get text() {
      return tr("writerHint");
    },
  },
};

/** The values of a role's menu that are not a model: its default, and « Aucun ». */
const DEFAULT = "";
const NONE = "none";
/**
 * A role's first model left unset on purpose: each new project asks who coordinates it, and
 * the work of another role goes to the coordinator's own agent.
 */
const mainNone = (role: Role) =>
  role === "orchestrateur" ? tr("perProject") : tr("coordinatorAgent");

/** A model's name as its agent gives it, else its agent's name. */
function nameOf(agents: AgentInfo[], choice: AgentChoice): string {
  const agent = agents.find((a) => a.id === choice.agentId);
  return modelNameOf(agent?.models, choice.model) ?? agent?.name ?? choice.agentId;
}

/** One slot of a role: its menu of models in a pastille, its default first. */
function RoleSelect(props: {
  role: Role;
  slot: RoleSlot;
  agents: AgentInfo[];
  favorites: Favorites;
  settings: CoordinatorSettings;
}) {
  const { role, slot, agents, settings } = props;
  const [all, setAll] = useState(false);
  const set = settings.roles?.[role]?.[slot];
  const pick = rolePick(settings, role, slot, agents);
  // The default as it would be now, whatever the user set.
  const byDefault = rolePick({}, role, slot, agents).choice;
  const current = set === null ? undefined : (set ?? (pick.byDefault ? undefined : pick.choice));
  const { groups, favoritesOnly } = routeChoices(agents, props.favorites, current, all);
  const title = ROLE_TEXT[role].title;
  const label = slot === "main" ? tr("modelFor", title) : tr("fallbackFor", title);
  const choices: Choice[] = [
    {
      value: DEFAULT,
      label: byDefault ? tr("defaultNamed", nameOf(agents, byDefault)) : tr("byDefault"),
    },
    ...(slot === "backup" ? [{ value: NONE, label: tr("none") }] : []),
    // The orchestrator may be picked for each new project, when its coordinator starts; the
    // work of another role may go to the coordinator's own agent.
    ...(slot === "main" ? [{ value: NONE, label: mainNone(role) }] : []),
    ...groups.flatMap((g) =>
      g.options.map((o) => ({ value: o.value, label: o.label, group: g.agent.name })),
    ),
  ];
  const value =
    set === null ? NONE : current ? routeValue(current.agentId, current.model) : DEFAULT;
  const shown =
    set === null
      ? slot === "main"
        ? mainNone(role)
        : tr("none")
      : pick.choice
        ? nameOf(agents, pick.choice)
        : slot === "backup"
          ? tr("none")
          : mainNone(role);
  return (
    <ChoiceRow
      title={title}
      label={label}
      value={value}
      shown={shown}
      choices={choices}
      pill={{ muted: !pick.choice }}
      {...(favoritesOnly || all
        ? {
            more: {
              label: all ? tr("favorites") : tr("all"),
              on: all,
              toggle: () => setAll((on) => !on),
            },
          }
        : {})}
      onPick={(picked) => {
        const to = picked === NONE || picked === DEFAULT ? undefined : parseRouteValue(picked);
        connection.send({
          type: "coordinator.setRole",
          role,
          slot,
          ...(to ? { agentId: to.agentId } : {}),
          ...(to?.model ? { model: to.model } : {}),
          ...(picked === NONE ? { none: true as const } : {}),
        });
      }}
    />
  );
}

/** A number set with − and +, between its bounds. */
function Stepper(props: {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <span className="stpr" role="group" aria-label={props.label}>
      <button
        aria-label={tr("fewer")}
        disabled={props.value <= 1}
        onClick={() => props.onChange(props.value - 1)}
      >
        −
      </button>
      <b key={props.value} className="bump">
        {props.value}
      </b>
      <button
        aria-label={tr("more")}
        disabled={props.value >= props.max}
        onClick={() => props.onChange(props.value + 1)}
      >
        +
      </button>
    </span>
  );
}

export function Preferences(props: {
  agents: AgentInfo[];
  favorites: Favorites;
  coordinator: CoordinatorSettings;
}) {
  const { agents, favorites, coordinator } = props;
  return (
    <PrefPage text={tr("rolesHint")}>
      <PrefSection title={tr("roleModels")} text={tr("fallbackHint")}>
        {ROLES.map((role) => (
          <PrefRow
            key={role}
            className="wrap"
            title={ROLE_TEXT[role].title}
            text={ROLE_TEXT[role].text}
          >
            <RoleSelect
              role={role}
              slot="main"
              agents={agents}
              favorites={favorites}
              settings={coordinator}
            />
            <span className="then">{tr("thenUse")}</span>
            <RoleSelect
              role={role}
              slot="backup"
              agents={agents}
              favorites={favorites}
              settings={coordinator}
            />
          </PrefRow>
        ))}
      </PrefSection>
      <ModelFavorites agents={agents} favorites={favorites} />
      <PrefSection title={tr("concurrent")}>
        <PrefRow title={tr("parallelThreads")} text={tr("perProjectHint")}>
          <Stepper
            label={tr("parallelThreads")}
            value={coordinator.parallel ?? DEFAULT_PARALLEL}
            max={MAX_PARALLEL}
            onChange={(parallel) => connection.send({ type: "coordinator.setParallel", parallel })}
          />
        </PrefRow>
        <PrefRow title={tr("concurrentTurns")} text={tr("acrossApp")}>
          <Stepper
            label={tr("serverTurns")}
            value={coordinator.maxTurns ?? DEFAULT_MAX_TURNS}
            max={MAX_MAX_TURNS}
            onChange={(maxTurns) => connection.send({ type: "server.setMaxTurns", maxTurns })}
          />
        </PrefRow>
      </PrefSection>
    </PrefPage>
  );
}
