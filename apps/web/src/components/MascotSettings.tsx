import { settingsText } from "../i18n/messages/settings.ts";
import { tr } from "../i18n/text.ts";
import {
  type AgentInfo,
  MASCOT_COLORS,
  MASCOT_SHAPES,
  type Mascot as MascotChoice,
} from "@moonagentic/protocol";
import { useState } from "react";
import { connection } from "../connection.ts";
import { MASCOT_COLOR_NAMES, MASCOT_SHAPE_NAMES } from "../mascot.ts";
import { defineMoonMascot } from "../moon-mascot.ts";
import { pageSight } from "../visibility.ts";
import { I } from "../v2/I.tsx";
import { Sheet } from "../v2/Sheet.tsx";

// The app's own sight of the page: the desktop window hidden in the tray counts as unseen.
defineMoonMascot(pageSight);

/**
 * Settings › Mascottes: each agent's moon, its shape and colour, kept by the server for every
 * device. The moon rests here: its other faces only show what an agent really does.
 */
export function MascotSettings({ agents: all }: { agents: AgentInfo[] }) {
  // Only Hermes and the user's Hermes bots have a moon.
  const agents = all.filter((a) => a.mascotAllowed);
  const [picked, setPicked] = useState<string>();
  const agent = agents.find((a) => a.id === picked);
  const mascot = agent?.mascot;
  if (!agents.length) return null;

  const choose = (next: MascotChoice | null) =>
    agent && connection.send({ type: "agent.setMascot", agentId: agent.id, mascot: next });

  return (
    <>
      <div className="gl2">
        {tr("agents")}
        <small>{settingsText("moonMovesNextEachAgent")}</small>
      </div>
      <div className="ins">
        {agents.map((a) => (
          <button key={a.id} className="it mjr" onClick={() => setPicked(a.id)}>
            {a.mascot && (
              <span className="mjm" data-moon={a.mascot.color}>
                <moon-mascot
                  shape={a.mascot.shape}
                  color={a.mascot.color}
                  expression="idle"
                  label={settingsText("winkMascot")}
                />
              </span>
            )}
            <span className="tx">{a.name}</span>
            <span className="rt">
              {a.mascot ? MASCOT_SHAPE_NAMES[a.mascot.shape] : tr("noneFeminine")}
              <I n="right" s={15} />
            </span>
          </button>
        ))}
      </div>
      <Sheet open={!!agent} onClose={() => setPicked(undefined)} title={agent?.name ?? ""}>
        <div className="sbody">
          {mascot && agent && (
            <div className="mprev" data-moon={mascot.color}>
              <moon-mascot
                shape={mascot.shape}
                color={mascot.color}
                expression="idle"
                label={settingsText("wink", agent.name)}
              />
            </div>
          )}
          <div className="gl2">{settingsText("shape")}</div>
          <div className="ins">
            <div className="msh" role="group" aria-label={settingsText("shape")}>
              <button aria-pressed={!mascot} onClick={() => choose(null)}>
                <span>
                  <I n="x" s={18} />
                </span>
                {tr("noneFeminine")}
              </button>
              {MASCOT_SHAPES.map((shape) => (
                <button
                  key={shape}
                  aria-pressed={mascot?.shape === shape}
                  onClick={() => choose({ shape, color: mascot?.color ?? "ice" })}
                >
                  <span data-moon={mascot?.color ?? "ice"}>
                    <moon-mascot
                      shape={shape}
                      color={mascot?.color ?? "ice"}
                      expression="idle"
                      label={settingsText("winkMascot")}
                    />
                  </span>
                  {MASCOT_SHAPE_NAMES[shape]}
                </button>
              ))}
            </div>
          </div>
          <div className="gl2">{settingsText("tint")}</div>
          <div className="ins">
            <div className="mtw" role="group" aria-label={settingsText("color")}>
              {MASCOT_COLORS.map((color) => (
                <button
                  key={color}
                  data-moon={color}
                  aria-pressed={mascot?.color === color}
                  disabled={!mascot}
                  onClick={() => mascot && choose({ shape: mascot.shape, color })}
                >
                  <i />
                  <span>{MASCOT_COLOR_NAMES[color]}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </Sheet>
    </>
  );
}
