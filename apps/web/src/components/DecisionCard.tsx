import { tr } from "../i18n/text.ts";
import { permissionText } from "../i18n/messages/permission.ts";
import { stamp, useLocale } from "../i18n/locale.ts";
import type { AgentInfo, QuestionAnswer, Thread } from "@moonagentic/protocol";
import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { connection, newId } from "../connection.ts";
import { useTemporaryDrafts } from "../use-temporary-drafts.ts";
import {
  answerText,
  cardKey,
  type Choice,
  permissionChoices,
  permissionScope,
  stillPending,
  stillAsking,
  questionRevision,
  questionChoices,
  refusal,
  type Wait,
} from "../decision.ts";
import { leave, placeBar, reshape } from "../decision-motion.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { I } from "../v2/I.tsx";
import { touchScreen } from "../touch.ts";

const PREV = <I n="left" s={16} />;
const NEXT = <I n="right" s={16} />;
const ENTER = <I n="up" s={16} />;
const OPEN = <I n="up" s={16} />;
const CHECK = <I n="check" s={14} />;

// Too narrow for preview tiles side by side: one preview, of the row picked.
const NARROW = "(max-width: 640px)";
const narrowQuery = typeof matchMedia === "function" ? matchMedia(NARROW) : undefined;
const useNarrow = () =>
  useSyncExternalStore(
    (changed) => {
      narrowQuery?.addEventListener("change", changed);
      return () => narrowQuery?.removeEventListener("change", changed);
    },
    () => narrowQuery?.matches ?? false,
  );

/** A real move of a mouse, not a row sliding under one that stays still. */
const moved = (e: ReactPointerEvent) =>
  e.pointerType === "mouse" && (e.movementX !== 0 || e.movementY !== 0);

/** Below this, with the keyboard up, the card leaves no room for the conversation. */
const CRAMPED_HEIGHT = 700;

/**
 * True while the user types outside the card on a touch screen whose keyboard leaves little
 * of it: the card then folds to one line, so the conversation stays in sight (audit N27).
 */
function useCramped(): boolean {
  const [cramped, setCramped] = useState(false);
  useEffect(() => {
    if (!touchScreen()) return;
    const look = () => {
      const typing = document.activeElement?.matches(
        "textarea, input:not([type=checkbox], [type=radio], [type=button], [type=submit])",
      );
      const inCard = document.activeElement?.closest(".dc");
      const height = window.visualViewport?.height ?? innerHeight;
      setCramped(!!typing && !inCard && height < CRAMPED_HEIGHT);
    };
    // A field left for another is told before the other has the focus.
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    };
    look();
    document.addEventListener("focusin", look);
    document.addEventListener("focusout", later);
    window.visualViewport?.addEventListener("resize", look);
    addEventListener("resize", look);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", look);
      document.removeEventListener("focusout", later);
      window.visualViewport?.removeEventListener("resize", look);
      removeEventListener("resize", look);
    };
  }, []);
  return cramped;
}

/** Where the user is in one wait: the row lit, and the answers given so far. */
interface Progress {
  id: string;
  hi: number;
  /** The question being asked, of a wait that asks several. */
  step: number;
  answers: QuestionAnswer[];
  /** A question taking several options: those ticked so far. */
  picked: string[];
  editing: boolean;
  other: string;
}
/** How long a request is too new for a key pressed outside the card to answer it. */
const FRESH = 800;
/**
 * How long an answer the server is known to have gets for its request to leave the screen.
 * A request still there after that was not taken: the card shows it again.
 */
const SETTLE_MS = 5_000;

/** Answers already sent from this tab, kept across view changes so a wait cannot be answered twice while reconnecting. */
const answeredWaits = new Map<string, string>();

/** Whether an answer sent for this wait still keeps it off the card; prunes expired entries. */
const answered = (waitId: string): boolean => {
  const sendId = answeredWaits.get(waitId);
  if (!sendId) return false;
  if (connection.waitsForConfirmation(sendId)) return true;
  const at = connection.confirmedSince(sendId);
  if (at !== undefined && Date.now() - at < SETTLE_MS) return true;
  answeredWaits.delete(waitId);
  return false;
};

const requestKey = (w: Wait) => JSON.stringify([w.threadId, w.id, w.at, w.kind]);
// A revised form is a new choice, even when the agent reuses an identifier.
// Keep full question text only in the current card, never in the answer cache.
const draftKey = (w: Wait) =>
  w.kind === "question" ? requestKey(w) + w.via + questionRevision(w.questions) : requestKey(w);

