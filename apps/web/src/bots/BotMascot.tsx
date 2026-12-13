import { useReducedMotion } from "../access/reading.ts";
// A bot's mascot: its shape, its colour and its two eyes. Hermes himself, the one of Discord,
// keeps his picture: the only bot that does.
import type { BotColor, BotShape } from "@moonagentic/protocol";
import { type CSSProperties, useEffect, useLayoutEffect, useRef } from "react";
import { HERMES_AVATAR } from "../hermes.ts";
import { animate, type MascotApi, type MascotKind } from "./motion.ts";
import { eyesOf, type MascotSize, poseOf, shapeOf, tintOf } from "./shapes.ts";

export interface MascotLook {
  shape: BotShape;
  color: BotColor;
  /** Hermes himself: his picture. */
  main?: boolean;
}

/** The two eyes: bars, or arcs when it smiles. */
function Eyes() {
  return (
    <>
      <g className="e-bars">
        <rect x="-.285" y="-.2" width=".17" height=".4" rx=".085" />
        <rect x=".115" y="-.2" width=".17" height=".4" rx=".085" />
      </g>
      <g className="e-arcs">
        <path d="M-.325 .1a.125 .125 0 0 1 .25 0" />
        <path d="M.075 .1a.125 .125 0 0 1 .25 0" />
      </g>
    </>
  );
}

export function BotMascot(props: {
  bot: MascotLook;
  /** Big: centred and straight (a page's hero); otherwise small, leaning, looking up. */
  big?: boolean;
  /** One of the sheet's grid: it is ringed when picked. */
  ring?: boolean;
  /** It smiles. */
  arcs?: boolean;
  /** Its colour comes from around it (`--bc`), as on the sheet where it is being picked. */
  inherit?: boolean;
  /** It lives: blinks, leans, looks around; `hero` is born first, `think` is at work. */
  live?: MascotKind;
  /** Its controls, once it lives. */
  onApi?: (api: MascotApi | null) => void;
  className?: string;
}) {
  const { bot, big, live } = props;
  const size: MascotSize = big ? "big" : props.ring ? "ic" : "av";
  const el = useRef<HTMLSpanElement>(null);
  const api = useRef<MascotApi | null>(null);
  // A living mascot writes its own shape and eyes: what is drawn first stays React's, then
  // changes go through its controls, so React never puts back what the animation moved.
  const drawn = useRef(bot.shape);
  const shapeNow = useRef(bot.shape);
  shapeNow.current = bot.shape;
  const onApi = useRef(props.onApi);
  useLayoutEffect(() => {
    onApi.current = props.onApi;
  });
  const lessMotion = useReducedMotion();
  const alive = !!live && !bot.main;
  useEffect(() => {
    const span = el.current;
    if (!alive || !live || !span) return;
    const run = animate(span, live, size, shapeNow.current);
    api.current = run.api;
    onApi.current?.(run.api);
    return () => {
      run.stop();
      api.current = null;
      onApi.current?.(null);
    };
  }, [alive, live, size, lessMotion]);
  useEffect(() => {
    api.current?.set(bot.shape);
  }, [bot.shape]);

  const style = props.inherit ? undefined : (tintOf(bot.color) as CSSProperties);
  const extra = props.className ? ` ${props.className}` : "";
  if (bot.main) {
    return (
      <span className={`bl hav${big ? " big" : ""}${extra}`}>
        <img src={HERMES_AVATAR} alt="" draggable={false} />
      </span>
    );
  }
  const shown = alive ? drawn.current : bot.shape;
  const info = shapeOf(shown);
  const eye = eyesOf(shown, size);
  return (
    <span
      ref={el}
      className={`bl${big ? " big" : ""}${props.arcs ? " arcs" : ""}${extra}`}
      data-em={size}
      data-sh={shown}
      style={style}
    >
      <svg viewBox="-1.25 -1.25 2.5 2.5" aria-hidden="true">
        <g className="blb" transform={big ? undefined : `rotate(${poseOf(shown, size)})`}>
          {props.ring && (
            <>
              <path className="blo2" d={info.d} />
              <path className="blo1" d={info.d} />
            </>
          )}
          <path className="blp" d={info.d} />
          <g
            className="ble"
            transform={`translate(${eye[0]} ${eye[1]}) rotate(${eye[2]}) scale(${eye[3]})`}
          >
            <Eyes />
          </g>
        </g>
        <circle className="bls" r="0" />
        <circle className="bls" r="0" />
      </svg>
    </span>
  );
}
