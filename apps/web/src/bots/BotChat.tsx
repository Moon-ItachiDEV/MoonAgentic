import { scheduleText } from "../i18n/messages/server.ts";
import { useLocale } from "../i18n/locale.ts";
// A bot's conversation: what the user and the bot said, the other bots' messages, the cards of
// its missions and routines, and its field, which takes text, voice, photos and files.
import { botsText, botsCount } from "../i18n/messages/bots.ts";
import { tr } from "../i18n/text.ts";
import { queueRevision, type Bot, type Item, type Thread } from "@moonagentic/protocol";
import {
  type CSSProperties,
  memo,
  lazy,
  Suspense,
  useSyncExternalStore,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { appLock } from "../app-lock.ts";
import { readPref, writePref } from "../prefs.ts";
import { useMessageSearch } from "../use-message-search.ts";
import { ArtifactCard } from "../components/ArtifactCard.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { MessageImages } from "../components/MessageImages.tsx";
import { connection, newId } from "../connection.ts";
import {
  type Dictation,
  dictationSupported,
  isVoiceCancelGuarded,
  joinDictation,
  startDictation,
} from "../dictation.ts";
import { pastedImages } from "../images.ts";
import { useLiveText } from "../live-text.ts";
import { useImageDrafts } from "../use-image-drafts.ts";
import { useTemporaryDrafts } from "../use-temporary-drafts.ts";
import { useThreadTimeline } from "../use-store.ts";
import { I } from "../v2/I.tsx";
import { BotMascot } from "./BotMascot.tsx";
import { filesLine, onCompose, sendFileToBot, type SentFile, takeCompose } from "./data.ts";
import { botById, type BotsEnv, threadOf } from "./env.ts";
import { Bzi, SentIcon } from "./icons.tsx";
import { calm } from "./motion.ts";
import { type ChatEntry, chatEntries, firstLine, fold, openedFrom, queuedOf } from "./model.ts";
import { scanName, scanOf } from "./scan.ts";
import { tintOf } from "./shapes.ts";
import { failed, notify } from "./toast.ts";
import { type BotView, chatFrom } from "./view.ts";

const VoiceReview = lazy(() => import("../preparation/VoiceReview.tsx"));

type ChatView = Extract<BotView, { v: "chat" }>;

export function BotChat(props: { env: BotsEnv; view: ChatView; current: boolean }) {
  const { env, view, current } = props;
  const bot = botById(env, view.botId);
  const thread = threadOf(env, bot);
  const gone = env.ready && (!bot || !thread);
  useEffect(() => {
    if (current && gone) env.go({ v: "home" });
  }, [current, gone]);
  if (!bot || !thread) return null;
  return (
    <ChatBody key={bot.id} env={env} view={view} current={current} bot={bot} thread={thread} />
  );
}

/** A file being sent to the bot's folder, then named in the message. */
interface FileDraft {
  key: string;
  name: string;
  sent?: SentFile;
  stop: AbortController;
}

/** The photo of a page being made a scan: it waits in the field under the name it will have. */
interface ScanDraft {
  key: string;
  name: string;
}

const isImage = (file: File) => file.type.startsWith("image/") && file.type !== "image/svg+xml";

function ChatBody(props: {
  env: BotsEnv;
  view: ChatView;
  current: boolean;
  bot: Bot;
  thread: Thread;
}) {
  const { env, view, current, bot, thread } = props;
  const { items, held } = useThreadTimeline(thread.id);
  const entries = useMemo(() => chatEntries(items ?? []), [items]);
  const queue = queuedOf(thread);
  const running = thread.status === "running";
  // Its turn is under way, at work or waiting on an answer: what is written waits for its end.
  const busy = running || thread.status === "waiting";
  const tint = tintOf(bot.color) as CSSProperties;

  // Shown: the server sends its timeline, and its answers are read.
  useEffect(() => {
    if (!current) return;
    connection.send({ type: "thread.open", threadId: thread.id });
    return () => void connection.send({ type: "thread.leave", threadId: thread.id });
  }, [thread.id, current]);

  /* ---------- Scroll: at the end, unless the user went up ---------- */
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const onScroll = () => {
    const s = scroller.current;
    if (s) pinned.current = s.scrollHeight - s.scrollTop - s.clientHeight < 90;
  };
  useLayoutEffect(() => {
    const s = scroller.current;
    if (s && pinned.current) s.scrollTop = s.scrollHeight;
  }, [entries, queue.length, running, thread.status]);
  // The field's height leaves room under the last message.
  const dock = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const d = dock.current;
    const s = scroller.current;
    if (!d || !s || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      s.style.setProperty("--bzdock", `${Math.round(d.offsetHeight)}px`);
      if (pinned.current) s.scrollTop = s.scrollHeight;
    };
    fit();
    const watch = new ResizeObserver(fit);
    // Its room under the field changes too, with the phone's keyboard.
    watch.observe(d, { box: "border-box" });
    return () => watch.disconnect();
  }, []);

  /* ---------- What came before: a page at a time, as the user goes up ---------- */
  const first = held?.first;
  const earlier = items ? (held?.earlier ?? 0) : 0;
  const asking = useRef(false);
  const anchor = useRef<{ el: Element; top: number }>(undefined);
  const loadEarlier = (reach?: string) => {
    if (asking.current || first === undefined || !earlier) return;
    asking.current = true;
    const el = scroller.current?.querySelector("[data-item]");
    anchor.current = el ? { el, top: el.getBoundingClientRect().top } : undefined;
    connection
      .ask({
        type: "thread.page",
        requestId: newId(),
        threadId: thread.id,
        before: first,
        ...(reach ? { reach } : {}),
      })
      .catch(failed)
      .finally(() => {
        asking.current = false;
      });
  };
  const loader = useRef(loadEarlier);
  useLayoutEffect(() => {
    loader.current = loadEarlier;
  });
  useLayoutEffect(() => {
    const was = anchor.current;
    const s = scroller.current;
    anchor.current = undefined;
    if (was && s && was.el.isConnected) {
      s.scrollTop += was.el.getBoundingClientRect().top - was.top;
    }
  }, [first]);
  const more = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!earlier || !more.current || typeof IntersectionObserver === "undefined") return;
    const near = new IntersectionObserver(
      (seen) => {
        if (seen.some((e) => e.isIntersecting)) loader.current();
      },
      { root: scroller.current, rootMargin: "400px 0px 0px 0px" },
    );
    near.observe(more.current);
    return () => near.disconnect();
  }, [earlier > 0, first]);

  /* ---------- Messages of other bots: the latest one opens by itself ---------- */
  const opened = openedFrom(entries);
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const isOpen = (key: string) => (key === opened) !== flipped.has(key);
  const flip = (key: string) => {
    const next = new Set(flipped);
    if (!next.delete(key)) next.add(key);
    setFlipped(next);
  };

  /* ---------- Search in this conversation ---------- */
  const [find, setFind] = useState<string | null>(null);
  const {
    q,
    hits,
    tooLong,
    online,
    messageQuery,
    failed: searchFailed,
    retry: retrySearch,
  } = useMessageSearch(find ?? "", thread.id);
  const [hitsShown, setHitsShown] = useState(true);
  const [hit, setHit] = useState<string>();
  const [seek, setSeek] = useState<string>();
  const findField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setHitsShown(true);
  }, [q, thread.id]);
  const show = (itemId: string): boolean => {
    const s = scroller.current;
    const id = CSS.escape(itemId);
    const el = s?.querySelector<HTMLElement>(`[data-item="${id}"], [data-also~="${id}"]`);
    if (!el) return false;
    pinned.current = false;
    el.scrollIntoView({ block: "center", behavior: calm() ? "auto" : "smooth" });
    setHit(el.dataset.item);
    return true;
  };
  const jump = (itemId: string) => {
    setHitsShown(false);
    if (show(itemId)) return;
    if (earlier) {
      setSeek(itemId);
      loadEarlier(itemId);
    }
  };
  useLayoutEffect(() => {
    if (seek && show(seek)) setSeek(undefined);
  }, [entries]);
  useEffect(() => {
    if (!hit) return;
    const timer = setTimeout(() => setHit(undefined), 1800);
    return () => clearTimeout(timer);
  }, [hit]);

  /* ---------- The field ---------- */
  const [value, setValue] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const [tall, setTall] = useState(false);
  const [focused, setFocused] = useState(false);
  const images = useImageDrafts();
  const [files, setFiles] = useState<FileDraft[]>([]);
  const filesNow = useRef(files);
  filesNow.current = files;
  useEffect(() => () => filesNow.current.forEach((f) => f.stop.abort()), []);
  const [scans, setScans] = useState<ScanDraft[]>([]);
  const dropped = useRef(new Set<string>());
  // The discussion left while a scan is being made: nothing more is joined to it.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  const [add, setAdd] = useState(false);
  // « + » opens from the field, over its left end as on the mockup's phone: wherever the field
  // is, in the middle of a wide screen or lifted by the keyboard, and it follows it there.
  const field = useRef<HTMLDivElement>(null);
  const [addAt, setAddAt] = useState<{ left: number; bottom: number; maxHeight: string }>();
  useLayoutEffect(() => {
    if (!add) return;
    const place = () => {
      const box = field.current?.getBoundingClientRect();
      const page = field.current?.closest(".bzpg")?.getBoundingClientRect();
      if (box && page) {
        const left = Math.round(box.left - page.left);
        // The soft keyboard can shrink just the visual viewport. Keep the
        // bottom edge on the composer and let the five actions scroll above it.
        const viewport = window.visualViewport;
        const top = Math.max(page.top, viewport?.offsetTop ?? 0);
        const edge = Math.min(
          box.bottom,
          viewport ? viewport.offsetTop + viewport.height : window.innerHeight,
        );
        const bottom = Math.round(page.bottom - edge);
        const maxHeight = `calc(${Math.max(0, Math.floor(edge - top) - 6)}px - var(--st))`;
        setAddAt((now) =>
          now?.left === left && now.bottom === bottom && now.maxHeight === maxHeight
            ? now
            : { left, bottom, maxHeight },
        );
      }
    };
    place();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(place) : undefined;
    if (ro && field.current) {
      ro.observe(field.current);
      const pageEl = field.current.closest(".bzpg");
      if (pageEl) ro.observe(pageEl);
    }
    window.addEventListener("resize", place, { passive: true });
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [add]);
  const pick = {
    media: useRef<HTMLInputElement>(null),
    photo: useRef<HTMLInputElement>(null),
    scan: useRef<HTMLInputElement>(null),
    file: useRef<HTMLInputElement>(null),
  };
  useLayoutEffect(() => {
    const ta = area.current;
    if (!ta) return;
    ta.style.height = "32px";
    const h = Math.min(ta.scrollHeight, 150);
    ta.style.height = `${h}px`;
    setTall(h > 34);
  }, [value]);

  // A page asked for the field filled (« Crée une routine : »), or the search.
  useEffect(() => {
    if (!current) return;
    const take = () => {
      const wish = takeCompose(bot.id);
      if (!wish) return;
      if (wish.search) {
        setFind("");
        setTimeout(() => findField.current?.focus({ preventScroll: true }), 60);
      }
      if (wish.text !== undefined) {
        const text = wish.text;
        setValue(text);
        setTimeout(() => {
          const ta = area.current;
          if (!ta) return;
          ta.focus({ preventScroll: true });
          ta.setSelectionRange(text.length, text.length);
        }, 380);
      }
    };
    take();
    return onCompose(take);
  }, [current, bot.id]);

  const take = (list: File[]) => {
    const pictures = list.filter(isImage);
    if (pictures.length) images.add(pictures);
    for (const file of list.filter((f) => !isImage(f))) {
      const key = newId();
      const stop = new AbortController();
      setFiles((now) => [...now, { key, name: file.name || "fichier", stop }]);
      sendFileToBot(bot.id, file, stop.signal).then(
        (sent) => setFiles((now) => now.map((f) => (f.key === key ? { ...f, sent } : f))),
        (error: unknown) => {
          if (stop.signal.aborted) return;
          setFiles((now) => now.filter((f) => f.key !== key));
          failed(error);
        },
      );
    }
  };
  const dropFile = (key: string) => {
    setFiles((now) => {
      now.find((f) => f.key === key)?.stop.abort();
      return now.filter((f) => f.key !== key);
    });
  };
  /** « Scanner »: the photo of a page joins the message as a scan, its paper evened out. */
  const scan = async (list: File[]) => {
    // What is no picture is no page: it goes as a file.
    take(list.filter((f) => !isImage(f)));
    for (const photo of list.filter(isImage)) {
      const at = new Date();
      const key = newId();
      setScans((now) => [...now, { key, name: scanName(at) }]);
      // A photo this browser cannot read goes as it is.
      const page = await scanOf(photo, at).catch(() => photo);
      if (closed.current) return;
      setScans((now) => now.filter((s) => s.key !== key));
      // Taken out of the field while it was being made.
      if (!dropped.current.delete(key)) images.add([page]);
    }
  };
  const dropScan = (key: string) => {
    dropped.current.add(key);
    setScans((now) => now.filter((s) => s.key !== key));
  };
  const uploading = files.some((f) => !f.sent) || scans.length > 0;

  const send = (): boolean => {
    const words = value.trim();
    if (images.sending || uploading) {
      notify(botsText("waitUntilFilesSent"));
      return false;
    }
    const text = [words, filesLine(files.flatMap((f) => (f.sent ? [f.sent.path] : [])))]
      .filter(Boolean)
      .join("\n\n");
    const pictures = images.ready;
    if (!text && !pictures.length) return false;
    if (busy) {
      if (pictures.length) {
        notify(botsText("photosSentOnceReplyFinished"));
        return false;
      }
      connection
        .ask({ type: "thread.queue", requestId: newId(), threadId: thread.id, text })
        .catch(failed);
    } else {
      const sent = connection.send({
        type: "thread.send",
        threadId: thread.id,
        text,
        ...(pictures.length ? { attachments: pictures.map((p) => p.id) } : {}),
      });
      if (!sent) return false;
      if (pictures.length) images.sent();
    }
    setValue("");
    setFiles([]);
    pinned.current = true;
    return true;
  };

  /* ---------- Voice: an editable review, never a request from onend ---------- */
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [voiceSheet, setVoiceSheet] = useState<{
    mode: "guide" | "terms" | "review";
    transcript?: string;
  }>();
  const [rec, setRec] = useState<{ levels: number[]; heard: string } | null>(null);
  const dictation = useRef<Dictation>(undefined);
  const voiceEndedAt = useRef(0);
  // The navigation stack keeps the chat mounted under the bot's profile.
  useLayoutEffect(() => {
    if (!current || locked) {
      setVoiceSheet(undefined);
      return;
    }
    const cancel = () => dictation.current?.cancel();
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, [current, locked, thread.id]);
  const stopRec = () => {
    voiceEndedAt.current = Date.now();
    dictation.current?.stop();
  };
  const begin = () => {
    if (dictation.current || !current || appLock.locked()) return;
    const started = startDictation({
      onHeard: (heard) =>
        setRec((r) => r && { ...r, heard: `${heard.final} ${heard.interim}`.trim() }),
      onLevel: (level) => setRec((r) => r && { ...r, levels: [...r.levels.slice(-17), level] }),
      onEnd: (kept, heard, error) => {
        voiceEndedAt.current = Date.now();
        dictation.current = undefined;
        setRec(null);
        if (error) notify(error);
        if (!kept || appLock.locked()) return;
        const transcript = joinDictation("", heard);
        if (transcript) setVoiceSheet({ mode: "review", transcript });
      },
    });
    if (!started) return notify(botsText("dictationIsntAvailableBrowser"));
    dictation.current = started;
    setRec({ levels: [], heard: "" });
    navigator.vibrate?.(6);
  };
  const listen = () =>
    readPref("dictationNotice") === "1" ? begin() : setVoiceSheet({ mode: "guide" });
  const voice = dictationSupported();
  const joined = images.drafts.length > 0 || files.length > 0 || scans.length > 0;
  const full = !!value.trim() || joined;
  useTemporaryDrafts(full || voiceSheet?.transcript?.trim() ? 1 : 0);
  const goIcon = full || rec ? "up" : busy ? "stop" : voice ? "wave" : "up";
  const go = () => {
    if (rec) {
      stopRec();
      return;
    }
    if (full) {
      send();
      return;
    }
    if (busy) {
      if (isVoiceCancelGuarded(voiceEndedAt.current)) return;
      connection.send({ type: "thread.cancel", threadId: thread.id });
      return;
    }
    if (voice) listen();
  };
  const suggestion = bot.suggestion?.trim() || botsText("whatCanDo");
  const suggest = focused && !value && !full && !rec && !find;

  /* ---------- Draw ---------- */
  const decision = env.decision(thread);
  const lastBot = [...entries].reverse().find((e) => e.k === "bot")?.key;
  return (
    <>
      <div className="bzfade" />
      {find === null ? (
        <div className="bztop">
          <button className="gb glass press" aria-label={tr("back")} onClick={env.back}>
            <I n="left" s={22} />
          </button>
          <button
            className="bzwho glass press"
            aria-label={botsText("sProfile", bot.name)}
            onClick={() =>
              env.go({ v: "profile", botId: bot.id, ...(view.from ? { from: view.from } : {}) })
            }
          >
            <BotMascot bot={bot} />
            <b>{bot.name}</b>
          </button>
          <button
            className="gb glass press"
            aria-label="Actions"
            onClick={() => env.openCtx(bot.id, true)}
          >
            <Bzi n="dots" />
          </button>
        </div>
      ) : (
        <div className="bztop fd">
          <label className="bzfind glass">
            <Bzi n="find" />
            <input
              ref={findField}
              type="search"
              value={find}
              placeholder={botsText("search", bot.name)}
              aria-label={tr("searchInside")}
              autoComplete="off"
              enterKeyHint="search"
              onChange={(e) => {
                setFind(e.target.value);
                setHit(undefined);
                setSeek(undefined);
              }}
              onFocus={() => setHitsShown(true)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  setFind(null);
                }
                if (e.key === "Enter" && hits?.[0]) jump(hits[0].itemId);
              }}
            />
            {hits && <small>{botsCount("results", hits.length, hits.length)}</small>}
            <button aria-label={tr("closeSearch")} onClick={() => setFind(null)}>
              <Bzi n="x" />
            </button>
          </label>
        </div>
      )}
      {messageQuery && (!online || searchFailed) && (
        <div className="bzhits" role="status">
          {!online ? (
            <p>{botsText("offlineSearchWillResumeOnce")}</p>
          ) : (
            <>
              <p>{botsText("searchFailed")}</p>
              <button type="button" onClick={retrySearch}>
                {tr("retry")}
              </button>
            </>
          )}
        </div>
      )}
      {tooLong && (
        <div className="bzhits" role="status">
          <p>{botsText("searchTooLongLimit200")}</p>
        </div>
      )}
      {find !== null && hitsShown && hits && (
        <div className="bzhits" role="listbox" aria-label={tr("results")}>
          {hits.length ? (
            hits.map((h) => (
              <button key={h.itemId} role="option" onClick={() => jump(h.itemId)}>
                <b>{h.kind === "user" ? tr("you") : bot.name}</b>
                <span>
                  <Marked text={h.snippet} query={q} />
                </span>
              </button>
            ))
          ) : (
            <p>{botsText("nothingConversation")}</p>
          )}
        </div>
      )}
      <div className="bzscroll chat" ref={scroller} style={tint} onScroll={onScroll}>
        <div className="bzcol">
          {earlier > 0 && (
            <button ref={more} className="bzmore" onClick={() => loadEarlier()}>
              {botsText("earlierMessages")}
            </button>
          )}
          {entries.map((entry) => (
            <EntryView
              key={entry.key}
              entry={entry}
              env={env}
              view={view}
              bot={bot}
              thread={thread}
              open={entry.k === "from" ? isOpen(entry.key) : false}
              onFlip={flip}
              hit={hit === entry.key}
              live={running && entry.key === lastBot}
            />
          ))}
          {queue.map((q) => (
            <div key={q.id} className="bzmw">
              <div className="bzm mine q">{q.text}</div>
              <span className="bzqx">
                {botsText("waiting")}
                <button
                  onClick={() =>
                    connection
                      .ask({
                        type: "thread.queueEdit",
                        expected: queueRevision(thread),
                        requestId: newId(),
                        threadId: thread.id,
                        id: q.id,
                        text: "",
                      })
                      .catch(failed)
                  }
                >
                  {tr("remove")}
                </button>
              </span>
            </div>
          ))}
          {running && (
            <div className="bzbusy">
              <BotMascot bot={bot} live="think" big />
            </div>
          )}
          {thread.status === "error" && (
            <div className="bzerr" role="alert">
              {thread.error ?? botsText("stopped", bot.name)}
              <button
                onClick={() => connection.send({ type: "thread.resume", threadId: thread.id })}
              >
                {tr("retry")}
              </button>
            </div>
          )}
          {bot.setup && (
            <div className={`bzsetup${bot.setup.state === "failed" ? " ko" : ""}`} role="status">
              {bot.setup.state === "making" ? (
                <span>
                  <b>{bot.name}</b>
                  {botsText("gettingReadyPc")}
                </span>
              ) : (
                <>
                  <span>{botsText("hermesProfileCouldntCreated", bot.setup.error ?? "")}</span>
                  <button
                    className="press"
                    onClick={() =>
                      connection
                        .ask({ type: "bot.retry", requestId: newId(), botId: bot.id })
                        .catch(failed)
                    }
                  >
                    {tr("retry")}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="bzbot chat" ref={dock}>
        <div className="bzdock" style={tint}>
          {decision}
          <button
            className="bzsug"
            hidden={!suggest}
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onTouchStart={(e) => e.preventDefault()}
            onTouchEnd={(e) => {
              e.preventDefault();
              setValue(suggestion);
              area.current?.focus({ preventScroll: true });
            }}
            onClick={() => {
              setValue(suggestion);
              area.current?.focus({ preventScroll: true });
            }}
          >
            <BotMascot bot={bot} live={suggest ? "idle" : undefined} big />
            <span>{suggestion}</span>
          </button>
          {joined && (
            <div className="bzatt">
              {images.drafts.map((d) => (
                <span key={d.key} className={d.image ? undefined : "busy"}>
                  {d.preview ? <img src={d.preview} alt="" /> : <Bzi n="img" />}
                  <em>{d.name}</em>
                  <button aria-label={tr("removeOne", d.name)} onClick={() => images.remove(d.key)}>
                    <Bzi n="x" />
                  </button>
                </span>
              ))}
              {scans.map((s) => (
                <span key={s.key} className="busy">
                  <Bzi n="file" />
                  <em>{s.name}</em>
                  <button aria-label={tr("removeOne", s.name)} onClick={() => dropScan(s.key)}>
                    <Bzi n="x" />
                  </button>
                </span>
              ))}
              {files.map((f) => (
                <span key={f.key} className={f.sent ? undefined : "busy"}>
                  <Bzi n="file" />
                  <em>{f.name}</em>
                  <button aria-label={tr("removeOne", f.name)} onClick={() => dropFile(f.key)}>
                    <Bzi n="x" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className={`bzcmp glass${tall ? " tall" : ""}${rec ? " rec" : ""}`} ref={field}>
            <button
              className="bzcb"
              aria-label={tr("add")}
              disabled={!!rec}
              aria-expanded={add}
              onClick={() => setAdd(!add)}
            >
              <Bzi n="plus" />
            </button>
            {rec ? (
              <span className="bzrec" aria-live="polite">
                {Array.from({ length: 18 }, (_, i) => (
                  <i key={i} style={{ "--l": rec.levels[i] ?? 0 } as CSSProperties} />
                ))}
                <span>{rec.heard || tr("listening")}</span>
              </span>
            ) : (
              <textarea
                ref={area}
                rows={1}
                value={value}
                data-thread-id={thread.id}
                placeholder={tr("ask", bot.name)}
                aria-label={tr("message")}
                autoComplete="off"
                enterKeyHint="send"
                onChange={(e) => setValue(e.target.value)}
                onFocus={() => setFocused(true)}
                onBlur={() => setTimeout(() => setFocused(false), 60)}
                onPaste={(e) => {
                  const pictures = pastedImages(e.clipboardData);
                  if (!pictures.length) return;
                  e.preventDefault();
                  images.add(pictures);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
            )}
            {voice && (
              <button
                className="bzcb"
                aria-label={rec ? botsText("stopDictation") : tr("dictate")}
                aria-pressed={!!rec}
                onClick={() => (rec ? stopRec() : listen())}
              >
                <Bzi n="mic" />
              </button>
            )}
            <button
              className="bzgo press"
              aria-label={
                rec
                  ? botsText("reviewDictation")
                  : goIcon === "stop"
                    ? tr("stop")
                    : goIcon === "wave"
                      ? botsText("speakThenReview")
                      : tr("send")
              }
              disabled={goIcon === "up" && !full && !rec}
              onClick={go}
            >
              <Bzi n={goIcon} />
            </button>
          </div>
        </div>
      </div>
      {add && (
        <>
          <div className="bzscrim clear" onClick={() => setAdd(false)} />
          <div className="bzmenu bzadd" role="menu" style={addAt}>
            {(
              [
                ["img", botsText("photoVideo"), pick.media],
                ["cam", tr("takePhoto"), pick.photo],
                ["file", botsText("scan"), pick.scan],
                ["lib", botsText("chooseFile"), pick.file],
              ] as const
            ).map(([icon, label, input]) => (
              <button
                key={icon}
                className="bzmi"
                onClick={() => {
                  setAdd(false);
                  input.current?.click();
                }}
              >
                <Bzi n={icon} />
                <span>{label}</span>
              </button>
            ))}
            <button
              type="button"
              className="bzmi"
              onClick={() => {
                setAdd(false);
                setVoiceSheet({ mode: "terms" });
              }}
            >
              <Bzi n="mic" />
              <span>{botsText("botVocabulary")}</span>
            </button>
          </div>
        </>
      )}
      {voiceSheet && current && !locked && (
        <Suspense fallback={null}>
          <VoiceReview
            mode={voiceSheet.mode}
            transcript={voiceSheet.transcript ?? ""}
            project={`bot:${bot.id}`}
            bot
            onStart={() => {
              writePref("dictationNotice", "1");
              setVoiceSheet(undefined);
              begin();
            }}
            onClose={() => setVoiceSheet(undefined)}
            onInsert={(words) => {
              setVoiceSheet(undefined);
              setValue((old) => joinDictation(old, { final: words, interim: "" }));
            }}
          />
        </Suspense>
      )}
      <input
        ref={pick.media}
        type="file"
        accept="image/*,video/*"
        multiple
        hidden
        onChange={(e) => {
          take([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <input
        ref={pick.photo}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => {
          take([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <input
        ref={pick.scan}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => {
          void scan([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <input
        ref={pick.file}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          take([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
    </>
  );
}

/** The search's words, marked in what it found. */
function Marked({ text, query }: { text: string; query: string }) {
  const q = fold(query.trim());
  const folded = fold(text);
  const at = q && folded.length === text.length ? folded.indexOf(q) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

/** What the bot said, drawn again ten times a second at most while it writes. */
const BotWords = memo(function BotWords(props: { text: string; threadId: string; live: boolean }) {
  const text = useLiveText(props.text, props.live);
  return <Markdown text={text} threadId={props.threadId} />;
});

const EntryView = memo(function EntryView(props: {
  entry: ChatEntry;
  env: BotsEnv;
  view: ChatView;
  bot: Bot;
  thread: Thread;
  open: boolean;
  onFlip: (key: string) => void;
  hit: boolean;
  live: boolean;
}) {
  useLocale();
  const { entry, env, view, thread } = props;
  const other = (id: string) => botById(env, id);
  const openBot = (id: string) => env.go(chatFrom(view, id));
  switch (entry.k) {
    case "day":
      return <div className="bzday">{entry.label}</div>;
    case "me":
      return <Mine item={entry.item} threadId={thread.id} hit={props.hit} />;
    case "from": {
      const w = other(entry.botId);
      return (
        <>
          <button
            className="bzfrom"
            data-item={entry.key}
            aria-expanded={props.open}
            onClick={() => props.onFlip(entry.key)}
          >
            {botsText("message")}
            {w && <BotMascot bot={w} />}
            <b>{w?.name ?? botsText("deletedBot")}</b>
          </button>
          {props.open && (
            <div className={`bzm quote${props.hit ? " hit" : ""}`}>{entry.item.text}</div>
          )}
        </>
      );
    }
    case "bot": {
      const to = entry.sentTo ? other(entry.sentTo) : undefined;
      return (
        <div
          className={`bzm${props.hit ? " hit" : ""}`}
          data-item={entry.key}
          {...(entry.also ? { "data-also": entry.also.join(" ") } : {})}
        >
          {to && (
            <span className="bzto">
              <SentIcon />
              {botsText("sent")}
              <BotMascot bot={to} />
              <b>{to.name}</b>
            </span>
          )}
          {entry.routine && (
            <span className="bzto">
              <Bzi n="clock" s={15} />
              <b>{entry.routine.name}</b>
              {entry.routine.failed ? botsText("didNotGoThrough") : ""}
            </span>
          )}
          <BotWords text={entry.text} threadId={thread.id} live={props.live} />
        </div>
      );
    }
    case "delegated": {
      const w = other(entry.item.botId);
      if (!w) return null;
      const state = entry.item.state;
      return (
        <button className="bzrtc dg press" onClick={() => openBot(w.id)}>
          <BotMascot bot={w} />
          <span>
            <b>{botsText("handed", w.name)}</b>
            <small>
              <i className={`bzst${state === "done" ? " ok" : state === "failed" ? " ko" : ""}`}>
                {state === "done"
                  ? botsText("done")
                  : state === "failed"
                    ? botsText("failed")
                    : tr("ongoing")}
              </i>{" "}
              · {entry.item.mission}
            </small>
          </span>
          <Bzi n="chev" />
        </button>
      );
    }
    case "made": {
      const w = other(entry.botId);
      if (!w) return null;
      return (
        <button className="bzrtc press" onClick={() => openBot(w.id)}>
          <BotMascot bot={w} />
          <span>
            <b>{w.name}</b>
            <small>{firstLine(w.personality)}</small>
          </span>
          <Bzi n="chev" />
        </button>
      );
    }
    case "routine":
      return (
        <button
          className="bzrtc press"
          onClick={() =>
            env.go({
              v: "routine",
              botId: props.bot.id,
              routineId: entry.item.routineId,
              ...(view.from ? { from: view.from } : {}),
            })
          }
        >
          <Bzi n="clock" />
          <span>
            <b>{entry.item.name}</b>
            <small>{scheduleText(entry.item.when)}</small>
          </span>
          <Bzi n="chev" />
        </button>
      );
    case "artifact":
      return <ArtifactCard item={entry.item} thread={thread} />;
    case "asked":
      return <div className="bznote">{entry.text}</div>;
  }
});

/** The user's message: its photos, then its words in the bot's colour. */
function Mine(props: { item: Extract<Item, { kind: "user" }>; threadId: string; hit: boolean }) {
  const { item } = props;
  const words = item.text.trim();
  // The bot's emoji under the message, as on Discord.
  const reaction = item.reaction && (
    <i className="bzre" role="img" aria-label={botsText("reaction", item.reaction)}>
      {item.reaction}
    </i>
  );
  const bubble = `bzm mine${props.hit ? " hit" : ""}${reaction ? " re" : ""}`;
  if (!item.images?.length) {
    return (
      <div className={bubble} data-item={item.id}>
        {words}
        {reaction}
      </div>
    );
  }
  return (
    <div className={`bzmw${reaction && !words ? " re" : ""}`} data-item={item.id}>
      <MessageImages threadId={props.threadId} images={item.images} />
      {words ? (
        <div className={bubble}>
          {words}
          {reaction}
        </div>
      ) : (
        reaction
      )}
    </div>
  );
}
