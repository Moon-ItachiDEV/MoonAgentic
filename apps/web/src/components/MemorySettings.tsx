import { settingsText } from "../i18n/messages/settings.ts";
import { tr, count as plural } from "../i18n/text.ts";
import { useFocusScope } from "../access/focus.ts";
// Réglages › Mémoire: what the agents keep from one conversation to the next, grouped by
// where it applies (everywhere, each project, Hermes and each bot); a note opens its card
// beside the list: where it applies, how it was learned, the threads it was given to. « À
// revoir » holds the notes an agent asks to write and waits on. Everything is read from the
// server: a note shows no use until an agent was really given it.
import {
  MEMORY_GLOBAL,
  type MemoryEntry,
  type MemoryGroup,
  type MemoryOverview,
  type MemoryReview,
  type Project,
} from "@moonagentic/protocol";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { connection, newId } from "../connection.ts";
import { navigate } from "../router.ts";
import { useShellState } from "../use-store.ts";
import { useTick } from "../use-tick.ts";
import { I } from "../v2/I.tsx";
import { DropMenu, Pop } from "../v2/Pop.tsx";
import { scrRoot } from "../v2/scr.ts";
import { useScreen } from "../v2/use-screen.ts";
import { ProjectIcon } from "./ProjectIcon.tsx";
import "../v2/memoire.css";
import {
  entryIcon,
  entrySource,
  freshlyUsed,
  freshlyWritten,
  learnedText,
  longWhen,
  searchGroups,
  shortWhen,
  todayLabel,
  writtenAt,
  writtenToday,
} from "../memory-view.ts";

/** Opens a thread named on the card, closing the settings. */
const openThread = (threadId: string) => navigate({ name: "thread", threadId });