const fresh = (id: string): Progress => ({
  id,
  hi: 0,
  step: 0,
  answers: [],
  picked: [],
  editing: false,
  other: "",
});

/**
 * What agents wait on the user for, just above the composer: a permission request or a
 * question at a time, with a pager when several wait. Rows are picked with a click, with
 * 1–9, or with the arrows and Enter; « Plus tard » folds the card to one line.
 * It knows nothing of the composer: it only sits above it.
 */
export function DecisionCard(props: {
  waits: Wait[];
  /** The thread on screen: its own waits need no way to open it. */
  threadId: string;
  threads: Thread[];
  agents: AgentInfo[];
  onOpenThread: (threadId: string, itemId: string) => void;
}) {
  // Answered here, a wait leaves at once, before the server says so: no second answer. Its
  // answer may die with the connection: once the server has it, or it went again, a request
  // still there comes back.
  useLocale();
  const pressed = useRef<HTMLButtonElement | null>(null);
  const [, tick] = useState(0);
  const waits = props.waits.filter((w) => !answered(requestKey(w)));
  const settling = waits.length < props.waits.length;
  useEffect(() => {
    if (!settling) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [settling]);
  const [details, setDetails] = useState<string>();
  const [current, setCurrent] = useState<string>();
  // « Plus tard » folds the requests that wait now: one that comes after opens the card again.
  const [later, setLater] = useState<ReadonlySet<string>>(new Set());
  const cramped = useCramped();
  // Reopened while the keyboard is up, it stays open until the keyboard goes.
  const [roomAnyway, setRoomAnyway] = useState(false);
  useEffect(() => {
    if (!cramped) setRoomAnyway(false);
  }, [cramped]);
  const squeezed = cramped && !roomAnyway;
  const folded = waits.length > 0 && (squeezed || waits.every((w) => later.has(draftKey(w))));
  const setFolded = (on: boolean) => {
    // Put off or taken back by the user, the card shrinks to its line or grows from it; folded
    // because the keyboard came up, it folds at once.
    morphFrom.current = card.current?.offsetHeight ?? 0;
    setLater(new Set(on ? waits.map(draftKey) : []));
    // Put off again, it folds as the keyboard asks: a request that comes after stays folded.
    if (on) setRoomAnyway(false);
    else if (squeezed) setRoomAnyway(true);
  };
  const [drafts, setDrafts] = useState(() => new Map<string, Progress>());
  const [permission, setPermission] = useState<Progress>(fresh(""));
  useTemporaryDrafts(
    [...drafts.values(), permission].filter(
      (p) => p.other.trim() || p.answers.length || p.picked.length,
    ).length,
  );
  // A question answered or withdrawn elsewhere must not leave a draft behind.
  useEffect(() => {
    const pending = new Set(props.waits.filter((w) => w.kind === "question").map(draftKey));
    setDrafts((all) => {
      const kept = [...all].filter(([key]) => pending.has(key));
      return kept.length === all.size ? all : new Map(kept);
    });
  }, [props.waits]);
  const narrow = useNarrow();
  const card = useRef<HTMLElement>(null);
  const rowList = useRef<HTMLDivElement>(null);
  /** The card's height before « Plus tard » or a tap on its line, to grow or shrink from. */
  const morphFrom = useRef(0);
  /** The card's height before the pager turned, and which way. */
  const slide = useRef<{ from: number; dir: number } | null>(null);
  const own = useRef<HTMLInputElement>(null);
  /** When the request on the card came up: a key already on its way is not an answer to it. */
  const since = useRef({ id: "", at: 0 });

  const page = Math.max(
    0,
    waits.findIndex((w) => requestKey(w) === current),
  );
  const wait = waits[page];
  // Two agents can offer identically named choices with the same option id.
  // Never reuse a focused field or a pressed button for a different request.
  const key = wait?.kind === "question" ? draftKey(wait) : undefined;
  const waitId =
    wait?.kind === "permission"
      ? JSON.stringify([
          wait.threadId,
          wait.id,
          wait.at,
          wait.title,
          wait.options.map((o) => [o.optionId, o.kind, o.name, o.scope]),
        ])
      : (key ?? "");

  // Only questions have drafts. Permissions keep their single, transient row selection.
  const progress = key ? drafts.get(key) : permission;
  const p = wait && progress?.id === waitId ? progress : fresh(waitId);
  const setProgress = (next: Progress) => {
    if (!key) return setPermission(next);
    if (permission.id) setPermission(fresh(""));
    setDrafts((all) => new Map(all).set(key, next));
  };
  const set = (change: Partial<Progress>) => setProgress({ ...p, ...change });

  const question = wait?.kind === "question" ? wait.questions[p.step] : undefined;
  const choices: Choice[] = !wait
    ? []
    : wait.kind === "permission"
      ? permissionChoices(wait.options)
      : question
        ? questionChoices(question)
        : [];
  // A permission is answered in the user's own words by refusing it, then saying why.
  const hasOwn = wait?.kind === "question" || (!!wait && !!refusal(wait.options));
  const rows = choices.length + (hasOwn ? 1 : 0);
  const multi = !!question?.multi;
  const previews = choices.some((c) => c.preview);
  const layout = !previews ? "rows" : narrow || choices.length > 4 ? "detail" : "tiles";

  const done = (completed: Wait, sendId: string) => {
    answeredWaits.set(requestKey(completed), sendId);
    while (answeredWaits.size > 200) {
      const oldest = answeredWaits.keys().next().value;
      if (oldest === undefined) break;
      answeredWaits.delete(oldest);
    }
    // If the server refuses the answer and the wait comes back after SETTLE_MS, start fresh.
    if (key) {
      setDrafts((all) => {
        const next = new Map(all);
        next.delete(key);
        return next;
      });
    } else setPermission(fresh(""));
    tick((n) => n + 1);
  };

  /** Sends the whole answer of a question: every step's picks and words. */
  const answer = (
    w: Extract<Wait, { kind: "question" }>,
    answers: QuestionAnswer[],
    index: number,
  ) => {
    if (w.via === "form" && !stillAsking(connection.getState().questions, w))
      return connection.notify(permissionText("changed"));
    const sendId = newId();
    const ok =
      w.via === "form"
        ? connection.send({
            type: "question.respond",
            threadId: w.threadId,
            itemId: w.id,
            answers,
            sendId,
          })
        : connection.send({
            type: "thread.send",
            threadId: w.threadId,
            text: answerText(w.questions, answers),
            sendId,
          });
    if (ok) {
      leave(card.current, index);
      done(w, sendId);
    }
  };

  /** One question answered: the next one of the same wait, or the answer goes out. */
  const commit = (given: QuestionAnswer, index: number) => {
    if (wait?.kind !== "question") return;
    const answers = [...p.answers, given];
    if (p.step + 1 < wait.questions.length) {
      leave(card.current, index);
      setProgress({ ...fresh(waitId), step: p.step + 1, answers });
    } else answer(wait, answers, index);
  };

  const pick = (index: number) => {
    if (!wait) return;
    const choice = choices[index];
    if (!choice) {
      if (index === choices.length && hasOwn) set({ hi: index, editing: true });
      return;
    }
    if (wait.kind === "permission") {
      if (!stillPending(connection.getState().requests, wait, choice.value))
        return connection.notify(permissionText("changed"));
      const sendId = newId();
      const ok = connection.send({
        type: "permission.respond",
        threadId: wait.threadId,
        itemId: wait.id,
        optionId: choice.value,
        sendId,
      });
      if (ok) {
        leave(card.current, index);
        done(wait, sendId);
      }
    } else if (multi) {
      const on = p.picked.includes(choice.value);
      set({
        hi: index,
        picked: on ? p.picked.filter((v) => v !== choice.value) : [...p.picked, choice.value],
      });
    } else {
      commit({ picks: [choice.value] }, index);
    }
  };

  /** The user's own words: an answer of their own, or why a permission is refused. */
  const sayOwn = () => {
    const text = p.other.trim();
    if (!wait || !text) return;
    if (wait.kind === "question")
      return commit({ picks: multi ? p.picked : [], text }, choices.length);
    const no = refusal(wait.options);
    if (!no) return;
    // The agent is still in its turn when it is refused: the server sends the words once
    // that turn is over.
    if (!stillPending(connection.getState().requests, wait, no.optionId))
      return connection.notify(permissionText("changed"));
    const sendId = newId();
    const ok = connection.send({
      type: "permission.respond",
      threadId: wait.threadId,
      itemId: wait.id,
      optionId: no.optionId,
      followUp: text,
      sendId,
    });
    if (ok) {
      leave(card.current, choices.length);
      done(wait, sendId);
    }
  };

  const confirm = () => {
    if (p.hi === choices.length && hasOwn) return set({ editing: true });
    if (multi && p.picked.length) return commit({ picks: p.picked }, -1);
    pick(p.hi);
  };

  const turn = (by: number) => {
    const next = waits[(page + by + waits.length) % waits.length];
    if (!next || (wait && requestKey(next) === requestKey(wait))) return;
    slide.current = { from: card.current?.offsetHeight ?? 0, dir: by > 0 ? 1 : -1 };
    setCurrent(requestKey(next));
  };

  useEffect(() => {
    if (p.editing) own.current?.focus();
  }, [p.editing, p.id, p.step]);
  useEffect(() => {
    since.current = { id: waitId, at: Date.now() };
    setDetails(undefined);
    pressed.current = null;
    const body = card.current?.querySelector<HTMLElement>(".dcb");
    if (body) body.scrollTop = 0;
  }, [waitId]);

  // Keys act from the card, from the empty composer, or with nothing focused: never while
  // the user types, nor from a menu or a dialog that has its own keys. From outside the
  // card a key may be the first of a message, so it never answers a permission from the
  // composer, a request of another thread, or one that has only just come up.
  const keys = useRef<(event: KeyboardEvent) => void>(() => undefined);
  keys.current = (event) => {
    if (
      !wait ||
      details === waitId ||
      folded ||
      event.defaultPrevented ||
      card.current?.style.display === "none"
    )
      return;
    if (card.current?.closest("[inert]")) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    const target = event.target as HTMLElement | null;
    const inside = !!target && !!card.current?.contains(target);
    if (!inside) {
      if (document.querySelector(".scrim, [aria-modal]")) return;
      const isTextarea = target instanceof HTMLTextAreaElement;
      const ownComposer =
        isTextarea &&
        target.value === "" &&
        !!props.threadId &&
        target.dataset.threadId === props.threadId;
      if (isTextarea) {
        if (!ownComposer) return;
      } else {
        if (target !== document.body && target !== null) return;
        // Two conversations side by side: when nothing is focused, only the first active card listens.
        const firstActive = [...document.querySelectorAll(".dc")].find(
          (el) => !el.closest("[inert]") && (el as HTMLElement).style.display !== "none",
        );
        if (firstActive !== card.current) return;
      }
      if (wait.threadId !== props.threadId) return;
      if (ownComposer && wait.kind === "permission") return;
      if (since.current.id !== waitId || Date.now() - since.current.at < FRESH) return;
    } else if (target === own.current || target?.closest(".scope-link")) return;
    const action = cardKey(event.key, Math.min(rows, 9), waits.length);
    if (!action) return;
    // Enter and the arrows on one of the card's own buttons do what that button does.
    if (inside && target instanceof HTMLButtonElement && action.do === "confirm") return;
    event.preventDefault();
    event.stopPropagation();
    if (action.do === "pick") pick(action.index);
    else if (action.do === "move") {
      const hi = (p.hi + action.by + rows) % rows;
      set({ hi, editing: false });
      rowList.current
        ?.querySelectorAll<HTMLElement>(".opt")
        [hi]?.scrollIntoView({ block: "nearest" });
    } else if (action.do === "page") turn(action.by);
    else if (action.do === "confirm") confirm();
    else setFolded(true);
  };
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keys.current(event);
    document.addEventListener("keydown", listen, true);
    return () => document.removeEventListener("keydown", listen, true);
  }, []);

  // The grey bar under the lit row: it glides when only the lit row changed, else jumps.
  const shape = `${waitId}:${p.step}:${layout}:${folded}:${p.editing}:${rows}`;
  const lastShape = useRef("");
  const hiNow = useRef(0);
  hiNow.current = p.hi;
  useLayoutEffect(() => {
    placeBar(rowList.current, p.hi, lastShape.current === shape);
    lastShape.current = shape;
  }, [p.hi, shape]);
  useEffect(() => {
    const list = rowList.current;
    if (!list || typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(() => placeBar(list, hiNow.current, false));
    watch.observe(list);
    return () => watch.disconnect();
  }, [shape]);
  useLayoutEffect(() => {
    const from = morphFrom.current;
    morphFrom.current = 0;
    reshape(card.current, from, 0);
  }, [folded]);
  useLayoutEffect(() => {
    const turned = slide.current;
    slide.current = null;
    if (turned) reshape(card.current, turned.from, turned.dir);
  }, [waitId]);

  if (!wait) return null;

  const thread = props.threads.find((t) => t.id === wait.threadId);
  const project =
    connection.getState().projects.find((p) => p.id === thread?.projectId)?.name ??
    permissionText("projectMissing");
  const agent =
    props.agents.find((a) => a.id === thread?.agentId)?.name ??
    thread?.agentId ??
    permissionText("unknownAgent");
  const elsewhere = wait.threadId !== props.threadId;
  const title =
    wait.kind === "permission" ? wait.title : (question?.question ?? wait.questions[0]?.question);
  const count = waits.length > 1 ? permissionText("of", page + 1, waits.length) : "";

  if (folded) {
    return (
      <button
        ref={card as RefObject<HTMLButtonElement | null>}
        className="dcf press"
        aria-label={permissionText("reopen", title)}
        // As on the open card: the focus stays in the composer, which would fold and move
        // this line from under the press.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setFolded(false)}
      >
        <span className="pill">{permissionText("overToYou")}</span>
        <span className="q">{title}</span>
        {count && <span className="n">{count}</span>}
        {OPEN}
      </button>
    );
  }

  const steps = wait.kind === "question" && wait.questions.length > 1;
  const source = (
    <span>
      {elsewhere && (thread?.title ?? tr("termThread"))}
      {steps &&
        permissionText("progress", elsewhere ? " · " : "", p.step + 1, wait.questions.length)}
    </span>
  );
  const cap = (index: number, on: boolean) => (
    <span className="k">{multi && on ? CHECK : index + 1}</span>
  );
  const name = (choice: Choice) => (
    <span className="on">
      {choice.label}
      {choice.recommended && <span className="rec">{permissionText("recommended")}</span>}
    </span>
  );
  const shown = choices[Math.min(p.hi, choices.length - 1)];

  return (
    <section
      className="dc"
      data-cramped={cramped || undefined}
      ref={card}
      aria-label={permissionText("request", title)}
      // A press on the card leaves the focus where it was: the composer folds when it loses
      // it, and the card would slide from under the finger before the press ends.
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest("input, textarea")) e.preventDefault();
      }}
    >
      <header className="hd">
        <span className="pill">{permissionText("overToYou")}</span>
        {elsewhere ? (
          <button
            className="src"
            title={permissionText("openThread")}
            onClick={() => props.onOpenThread(wait.threadId, wait.id)}
          >
            {source}
          </button>
        ) : (
          <span className="src">{source}</span>
        )}
        <span className="sp" />
        {count && (
          <span className="pg">
            <button
              className="ib press"
              aria-label={permissionText("previous")}
              onClick={() => turn(-1)}
            >
              {PREV}
            </button>
            <span aria-live="polite">{count}</span>
            <button
              className="ib press"
              aria-label={permissionText("next")}
              onClick={() => turn(1)}
            >
              {NEXT}
            </button>
          </span>
        )}
        <button className="later press" onClick={() => setFolded(true)}>
          {permissionText("later")}
        </button>
      </header>
      <div
        className="dcb"
        key={waitId}
        onPointerDownCapture={(e) => {
          pressed.current =
            e.target instanceof Element && e.isPrimary ? e.target.closest("button") : null;
        }}
        onPointerCancelCapture={() => {
          pressed.current = null;
        }}
        onClickCapture={(e) => {
          const started = pressed.current;
          pressed.current = null;
          // Mobile browsers can retarget the synthetic click at touchend
          // after the original button was removed. Keyboard and assistive
          // activations have no pointer sequence and use detail zero.
          if (
            e.detail === 0 ||
            !(e.target instanceof Element) ||
            !e.currentTarget.contains(e.target)
          )
            return;
          const target = e.target.closest("button");
          if (target && target !== started) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        <h3>{title}</h3>
        {wait.kind === "permission" && (
          <>
            <button type="button" className="scope-link press" onClick={() => setDetails(waitId)}>
              <span>
                {project} · {agent}
              </span>
              <b>{permissionText("scope")}</b>
            </button>
            {details === waitId && (
              <Sheet open title={permissionText("scope")} onClose={() => setDetails(undefined)}>
                <div className="detail-page">
                  <h3>
                    {project} · {agent}
                  </h3>
                  <small>
                    {thread?.title} · {stamp(wait.at)}
                  </small>
                  <p>{wait.title}</p>
                  {choices.map((c) => (
                    <div key={c.value} className="detail-card">
                      <h4>{c.label}</h4>
                      <p>{permissionScope(wait.options.find((o) => o.optionId === c.value)!)}</p>
                    </div>
                  ))}
                  <small>{permissionText("receipt")}</small>
                  <button className="b2 soft press" onClick={() => setDetails(undefined)}>
                    {permissionText("back")}
                  </button>
                </div>
              </Sheet>
            )}
          </>
        )}

        {layout === "tiles" && (
          <div className="tiles" style={{ ["--n" as string]: choices.length }}>
            {choices.map((choice, i) => {
              const on = p.picked.includes(choice.value);
              return (
                <button
                  key={choice.value}
                  className={`tile press${p.hi === i ? " hl" : ""}${on ? " on" : ""}`}
                  aria-pressed={multi ? on : undefined}
                  onClick={() => pick(i)}
                >
                  <span className="pv">
                    {choice.preview && <pre>{choice.preview}</pre>}
                    {choice.recommended && (
                      <span className="rec">{permissionText("recommended")}</span>
                    )}
                  </span>
                  <span className="tn">
                    {cap(i, on)}
                    <span>{choice.label}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {layout === "detail" && (
          <div className="pane" aria-live="polite">
            {shown?.preview ? <pre>{shown.preview}</pre> : <span>{permissionText("preview")}</span>}
          </div>
        )}

        <div className="rows" ref={rowList}>
          {layout !== "tiles" && <span className="dcbar" aria-hidden="true" />}
          {layout !== "tiles" &&
            choices.map((choice, i) => {
              const on = p.picked.includes(choice.value);
              const lit = p.hi === i;
              return (
                <button
                  key={choice.value}
                  className={`opt press${lit ? " hl" : ""}${on ? " on" : ""}`}
                  style={{ ["--i" as string]: i }}
                  aria-pressed={multi ? on : undefined}
                  // With one preview at a time, a first tap shows the row's, a second picks it.
                  onClick={() =>
                    layout === "detail" && !lit ? set({ hi: i, editing: false }) : pick(i)
                  }
                  // A mouse that moves lights the row it is over (and shows its preview); a finger
                  // taps. A row sliding under a still mouse lights nothing: Enter from the composer
                  // would answer with it.
                  onPointerMove={(e) => moved(e) && !lit && set({ hi: i })}
                >
                  {cap(i, on)}
                  <span className="ot">
                    {name(choice)}
                    {choice.description && <small>{choice.description}</small>}
                  </span>
                  {layout === "detail" && lit && !multi && (
                    <span className="pick">{permissionText("select")}</span>
                  )}
                </button>
              );
            })}
          {hasOwn &&
            (p.editing ? (
              <form
                className={`opt other${p.hi === choices.length ? " hl" : ""}`}
                onSubmit={(e) => {
                  e.preventDefault();
                  sayOwn();
                }}
              >
                <span className="k">{choices.length + 1}</span>
                <input
                  ref={own}
                  value={p.other}
                  aria-label={permissionText("yourAnswer")}
                  placeholder={
                    wait.kind === "permission"
                      ? permissionText("explain")
                      : permissionText("typeAnswer")
                  }
                  onChange={(e) => set({ other: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key !== "Escape") return;
                    e.stopPropagation();
                    set({ editing: false, other: "" });
                  }}
                />
                <button className="snd press" aria-label={tr("send")} disabled={!p.other.trim()}>
                  {ENTER}
                </button>
              </form>
            ) : (
              <button
                className={`opt other press${p.hi === choices.length ? " hl" : ""}`}
                style={{ ["--i" as string]: choices.length }}
                onPointerMove={(e) =>
                  moved(e) && p.hi !== choices.length && set({ hi: choices.length })
                }
                onClick={() => pick(choices.length)}
              >
                <span className="k">{choices.length + 1}</span>
                {permissionText("other")}
              </button>
            ))}
        </div>
        {multi && (
          <div className="go">
            <span>{permissionText("multiple")}</span>
            <button
              className="b2 ink press"
              disabled={!p.picked.length}
              onClick={() => commit({ picks: p.picked }, -1)}
            >
              {permissionText("confirm")}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
