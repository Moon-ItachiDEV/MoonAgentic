import { clockLabel, date as calendarDate } from "../i18n/locale.ts";
import { tr } from "../i18n/text.ts";
import { reducedMotion } from "../access/reading.ts";
// « Nouvelle tâche »: a note, a day, an hour wheel, a few plain rows. A page pushed from the
// right on a phone, a small window on wider screens.
import type { PlannerPriority, Project } from "@moonagentic/protocol";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { I } from "../v2/I.tsx";
import { Pi } from "./icons.tsx";
import {
  type Draft,
  dayName,
  dayStart,
  draftDay,
  type PnItem,
  PRIORITY_LABEL,
  repeatChoices,
  cap,
} from "./model.ts";
import { Mi, type PopSpec } from "./PnPop.tsx";

/** The height of one notch of the wheel. */
const NOTCH = 34;
const two = (n: number): string => String(n).padStart(2, "0");
const calm = (): boolean => reducedMotion();

export interface ModelOption {
  agentId: string;
  model: string;
  label: string;
}

/**
 * The wheel is a cylinder: each notch sits on its curve (it steps back, tightens toward the
 * edge, leans), and the further from the centre the more it blurs and fades. Worked out on
 * each scroll, for the notches in sight only.
 */
function curve(column: HTMLElement & { _range?: [number, number] }): void {
  const notches = column.children as HTMLCollectionOf<HTMLElement>;
  const n = notches.length;
  const y = column.scrollTop / NOTCH;
  const small = column.clientHeight < 140;
  const step = small ? 0.5 : 0.34;
  const radius = NOTCH / step;
  const far = small ? 1.9 : 3.1;
  const a = Math.max(0, Math.floor(y - far) - 1);
  const b = Math.min(n - 1, Math.ceil(y + far) + 1);
  const was = column._range;
  if (was) {
    for (let i = was[0]; i <= was[1]; i++) {
      const notch = notches[i];
      if ((i < a || i > b) && notch) {
        notch.style.transform = "";
        notch.style.opacity = "";
        notch.style.filter = "";
      }
    }
  }
  column._range = [a, b];
  for (let i = a; i <= b; i++) {
    const notch = notches[i];
    if (!notch) continue;
    const d = i - y;
    const m = Math.abs(d);
    if (m > far) {
      notch.style.transform = "";
      notch.style.opacity = "0";
      notch.style.filter = "";
      continue;
    }
    const angle = d * step;
    const ty = radius * Math.sin(angle) - d * NOTCH;
    const tz = radius * (1 - Math.cos(angle));
    notch.style.transform = `perspective(520px) translate3d(0,${ty.toFixed(2)}px,${(-tz).toFixed(2)}px) rotateX(${(-angle * 57.3).toFixed(1)}deg)`;
    notch.style.opacity =
      m < 0.5 ? "" : Math.max(0, 1 - (m - 0.5) * (small ? 0.5 : 0.3)).toFixed(3);
    notch.style.filter =
      m < 0.5 ? "" : `blur(${Math.min(3, (m - 0.5) * (small ? 1.5 : 1.05)).toFixed(2)}px)`;
  }
}