export function MemorySettings(props: { projects: Project[] }) {
  const screen = useScreen();
  // Beside the list when the page has room for both, in a sheet otherwise.
  const beside = screen.sp;
  const { memoryRev: rev, status } = useShellState();
  const [memory, setMemory] = useState<MemoryOverview>();
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<"saved" | "review">("saved");
  const [query, setQuery] = useState("");
  // `undefined`: not yet picked (auto-selects first beside the list); `null`: closed by user.
  const [picked, setPicked] = useState<string | null>();
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const [flash, setFlash] = useState<Set<string>>(() => new Set());
  const [born, setBorn] = useState<Set<string>>(() => new Set());
  const [opening, setOpening] = useState(false);
  const [read, setRead] = useState(readNotes);
  const [now, setNow] = useState(Date.now);
  const [adding, setAdding] = useState<HTMLElement | null>(null);
  const last = useRef<MemoryOverview>(undefined);
  const mounted = useRef(true);
  const reqSeq = useRef(0);
  const appliedSeq = useRef(0);
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const t of timers.current) clearTimeout(t);
      timers.current.clear();
    };
  }, []);

  const schedule = (fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      if (mounted.current) fn();
    }, ms);
    timers.current.add(timer);
  };

  /** Shows the ids in a set for a while, without taking out those a later read put there. */
  const pulse = (set: typeof setFlash, ids: string[], ms: number) => {
    if (!ids.length) return;
    set((s) => new Set([...s, ...ids]));
    schedule(
      () =>
        set((s) => {
          const left = new Set(s);
          for (const id of ids) left.delete(id);
          return left;
        }),
      ms,
    );
  };

  const take = (next: MemoryOverview) => {
    const before = last.current;
    const written = freshlyWritten(before, next);
    const used = freshlyUsed(before, next).filter((id) => !written.includes(id));
    last.current = next;
    setMemory(next);
    setError(undefined);
    setNow(Date.now());
    // Live: a note written now comes into its group, one given to an agent now flashes.
    pulse(setBorn, written, 2400);
    pulse(setFlash, used, 1400);
    // Opening the page: what was written today lights up once.
    if (!before) {
      setOpening(true);
      schedule(() => setOpening(false), 1800);
    }
  };

  /** A note opened by hand: its dot of the day goes out, here and the next time. */
  const pick = (e: MemoryEntry) => {
    setPicked(e.id);
    const key = readKey(e);
    if (key && !read.has(key)) setRead(keepRead(read, key));
  };

  // The line that just came in is brought into view, if the list is long.
  useEffect(() => {
    if (born.size)
      document
        .querySelector(".memr.memborn")
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [born]);

  // « maintenant » becomes « 1 min », and the day's dots go out at midnight.
  const tickNow = useTick(20_000);
  useEffect(() => {
    setNow(tickNow);
  }, [tickNow]);

  /** Asks the server, and shows what it answers: the page as it is now. */
  const ask = async (
    message:
      | { type: "memory.list" }
      | { type: "memory.remember"; scope: string; text: string }
      | { type: "memory.forget"; entryId: string }
      | { type: "memory.move"; entryId: string; scope: string },
  ) => {
    const seq = ++reqSeq.current;
    const reply = await connection.ask({ ...message, requestId: newId() });
    if (mounted.current && seq >= appliedSeq.current && reply.type === "memory") {
      appliedSeq.current = seq;
      take(reply.memory);
    }
    return reply;
  };

  const open = status === "open";
  useEffect(() => {
    if (!open) return;
    let live = true;
    const seq = ++reqSeq.current;
    connection.ask({ type: "memory.list", requestId: newId() }).then(
      (reply) => {
        if (live && mounted.current && seq >= appliedSeq.current && reply.type === "memory") {
          appliedSeq.current = seq;
          take(reply.memory);
        }
      },
      (e: unknown) => {
        if (live && mounted.current && seq >= appliedSeq.current) {
          setError(e instanceof Error ? e.message : String(e));
        }
      },
    );
    return () => {
      live = false;
    };
    // A note written, read or forgotten anywhere, or a project added, locked or renamed.
  }, [rev, props.projects, open]);

  const groups = useMemo(() => searchGroups(memory?.groups ?? [], query), [memory, query]);
  const all = useMemo(() => (memory?.groups ?? []).flatMap((g) => g.entries), [memory]);
  const count = all.length;
  const review = memory?.review ?? [];
  const entry = picked ? all.find((e) => e.id === picked) : undefined;
  // With the card beside the list, open the first note unless the user closed the card.
  useEffect(() => {
    if (!beside || !memory || tab !== "saved" || picked === null) return;
    if (!entry && groups[0]?.entries[0]) setPicked(groups[0].entries[0].id);
  }, [beside, memory, entry, groups, tab, picked]);

  const projectOf = (id: string) => props.projects.find((p) => p.id === id);
  const fold = (id: string) =>
    setFolded((f) => {
      const next = new Set(f);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (error && !memory) return <p className="memnone">{error}</p>;
  if (!memory) return <div className="mem wait" aria-busy="true" />;

  const card = entry && (
    <MemoryCard
      key={entry.id}
      entry={entry}
      scopes={memory.scopes}
      projects={props.projects}
      onMove={(scope) => {
        const fromId = entry.id;
        const nextId = fromId.replace(/^moon:[^:]+:/, `moon:${scope}:`);
        return ask({ type: "memory.move", entryId: fromId, scope }).then(() => {
          if (mounted.current) setPicked((cur) => (cur === fromId ? nextId : cur));
        });
      }}
      onForget={() => {
        const fromId = entry.id;
        return ask({ type: "memory.forget", entryId: fromId }).then(() => {
          if (mounted.current) setPicked((cur) => (cur === fromId ? undefined : cur));
        });
      }}
      onClose={() => setPicked(null)}
      beside={beside}
    />
  );

  return (
    <div
      className={`mem${beside && entry && tab === "saved" ? " two" : ""}${opening ? " memanim" : ""}`}
    >
      <div className="memtop">
        <div className="memtabs" role="tablist" aria-label={tr("memory")}>
          <button
            role="tab"
            aria-selected={tab === "saved"}
            className="press"
            onClick={() => setTab("saved")}
          >
            {tr("savedNotes")}
            {count > 0 && <span className={`memn${born.size ? " memup" : ""}`}>{count}</span>}
          </button>
          <button
            role="tab"
            aria-selected={tab === "review"}
            className="press"
            onClick={() => setTab("review")}
          >
            {tr("toCheck")}
            {review.length > 0 && <span className="memb">{review.length}</span>}
          </button>
        </div>
        <span className="memsp" />
        {tab === "saved" && (
          <label className="memq">
            <I n="search" s={15} />
            <input
              type="search"
              placeholder={tr("findNotes")}
              aria-label={tr("findNotes")}
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
            />
          </label>
        )}
        <button
          className="memadd press"
          aria-haspopup="dialog"
          aria-expanded={!!adding}
          onClick={(e) => setAdding(adding ? null : e.currentTarget)}
        >
          <I n="plus" s={15} />
          {tr("saveNote")}
        </button>
      </div>
      {error && <p className="memerr">{error}</p>}
      {tab === "review" ? (
        <ReviewList review={review} />
      ) : (
        <div className="membody">
          <div className="memlist">
            {!count && <p className="memnone">{tr("emptyMemory")}</p>}
            {count > 0 && !groups.length && <p className="memnone">{tr("noMatchNotes")}</p>}
            {groups.map((g) => (
              <section key={g.id} className="memg" aria-label={groupTitle(g)}>
                <button
                  className="memgh"
                  aria-expanded={!folded.has(g.id)}
                  onClick={() => fold(g.id)}
                >
                  <GroupIcon group={g} project={g.projectId ? projectOf(g.projectId) : undefined} />
                  <span className="memgt">{groupTitle(g)}</span>
                  <span className={`memgc${g.entries.some((e) => born.has(e.id)) ? " memup" : ""}`}>
                    {g.entries.length}
                  </span>
                  <span className="memsp" />
                  <I n="down" s={14} />
                </button>
                <div className="memgb" inert={folded.has(g.id)}>
                  <div>
                    {g.entries.map((e) => {
                      const key = readKey(e);
                      const today = writtenToday(e, now) && !!key && !read.has(key);
                      const day = today ? todayLabel(e, now) : undefined;
                      return (
                        <button
                          key={e.id}
                          className={[
                            "memr",
                            e.id === picked && "on",
                            flash.has(e.id) && "flash",
                            born.has(e.id) && "memborn",
                            today && "today",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          aria-current={e.id === picked ? "true" : undefined}
                          title={day ? `${e.text} · ${day}` : e.text}
                          onClick={() => pick(e)}
                        >
                          <I n={entryIcon(e)} s={15} />
                          <span className="memt">{e.text}</span>
                          {day && <i className="memdot" role="img" aria-label={day} />}
                          <span className="mems">{entrySource(e)}</span>
                          <span className="memu">{e.uses ? `${e.uses}×` : ""}</span>
                          <span className="memw">
                            {e.lastUsed ? shortWhen(e.lastUsed, now) : ""}
                          </span>
                          {!beside && <I n="right" s={14} />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </section>
            ))}
          </div>
          {beside && entry && <aside className="memside">{card}</aside>}
        </div>
      )}
      {!beside && (
        <NotePage
          open={!!entry && tab === "saved"}
          label={tr("memoryNote")}
          onClose={() => setPicked(null)}
        >
          {card}
        </NotePage>
      )}
      <RememberPop
        anchor={adding}
        page={!beside}
        scopes={memory.scopes}
        projects={props.projects}
        onClose={() => setAdding(null)}
        onRemember={async (scope, text) => {
          await ask({ type: "memory.remember", scope, text });
          setTab("saved");
          setQuery("");
        }}
      />
    </div>
  );
}

/** How long the note's page takes to slide back out. */
const PAGE_OUT_MS = 420;

/**
 * A note on a phone or a narrow window: a page of its own pushed over the settings, as their
 * sections are, with a way back; Escape and « Mémoire » take it back out.
 */
function NotePage(props: {
  open: boolean;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(props.open);
  const root = useRef<HTMLDivElement>(null);
  useFocusScope(root, props.open && mounted);
  const [shown, setShown] = useState(false);
  const last = useRef<ReactNode>(null);
  if (props.open) last.current = props.children;
  const close = useRef(props.onClose);
  close.current = props.onClose;
  useEffect(() => {
    if (props.open) {
      setMounted(true);
      // In once it is on the page, so it slides rather than appears.
      let second = 0;
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => setShown(true));
      });
      return () => {
        cancelAnimationFrame(first);
        cancelAnimationFrame(second);
      };
    }
    setShown(false);
    const gone = setTimeout(() => setMounted(false), PAGE_OUT_MS);
    return () => clearTimeout(gone);
  }, [props.open]);
  useEffect(() => {
    if (!props.open) return;
    // Before the settings' own Escape, which would close them all.
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector(".lockl.on, .sheet.on, .sheet:not([inert]), .ddm")
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      close.current();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [props.open]);
  if (!mounted) return null;
  return createPortal(
    <div
      ref={root}
      tabIndex={-1}
      inert={!props.open}
      className={`mempage${shown ? " in" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={props.label}
    >
      <div className="shdr">
        <button className="bk glass press" aria-label={tr("backToMemory")} onClick={props.onClose}>
          <I n="back" s={20} />
          <span>{tr("memory")}</span>
        </button>
      </div>
      <div className="mempgs">{props.open ? props.children : last.current}</div>
    </div>,
    scrRoot(),
  );
}

function GroupIcon(props: { group: MemoryGroup; project: Project | undefined }) {
  if (props.project) return <ProjectIcon project={props.project} size={15} />;
  return (
    <span className={`memgi ${props.group.kind}`}>
      <I n={props.group.kind === "you" ? "person" : "moon"} s={15} />
    </span>
  );
}

/** Where a note applies, with its icon: everywhere, or a project. */
/** Where a note applies: the server names the scope of every project in French. */
const scopeName = (scope: string, label: string) =>
  scope === MEMORY_GLOBAL ? tr("everywhere") : label;
const groupTitle = (group: MemoryOverview["groups"][number]) =>
  group.kind === "you" ? tr("aboutYou") : group.title;

function ScopeLabel(props: { scope: string; label: string; projects: Project[] }) {
  const project = props.projects.find((p) => p.id === props.scope);
  return (
    <>
      {props.scope === MEMORY_GLOBAL ? (
        <I n="globe" s={15} />
      ) : project ? (
        <ProjectIcon project={project} size={15} />
      ) : (
        <I n="moon" s={15} />
      )}
      <span className="memv">{scopeName(props.scope, props.label)}</span>
    </>
  );
}

/** A note's card: where it applies, how it was learned, the threads it was given to. */
function MemoryCard(props: {
  entry: MemoryEntry;
  scopes: MemoryOverview["scopes"];
  projects: Project[];
  beside: boolean;
  onMove: (scope: string) => Promise<unknown>;
  onForget: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { entry } = props;
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const learned = learnedText(entry);
  const words = entry.learned?.words;
  const from = entry.learned?.threadId;
  const excerpt = entry.file ? (entry.body ?? entry.text) : undefined;

  return (
    <div className="memc">
      {props.beside && (
        <div className="memch">
          <span className="memtab">
            <I n={entryIcon(entry)} s={14} />
            <span>{entry.text}</span>
            <button className="memx press" aria-label={tr("closeNote")} onClick={props.onClose}>
              <I n="x" s={13} />
            </button>
          </span>
        </div>
      )}
      <div className="memcb">
        <h3 className="memct">{entry.text}</h3>
        <dl className="memmeta">
          <dt>{tr("applies")}</dt>
          <dd>
            {entry.move ? (
              <button
                className="memscope press"
                disabled={busy}
                aria-haspopup="menu"
                aria-expanded={!!menu}
                onClick={(e) => setMenu(menu ? null : e.currentTarget)}
              >
                <ScopeLabel
                  scope={entry.scope}
                  label={entry.scopeLabel}
                  projects={props.projects}
                />
                <I n="down" s={13} />
              </button>
            ) : (
              <span className="memscope ro">
                <ScopeLabel
                  scope={entry.scope}
                  label={entry.scopeLabel}
                  projects={props.projects}
                />
              </span>
            )}
          </dd>
          {learned && (
            <>
              <dt>{tr("learned")}</dt>
              <dd>
                <span className="memval">
                  <I n={entryIcon(entry)} s={14} />
                  <span className="memv">{learned}</span>
                </span>
                {entry.learned?.at && (
                  <span className="memdim"> · {longWhen(entry.learned.at)}</span>
                )}
              </dd>
            </>
          )}
          {!!entry.uses && (
            <>
              <dt>{tr("readNote")}</dt>
              <dd>
                <b>{plural("uses", entry.uses)}</b>
                {entry.lastUsed && (
                  <span className="memdim">
                    {" "}
                    {tr("lastTime")} {longWhen(entry.lastUsed)}
                  </span>
                )}
              </dd>
            </>
          )}
        </dl>
        {(words || excerpt) && (
          <>
            <h4 className="memh">{tr("noteSource")}</h4>
            <figure className="memq2">
              <blockquote>{words ? words.text : excerpt}</blockquote>
              <figcaption>
                <I
                  n={words ? (entry.learned?.by === "coordinator" ? "branch" : "bubble") : "file"}
                  s={13}
                />
                <span className="memcap">
                  {words
                    ? tr(
                        "youNote",
                        entry.learned?.threadTitle ? tr("inThread", entry.learned.threadTitle) : "",
                        longWhen(words.at),
                      )
                    : tr("modified", entry.file?.name, longWhen(entry.file?.modifiedAt ?? 0))}
                </span>
                {words && from && entry.learned?.threadTitle && (
                  <button className="memopen press" onClick={() => openThread(from)}>
                    {tr("open")}
                    <I n="right" s={12} />
                  </button>
                )}
              </figcaption>
            </figure>
          </>
        )}
        {!!entry.usedIn?.length && (
          <>
            <h4 className="memh">
              {tr("usedBy")} <span className="memgc">{entry.usedIn.length}</span>
            </h4>
            <div className="memused">
              {entry.usedIn.map((u, i) => (
                <button
                  key={`${u.threadId}-${u.at}-${i}`}
                  className="memur press"
                  disabled={!u.title}
                  onClick={() => openThread(u.threadId)}
                >
                  <I n="list" s={14} />
                  <span className="memut">
                    <b>{u.title || tr("deletedThread")}</b>
                    <small>
                      {u.how === "start" ? tr("onStart") : tr("reread")} · {longWhen(u.at)}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
        {entry.forget &&
          (sure ? (
            <div className="memsure">
              <span>
                {entry.source === "moon"
                  ? tr("forgetConfirm")
                  : tr("removeNote", entry.file?.name ?? settingsText("file"))}
              </span>
              <button className="memno press" disabled={busy} onClick={() => setSure(false)}>
                {tr("cancel")}
              </button>
              <button
                className="memyes press"
                disabled={busy}
                autoFocus
                onClick={() => {
                  setBusy(true);
                  setError(undefined);
                  props.onForget().catch((e: unknown) => {
                    if (!mounted.current) return;
                    setBusy(false);
                    setSure(false);
                    setError(e instanceof Error ? e.message : String(e));
                  });
                }}
              >
                {tr("forget")}
              </button>
            </div>
          ) : (
            <button className="memforget press" disabled={busy} onClick={() => setSure(true)}>
              <I n="trash" s={14} />
              {tr("forget")}
            </button>
          ))}
        {error && <p className="memerr">{error}</p>}
      </div>
      <DropMenu
        open={!!menu}
        anchor={menu}
        label={tr("applies")}
        value={entry.scope}
        items={props.scopes.map((s) => ({
          value: s.id,
          label: scopeName(s.id, s.label),
          icon: s.id === MEMORY_GLOBAL ? "globe" : "folder",
        }))}
        onPick={(scope) => {
          if (scope === entry.scope || busy) return;
          setBusy(true);
          setError(undefined);
          props
            .onMove(scope)
            .catch((e: unknown) => {
              if (mounted.current) setError(e instanceof Error ? e.message : String(e));
            })
            .finally(() => {
              if (mounted.current) setBusy(false);
            });
        }}
        onClose={() => setMenu(null)}
      />
    </div>
  );
}

/** The notes agents ask to write in a project's memory, answered here as in their thread. */
function ReviewList(props: { review: MemoryReview[] }) {
  if (!props.review.length) return <p className="memnone">{tr("nothingToReview")}</p>;
  const answer = (r: MemoryReview, optionId: "allow" | "reject") =>
    connection.send({
      type: "permission.respond",
      threadId: r.threadId,
      itemId: r.itemId,
      optionId,
    });
  return (
    <div className="memlist">
      {props.review.map((r) => (
        <div key={r.itemId} className="memrv">
          <I n="bubble" s={15} />
          <div className="memrvt">
            <p>{r.text || tr("clearMemory")}</p>
            <small>
              {r.replace ? tr("replacesAll") : tr("for")}
              {tr("threadIn", r.projectName, r.threadTitle, longWhen(r.at))}
            </small>
          </div>
          <div className="memrva">
            <button className="memno press" onClick={() => answer(r, "reject")}>
              {tr("decline")}
            </button>
            <button className="memyes ok press" onClick={() => answer(r, "allow")}>
              {tr("keep")}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** « Retenir »: a note of the user's, for everywhere or one project. */
function RememberPop(props: {
  anchor: HTMLElement | null;
  /** On a phone: a page of its own, as a note is. */
  page: boolean;
  scopes: MemoryOverview["scopes"];
  projects: Project[];
  onClose: () => void;
  onRemember: (scope: string, text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [scope, setScope] = useState(MEMORY_GLOBAL);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const open = !!props.anchor;
  const validScope = props.scopes.some((s) => s.id === scope) ? scope : MEMORY_GLOBAL;
  useEffect(() => {
    if (!open) return;
    setText("");
    setError(undefined);
  }, [open]);
  useEffect(() => {
    if (!props.scopes.some((s) => s.id === scope)) setScope(MEMORY_GLOBAL);
  }, [props.scopes, scope]);
  const label = props.scopes.find((s) => s.id === validScope)?.label ?? tr("everywhere");
  const save = () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    props.onRemember(validScope, text.trim()).then(
      () => {
        setBusy(false);
        props.onClose();
      },
      (e: unknown) => {
        setBusy(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  const body: ReactNode = (
    <>
      <textarea
        className="memin"
        aria-label={tr("noteLabel")}
        placeholder={tr("rememberWhat")}
        rows={3}
        autoFocus
        maxLength={2000}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          }
        }}
      />
      <div className="memrow">
        <span className="memdim">{tr("applies")}</span>
        <button
          className="memscope press"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(e) => setMenu(menu ? null : e.currentTarget)}
        >
          <ScopeLabel scope={validScope} label={label} projects={props.projects} />
          <I n="down" s={13} />
        </button>
      </div>
      {error && <p className="memerr">{error}</p>}
      <div className="cfa">
        <button className="b2 ink press" disabled={!text.trim() || busy} onClick={save}>
          {tr("saveNote")}
        </button>
        <button className="b2 soft press" onClick={props.onClose}>
          {tr("cancel")}
        </button>
      </div>
      <DropMenu
        open={!!menu}
        anchor={menu}
        label={tr("applies")}
        value={validScope}
        items={props.scopes.map((s) => ({
          value: s.id,
          label: scopeName(s.id, s.label),
          icon: s.id === MEMORY_GLOBAL ? "globe" : "folder",
        }))}
        onPick={setScope}
        onClose={() => setMenu(null)}
      />
    </>
  );
  if (props.page) {
    return (
      <NotePage open={open} label={tr("saveNote")} onClose={props.onClose}>
        <h1 className="lt">{tr("saveNote")}</h1>
        <div className="mempop rgfull">{body}</div>
      </NotePage>
    );
  }
  return (
    <Pop
      open={open}
      anchor={props.anchor}
      onClose={props.onClose}
      title={tr("saveNote")}
      className="mempop"
    >
      {body}
    </Pop>
  );
}

/** Where the notes opened by hand are kept, in this browser: their dot of the day stays out. */
const READ_KEY = "moonagentic.memoire.lues";

/** A note as it was written: opened once, the same note rewritten later gets its dot back. */
function readKey(entry: MemoryEntry): string | undefined {
  const at = writtenAt(entry);
  return at === undefined ? undefined : `${entry.id}@${at}`;
}

function readNotes(): Set<string> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(READ_KEY) ?? "[]");
    return new Set(Array.isArray(kept) ? kept.filter((k) => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

/** Adds a note to those read, keeping only the last hundred. */
function keepRead(read: Set<string>, key: string): Set<string> {
  const next = new Set([...read, key].slice(-100));
  try {
    localStorage.setItem(READ_KEY, JSON.stringify([...next]));
  } catch {
    // A private window: the dot comes back next time, nothing else changes.
  }
  return next;
}