function Wheel(props: {
  count: number;
  /** Hours or minutes: each leans toward the colon between them. */
  unit: "h" | "m";
  value: number;
  label: string;
  /** Changes when the wheel comes into sight: it is set on its value again. */
  shown: boolean;
  onChange: (value: number) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const quiet = useRef(false);
  const dragged = useRef(false);
  const stopDrag = useRef<(() => void) | null>(null);
  const value = useRef(props.value);
  value.current = props.value;
  useEffect(() => () => stopDrag.current?.(), []);
  // Set on the draft's hour when it shows; after that the wheel writes to the draft.
  useLayoutEffect(() => {
    const column = el.current;
    if (!column || !props.shown) return;
    quiet.current = true;
    column.scrollTop = value.current * NOTCH;
    curve(column);
    const frame = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        quiet.current = false;
      }),
    );
    return () => cancelAnimationFrame(frame);
  }, [props.shown]);
  const to = (i: number, smooth = true) =>
    el.current?.scrollTo({
      top: Math.max(0, Math.min(props.count - 1, i)) * NOTCH,
      behavior: smooth && !calm() ? "smooth" : "auto",
    });
  return (
    <div
      ref={el}
      className="pnwc"
      data-w={props.unit}
      role="listbox"
      tabIndex={0}
      aria-label={props.label}
      onScroll={(event) => {
        const column = event.currentTarget;
        curve(column);
        if (quiet.current) return;
        const i = Math.max(0, Math.min(props.count - 1, Math.round(column.scrollTop / NOTCH)));
        if (i !== value.current) props.onChange(i);
      }}
      onKeyDown={(event) => {
        const by = (
          {
            ArrowUp: -1,
            ArrowDown: 1,
            PageUp: -5,
            PageDown: 5,
            Home: -props.count,
            End: props.count,
          } as Record<string, number>
        )[event.key];
        if (!by) return;
        event.preventDefault();
        to(Math.round(event.currentTarget.scrollTop / NOTCH) + by);
      }}
      // With a mouse the wheel is pulled like with a finger. Followed on the window, without
      // capturing the pointer: a plain click must still reach the notch under it.
      onPointerDown={(event) => {
        if (event.pointerType !== "mouse" || event.button) return;
        stopDrag.current?.();
        const column = event.currentTarget;
        const start = { y: event.clientY, top: column.scrollTop, moved: false };
        const move = (e: PointerEvent) => {
          const dy = e.clientY - start.y;
          if (!start.moved && Math.abs(dy) < 4) return;
          start.moved = true;
          column.classList.add("drag");
          column.scrollTop = start.top - dy;
        };
        const cleanup = () => {
          removeEventListener("pointermove", move);
          removeEventListener("pointerup", up);
          removeEventListener("pointercancel", up);
          column.classList.remove("drag");
          stopDrag.current = null;
        };
        const up = () => {
          cleanup();
          if (!start.moved) return;
          dragged.current = true;
          setTimeout(() => {
            dragged.current = false;
          }, 60);
          to(Math.round(column.scrollTop / NOTCH));
        };
        stopDrag.current = cleanup;
        addEventListener("pointermove", move);
        addEventListener("pointerup", up);
        addEventListener("pointercancel", up);
      }}
    >
      {Array.from({ length: props.count }, (_, i) => (
        <button
          key={i}
          role="option"
          tabIndex={-1}
          aria-selected={i === props.value}
          className={i === props.value ? "on" : undefined}
          onClick={() => !dragged.current && to(i)}
        >
          {two(i)}
        </button>
      ))}
    </div>
  );
}

const Check = ({ on }: { on: boolean }) => (
  <span className="pnck">{on && <Pi n="check" s={18} w={2} />}</span>
);

export function Priority({ level, className }: { level: PlannerPriority; className?: string }) {
  return (
    <span className={`pnpri ${level[0]}${className ? ` ${className}` : ""}`}>
      <i />
      {PRIORITY_LABEL[level]}
    </span>
  );
}

export function PlanForm(props: {
  init: Draft;
  now: number;
  /** A window (iPad, computer) rather than the phone's page. */
  roomy: boolean;
  projects: readonly Project[];
  /** The tasks another one can leave after. */
  running: readonly PnItem[];
  models: readonly ModelOption[];
  busy: boolean;
  projectDot: (project: Project) => ReactNode;
  onClose: () => void;
  onSubmit: (draft: Draft) => void;
  onPick: (spec: PopSpec | null) => void;
}) {
  const { now, roomy } = props;
  const [draft, setDraft] = useState(props.init);
  // On iPad and computer the wheel stays folded: the window must stay small.
  const [wheel, setWheel] = useState(!roomy);
  const note = useRef<HTMLTextAreaElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const set = (patch: Partial<Draft>) => {
    props.onPick(null);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const ready = draft.text.trim().length > 0;
  const submit = () => {
    if (!ready) return note.current?.focus();
    if (!props.busy) props.onSubmit(draft);
  };
  // The rows that come with a date, or leave with it, fade in.
  const undated = draft.undated;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (calm()) return;
    for (const row of body.current?.querySelector(".pnls")?.children ?? []) {
      row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
    }
  }, [undated]);

  const project = props.projects.find((p) => p.id === draft.projectId);
  const after = draft.after ? props.running.find((x) => x.task?.id === draft.after) : undefined;
  const day = draftDay(draft, now);
  const hh = Number(draft.hour.slice(0, 2));
  const mm = Number(draft.hour.slice(3));
  const repeats = repeatChoices(draft, now);
  const model = props.models.find((m) => m.agentId === draft.agentId && m.model === draft.model);
  const pick =
    (width: number, content: () => ReactNode) => (event: React.MouseEvent<HTMLElement>) =>
      props.onPick({ anchor: event.currentTarget, width, content: content(), top: true });
  const row = (
    label: string,
    value: ReactNode,
    open: (e: React.MouseEvent<HTMLElement>) => void,
    off = false,
  ) => (
    <button className={`pnlr press${off ? " off" : ""}`} aria-haspopup="menu" onClick={open}>
      <span>{label}</span>
      <b>{value}</b>
      <Pi n="chev" s={16} w={2} />
    </button>
  );
  const days = () => (
    <>
      {Array.from({ length: 7 }, (_, o) => {
        const d = new Date(dayStart(now, o));
        return (
          <Mi
            key={o}
            label={
              o > 1
                ? `${cap(calendarDate(d, { weekday: "long" }))} ${d.getDate()}`
                : dayName(o, now)
            }
            right={<Check on={!draft.undated && day === o} />}
            onClick={() => set({ undated: false, day: o })}
          />
        );
      })}
      <div className="psep" />
      <Mi
        label={tr("undated")}
        right={<Check on={draft.undated} />}
        onClick={() => set({ undated: true, after: undefined })}
      />
    </>
  );
  const ok = (
    <button
      className={`pnok press${ready ? " on" : ""}`}
      aria-disabled={!ready || props.busy}
      onClick={submit}
    >
      <span>{draft.undated ? tr("add") : tr("scheduleTask")}</span>
    </button>
  );
  return (
    <>
      <div className="pnph eg">
        <span>
          <button className="gb glass press" aria-label={tr("back")} onClick={props.onClose}>
            <Pi n="left" s={21} w={1.9} />
          </button>
        </span>
        <b className="pntt">{tr("newTaskTitle")}</b>
        <span>{roomy ? null : ok}</span>
      </div>
      <div className="sbody pnsb eg" ref={body}>
        <div className="pnnote">
          <textarea
            ref={note}
            className="sta"
            rows={2}
            maxLength={4000}
            placeholder={tr("askWork")}
            aria-label={tr("taskDescription")}
            value={draft.text}
            onChange={(event) => setDraft((d) => ({ ...d, text: event.target.value }))}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
            }}
          />
        </div>
        <div className="pnls">
          {draft.undated ? (
            <>
              {row(tr("day"), tr("undated"), pick(264, days))}
              <div className="pnprw" role="radiogroup" aria-label={tr("priority")}>
                <span>{tr("priority")}</span>
                <div className="pnprs">
                  {(["low", "medium", "high"] as const).map((level) => (
                    <button
                      key={level}
                      className={`pnprb press${draft.priority === level ? " on" : ""}`}
                      role="radio"
                      aria-checked={draft.priority === level}
                      onClick={() => set({ priority: level })}
                    >
                      <Priority level={level} />
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <>
              {row(tr("day"), dayName(day, now), pick(264, days), !!draft.after)}
              <button
                className={`pnlr pnhr press${draft.after ? " off" : ""}${wheel ? " open" : ""}`}
                aria-expanded={wheel}
                onClick={() => setWheel((w) => !w)}
              >
                <span>{tr("hour")}</span>
                <b>{clockLabel(draft.hour)}</b>
                <Pi n="chev" s={16} w={2} />
              </button>
              <div className={`pnwl${draft.after ? " off" : ""}${wheel ? "" : " shut"}`}>
                <Wheel
                  count={24}
                  unit="h"
                  value={hh}
                  label={tr("hour")}
                  shown={wheel}
                  onChange={(h) => setDraft((d) => ({ ...d, hour: `${two(h)}${d.hour.slice(2)}` }))}
                />
                <span className="pnwx">:</span>
                <Wheel
                  count={60}
                  unit="m"
                  value={mm}
                  label={tr("minutes")}
                  shown={wheel}
                  onChange={(m) =>
                    setDraft((d) => ({ ...d, hour: `${d.hour.slice(0, 3)}${two(m)}` }))
                  }
                />
              </div>
              {row(
                tr("repeat"),
                repeats.find(([r]) => r === draft.repeat)?.[1] ?? tr("never"),
                pick(264, () =>
                  repeats.map(([r, label]) => (
                    <Mi
                      key={label}
                      label={label}
                      right={<Check on={draft.repeat === r} />}
                      onClick={() => set({ repeat: r })}
                    />
                  )),
                ),
                !!draft.after,
              )}
              {props.running.length > 0 &&
                row(
                  tr("afterTask"),
                  after ? after.title : roomy ? tr("noneFeminine") : tr("noTask"),
                  pick(308, () => (
                    <>
                      <Mi
                        label={tr("noTask")}
                        right={<Check on={!draft.after} />}
                        onClick={() => set({ after: undefined })}
                      />
                      {props.running.map((x) => (
                        <Mi
                          key={x.key}
                          label={x.title}
                          right={<Check on={draft.after === x.task?.id} />}
                          onClick={() =>
                            set({
                              after: x.task?.id,
                              repeat: undefined,
                              projectId: x.projectId ?? draft.projectId,
                            })
                          }
                        />
                      ))}
                    </>
                  )),
                )}
            </>
          )}
        </div>
        <div className="pnls">
          {row(
            tr("project"),
            project ? (
              <>
                {props.projectDot(project)}
                {project.name}
              </>
            ) : (
              tr("none")
            ),
            pick(264, () =>
              props.projects.map((p) => (
                <Mi
                  key={p.id}
                  icon={<span className="pnck">{props.projectDot(p)}</span>}
                  label={p.name}
                  right={<Check on={draft.projectId === p.id} />}
                  onClick={() => set({ projectId: p.id })}
                />
              )),
            ),
          )}
          {row(
            tr("model"),
            model?.label ?? tr("automatic"),
            pick(280, () => (
              <>
                <Mi
                  label={tr("automatic")}
                  right={<Check on={!model} />}
                  onClick={() => set({ agentId: undefined, model: undefined })}
                />
                {props.models.map((m) => (
                  <Mi
                    key={`${m.agentId}:${m.model}`}
                    label={m.label}
                    right={<Check on={m === model} />}
                    onClick={() => set({ agentId: m.agentId, model: m.model })}
                  />
                ))}
              </>
            )),
          )}
          {row(
            tr("access"),
            draft.access === "full" ? tr("fullAccess") : tr("askMe"),
            pick(280, () => (
              <>
                <Mi
                  icon={<I n="bolt" s={20} />}
                  label={tr("fullAccess")}
                  right={<Check on={draft.access === "full"} />}
                  onClick={() => set({ access: "full" })}
                />
                <Mi
                  icon={<I n="hand" s={20} />}
                  label={tr("askMe")}
                  right={<Check on={draft.access !== "full"} />}
                  onClick={() => set({ access: "ask" })}
                />
              </>
            )),
          )}
        </div>
      </div>
      {roomy && (
        <div className="pnft eg">
          <button className="pnok no press" onClick={props.onClose}>
            {tr("cancel")}
          </button>
          {ok}
        </div>
      )}
    </>
  );
}
