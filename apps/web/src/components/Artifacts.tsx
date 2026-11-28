import type { Artifact, ArtifactVersion, Item, Project, Thread } from "@moonagentic/protocol";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type ArtifactFilter,
  artifactKey,
  artifactOf,
  artifactLine,
  artifactName,
  counts,
  FILTERS,
  filtered,
  KIND_LABEL,
  workingKey,
} from "../artifacts.ts";
import { connection, newId } from "../connection.ts";
import { shortAgo } from "../project-threads.ts";
import { seenAgo } from "../remote.ts";
import { Dropdown } from "../v2/Dropdown.tsx";
import { I } from "../v2/I.tsx";
import { Sheet } from "../v2/Sheet.tsx";
import { scrRoot, useScrFlag } from "../v2/scr.ts";
import { useExit } from "../v2/use-exit.ts";
import { readPref, writePref } from "../prefs.ts";
import { ImageThumb, scroller, useArtifactUrl } from "./ArtifactThumb.tsx";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The versions of a published artifact, the latest first: one picked is shown. */
function VersionMenu(props: {
  shown: number;
  versions: ArtifactVersion[];
  onPick: (n: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const drop = useExit(open);
  const now = Date.now();
  const last = props.versions[props.versions.length - 1]?.n;
  return (
    <>
      <button
        ref={chip}
        type="button"
        className="ppch"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Version"
        onClick={() => setOpen((on) => !on)}
      >
        v{props.shown}
        <span className="pcv">
          <I n="down" s={13} />
        </span>
      </button>
      {drop.mounted && (
        <Dropdown
          anchor={chip}
          label="Version"
          start
          className={`mcm${drop.leaving ? " out" : ""}`}
          onClose={() => setOpen(false)}
        >
          {[...props.versions].reverse().map((v) => (
            <button
              key={v.n}
              type="button"
              role="menuitemradio"
              aria-checked={v.n === props.shown}
              onClick={() => {
                setOpen(false);
                props.onPick(v.n);
              }}
            >
              <span className="ddt">
                Version {v.n}
                {v.n === last ? " · actuelle" : ""}
                <small>{seenAgo(v.at, now)}</small>
              </span>
              {v.n === props.shown && (
                <span className="ddk">
                  <I n="check" s={15} />
                </span>
              )}
            </button>
          ))}
        </Dropdown>
      )}
    </>
  );
}

/** One artifact as it is, from its address: a picture, a page in a sandbox, a PDF. */
function Stage({
  artifact,
  url,
  error,
  online,
  load,
}: {
  artifact: Artifact;
  url: string | null;
  error: string | null;
  online: boolean;
  load: () => void;
}) {
  const name = artifactName(artifact);
  return (
    <div className={`artst k-${artifact.kind}`}>
      {error ? (
        <div className="empty2" role="alert">
          <span className="eic e">
            <I n="errc" s={24} />
          </span>
          <b>{error}</b>
          <button className="newth press" disabled={!online} onClick={load}>
            Réessayer
          </button>
        </div>
      ) : !url ? (
        <span className="t2-spin" role="status" aria-label="Chargement" />
      ) : artifact.kind === "image" ? (
        <img key={url} src={url} alt={name} />
      ) : artifact.kind === "html" ? (
        // No token on such an address, and nothing the page could run with the app's rights.
        <iframe
          key={url}
          src={url}
          title={name}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
        />
      ) : (
        // The browser's own PDF reader, which a sandbox would turn away.
        <iframe key={url} src={url} title={name} referrerPolicy="no-referrer" />
      )}
    </div>
  );
}

/** What is done with an artifact shown, as small buttons: load it anew, open it in a tab. */
function Tools({
  url,
  online,
  load,
  children,
}: {
  url: string | null;
  online: boolean;
  load: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="artools">
      <button
        type="button"
        className="artbtn press"
        aria-label="Recharger l'aperçu"
        title="Recharger"
        disabled={!online}
        onClick={load}
      >
        <I n="refresh" s={16} />
      </button>
      {url ? (
        <a
          className="artbtn press"
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Ouvrir dans un nouvel onglet"
          title="Nouvel onglet"
        >
          <I n="ext" s={16} />
        </a>
      ) : (
        <span className="artbtn off" aria-hidden>
          <I n="ext" s={16} />
        </span>
      )}
      {children}
    </div>
  );
}

/**
 * One artifact shown as it is, from an address that works for some minutes, in a sheet. A
 * page runs its scripts in a sandbox of its own: nothing of the app's is in its reach, and
 * nothing it does leaves the page.
 */
function Preview({
  artifact,
  online,
  onOpenThread,
  version: first,
}: {
  artifact: Artifact;
  online: boolean;
  /** Not given in the thread itself, which is already open. */
  onOpenThread?: ((id: string) => void) | undefined;
  /** The version shown first; the latest when none. */
  version?: number | undefined;
}) {
  const [version, setVersion] = useState<number | undefined>(first);
  const { url, error, load, versions } = useArtifactUrl(artifact, true, online, version);
  return (
    <div className="sbody artv">
      <div className="pcm">
        {versions && versions.all.length > 1 ? (
          <VersionMenu shown={versions.shown} versions={versions.all} onPick={setVersion} />
        ) : (
          artifact.path && <span className="mono">{artifact.path}</span>
        )}
        <Tools url={url} online={online} load={load}>
          {onOpenThread && (
            <button className="b2 soft press artgo" onClick={() => onOpenThread(artifact.threadId)}>
              Ouvrir le fil
            </button>
          )}
        </Tools>
      </div>
      <Stage artifact={artifact} url={url} error={error} online={online} load={load} />
    </div>
  );
}

/** Where a thread's artifact is shown beside it: which side, from where the thread is. */
export type SplitSide = "page" | "pane" | "coordinator";

/**
 * A thread's published artifact beside its conversation, on a wide screen: large, with its
 * small buttons in its header, and the conversation still there to read and answer. Its
 * other artifacts are a step away, one after the other.
 */
function SplitPane({
  thread,
  items,
  shown,
  side,
  open,
  online,
  onShow,
  onClose,
}: {
  thread: Thread;
  items: Extract<Item, { kind: "artifact" }>[];
  shown: Extract<Item, { kind: "artifact" }>;
  side: SplitSide;
  open: boolean;
  online: boolean;
  onShow: (itemId: string) => void;
  onClose: () => void;
}) {
  const artifact = artifactOf(shown, thread);
  const [version, setVersion] = useState<number>(shown.version);
  const { url, error, load, versions } = useArtifactUrl(artifact, true, online, version);
  const at = items.findIndex((i) => i.id === shown.id);
  // The latest `onClose`: the keys are listened to once while it is open.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    // What was over it when the key went down, before anything closed on it, leaves first.
    const before = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const root = scrRoot();
      if (
        LAYERS.some((flag) => root.classList.contains(flag)) ||
        root.querySelector(".sheet.on, .ddm:not(.out), .pmenu:not(.out), .mpop:not(.out)")
      )
        covered.add(event);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || covered.has(event)) return;
      event.preventDefault();
      close.current();
    };
    // On the window, first and last: everything over it hears the key in between.
    window.addEventListener("keydown", before, true);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("keydown", before, true);
      window.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <aside
      className={`artsplit s-${side}${open ? " on" : ""}`}
      role="region"
      aria-label={`Artefact ${shown.title}`}
      inert={!open}
    >
      <header className="asph">
        <span className="aspi">
          <I
            n={
              shown.artifactKind === "html"
                ? "code"
                : shown.artifactKind === "image"
                  ? "image"
                  : "file"
            }
            s={16}
          />
        </span>
        <h2>{shown.title}</h2>
        {versions && versions.all.length > 1 && (
          <VersionMenu shown={versions.shown} versions={versions.all} onPick={setVersion} />
        )}
        <span className="sp" />
        {items.length > 1 && (
          <div className="aspn">
            <span>
              {at + 1} sur {items.length}
            </span>
            <button
              type="button"
              className="artbtn press"
              aria-label="Artefact précédent"
              title="Précédent"
              disabled={at <= 0}
              onClick={() => onShow(items[at - 1]!.id)}
            >
              <I n="left" s={16} />
            </button>
            <button
              type="button"
              className="artbtn press"
              aria-label="Artefact suivant"
              title="Suivant"
              disabled={at >= items.length - 1}
              onClick={() => onShow(items[at + 1]!.id)}
            >
              <I n="right" s={16} />
            </button>
          </div>
        )}
        <Tools url={url} online={online} load={load}>
          <button
            type="button"
            className="artbtn press"
            aria-label="Fermer l'artefact"
            title="Fermer"
            onClick={onClose}
          >
            <I n="x" s={16} />
          </button>
        </Tools>
      </header>
      <Stage artifact={artifact} url={url} error={error} online={online} load={load} />
    </aside>
  );
}

/** The flags of what floats over the page: a sheet, the composer's or a thread's menu, a plan. */
const LAYERS = ["sh", "pm", "tm", "tp", "sg", "ph", "pl", "upi"];
/** The Escape keys that found something over the pane: closing it may redraw it before it hears them. */
const covered = new WeakSet<Event>();

/** How long the pane takes to slide away before it leaves the page. */
const SPLIT_CLOSE_MS = 420;

/**
 * A thread's artifacts as they are opened from its cards: beside the conversation on a wide
 * screen, in a sheet on a phone. One at a time; another card shows its own in the same place.
 */
export function ArtifactViewer({
  thread,
  items,
  shownId,
  wide,
  side,
  online,
  onShow,
  onClose,
}: {
  thread: Thread;
  /** The thread's published artifacts, in the order of the conversation. */
  items: Extract<Item, { kind: "artifact" }>[];
  shownId: string | null;
  wide: boolean;
  side: SplitSide;
  online: boolean;
  onShow: (itemId: string) => void;
  onClose: () => void;
}) {
  const now = items.find((i) => i.id === shownId);
  // What was shown last, kept while the pane slides away.
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  const [shown, setShown] = useState(false);
  const open = !!now;
  // Closed, the keys go back to the card it was opened from.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) {
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      return;
    }
    const from = opener.current;
    opener.current = null;
    if (from?.isConnected) from.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) {
      setShown(false);
      const timer = setTimeout(() => setLast(undefined), SPLIT_CLOSE_MS);
      return () => clearTimeout(timer);
    }
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  useScrFlag(side === "page" ? "artsp" : "artov", wide && open);
  if (!wide)
    return (
      <ArtifactSheet
        artifact={now ? artifactOf(now, thread) : null}
        online={online}
        version={now?.version}
        onClose={onClose}
      />
    );
  const item = now ?? last;
  if (!item) return null;
  return createPortal(
    <SplitPane
      key={item.id}
      thread={thread}
      items={items}
      shown={item}
      side={side}
      open={open && shown}
      online={online}
      onShow={onShow}
      onClose={onClose}
    />,
    scrRoot(),
  );
}

/**
 * « Artefacts »: the pages, images and PDFs the agents made in their threads' own branches,
 * found again each time a turn ends, to look at as they are.
 */
export function Artifacts({
  threads,
  projects,
  online,
  onOpenThread,
}: {
  threads: Thread[];
  projects: Project[];
  /** Asked only once the connection is open: an ask before then fails at once. */
  online: boolean;
  onOpenThread: (id: string) => void;
}) {
  const [list, setList] = useState<{ artifacts: Artifact[]; capped: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<ArtifactFilter>("all");
  const [open, setOpen] = useState<Artifact | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const asked = useRef(0);
  const load = useCallback(() => {
    const seq = ++asked.current;
    setError(null);
    setLoading(true);
    connection.ask({ type: "artifacts.list", requestId: newId() }).then(
      (reply) => {
        if (seq !== asked.current) return;
        setList({ artifacts: reply.artifacts, capped: reply.capped });
        setError(null);
        setLoading(false);
        setNow(Date.now());
      },
      (e: unknown) => {
        if (seq !== asked.current) return;
        setError(message(e));
        setLoading(false);
      },
    );
  }, []);
  // Asked again whenever a turn starts or ends: what the agent wrote is then on disk.
  const working = workingKey(threads);
  useEffect(() => {
    if (online) load();
  }, [load, working, online]);
  useEffect(
    () => () => {
      asked.current += 1;
    },
    [],
  );

  const all = list?.artifacts ?? [];
  const n = counts(all);
  // A kind none is left of since the last look: back to all of them.
  const active: ArtifactFilter = filter !== "all" && n[filter] === 0 ? "all" : filter;
  const shown = filtered(all, active);
  return (
    <div className="view" id="view" role="region" aria-label="Artefacts">
      {all.length > 0 && (
        <div className="chips" role="group" aria-label="Filtrer par type">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              aria-pressed={active === f.id}
              disabled={f.id !== "all" && n[f.id] === 0}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
              <i>{n[f.id]}</i>
            </button>
          ))}
          <span className="sp" />
          <button aria-label="Actualiser la liste" disabled={loading || !online} onClick={load}>
            <I n="refresh" s={15} />
          </button>
        </div>
      )}
      {error && (
        <div className="empty2" role="alert">
          <span className="eic e">
            <I n="errc" s={24} />
          </span>
          <b>{error}</b>
          <button className="newth press" disabled={loading || !online} onClick={load}>
            Réessayer
          </button>
        </div>
      )}
      {list && all.length === 0 && !error && (
        <div className="empty2">
          <span className="eic n">
            <I n="stack" s={24} />
          </span>
          <b>Aucun artefact</b>
        </div>
      )}
      {shown.length > 0 && (
        <div className="agrid">
          {shown.map((a) => {
            const project = projects.find((p) => p.id === a.projectId);
            return (
              <button
                key={artifactKey(a)}
                className="acard press"
                title={artifactLine(a, projects, now)}
                onClick={() => setOpen(a)}
              >
                {a.kind === "image" ? (
                  <ImageThumb artifact={a} online={online} />
                ) : (
                  <span className="thumb ic">
                    <I n={a.kind === "html" ? "code" : "file"} s={26} />
                  </span>
                )}
                <b>{artifactName(a)}</b>
                <small>
                  {project && (
                    <i className={`pdot${project.color ? ` pc-${project.color}` : ""}`} />
                  )}
                  {KIND_LABEL[a.kind]} · {shortAgo(a.mtime, now)}
                </small>
              </button>
            );
          })}
        </div>
      )}
      {list?.capped && <span className="ppill">{all.length} plus récents</span>}
      <div className="end" style={{ height: 40 }} />
      <ArtifactSheet
        artifact={open}
        online={online}
        onClose={() => setOpen(null)}
        onOpenThread={onOpenThread}
      />
    </div>
  );
}

/** One artifact in a tall sheet: from the list, or from its card in a thread. */
export function ArtifactSheet(props: {
  artifact: Artifact | null;
  online: boolean;
  onClose: () => void;
  onOpenThread?: (id: string) => void;
  version?: number;
}) {
  const { artifact } = props;
  return (
    <Sheet
      open={!!artifact}
      onClose={props.onClose}
      title={artifact ? artifactName(artifact) : "Artefact"}
      tall
      className="artsh"
    >
      {artifact && (
        <Preview
          key={artifactKey(artifact)}
          artifact={artifact}
          online={props.online}
          onOpenThread={props.onOpenThread}
          version={props.version}
        />
      )}
    </Sheet>
  );
}

/** What an inline preview is: waiting for a tap, its page running, or folded to its header. */
export type InlineState = "idle" | "running" | "folded";

/**
 * What an inline preview becomes. Its page runs only once tapped: a page that loops, takes
 * the wheel or the finger, or scrolls itself into view does nothing to the thread before.
 * Gone far out of sight it stops, and folded it stays folded, here, the next time too.
 */
export function inlineNext(
  state: InlineState,
  event: "tap" | "fold" | "unfold" | "away",
): InlineState {
  if (event === "fold") return "folded";
  if (event === "unfold") return state === "folded" ? "idle" : state;
  if (event === "tap") return state === "idle" ? "running" : state;
  return state === "running" ? "idle" : state;
}

/** The inline previews folded on this device, newest last: a few hundred at most. */
const FOLDED = "artifacts.folded";
const MAX_FOLDED = 300;
const foldedOn = (): string[] => {
  try {
    const kept: unknown = JSON.parse(readPref(FOLDED) ?? "[]");
    return Array.isArray(kept) ? kept.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
};
function keepFolded(key: string, folded: boolean) {
  const rest = foldedOn().filter((k) => k !== key);
  writePref(FOLDED, JSON.stringify((folded ? [...rest, key] : rest).slice(-MAX_FOLDED)));
}

/**
 * An HTML artifact in its thread: its header, and below it the page itself once tapped, in
 * the same sandbox as the sheet. Before the tap nothing is asked for or run.
 */
export function InlineHtmlCard({
  artifact,
  item,
  online,
  onOpen,
}: {
  artifact: Artifact;
  item: Extract<Item, { kind: "artifact" }>;
  online: boolean;
  onOpen: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const key = `${item.artifactId}@${item.version}`;
  const [state, setState] = useState<InlineState>(() =>
    foldedOn().includes(key) ? "folded" : "idle",
  );
  const go = (event: Parameters<typeof inlineNext>[1]) => {
    const next = inlineNext(state, event);
    if ((next === "folded") !== (state === "folded")) keepFolded(key, next === "folded");
    setState(next);
  };

  // Running, it stops once more than a screen away: a page out of sight still runs its timers.
  const running = state === "running";
  useEffect(() => {
    const el = box.current;
    if (!el || !running || typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.every((e) => !e.isIntersecting)) setState((s) => inlineNext(s, "away"));
      },
      { root: scroller(el), rootMargin: "100% 0px" },
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, [running]);

  const { url, error, load } = useArtifactUrl(artifact, running, online, item.version);
  const folded = state === "folded";

  return (
    <div ref={box} className={`artbox${folded ? " folded" : ""}`}>
      <div className="artbar">
        <button
          type="button"
          className="artc-open press"
          aria-label={`Ouvrir l'artefact ${item.title}`}
          onClick={onOpen}
        >
          <span className="thumb ic">
            <I n="code" s={18} />
          </span>
          <span className="tx">
            <b>{item.title}</b>
            <small>
              {KIND_LABEL[item.artifactKind]}
              {item.version > 1 ? ` · version ${item.version}` : ""}
            </small>
          </span>
        </button>
        <div className="artact">
          <button
            type="button"
            className="artbtn press"
            aria-expanded={!folded}
            aria-label={
              folded ? `Afficher l'aperçu de ${item.title}` : `Réduire l'aperçu de ${item.title}`
            }
            title={folded ? "Afficher l'aperçu" : "Réduire l'aperçu"}
            onClick={() => go(folded ? "unfold" : "fold")}
          >
            <I n="down" s={16} className={folded ? undefined : "flip"} />
          </button>
          <button
            type="button"
            className="artbtn press"
            aria-label={`Agrandir ${item.title}`}
            title="Ouvrir en grand"
            onClick={onOpen}
          >
            <I n="expand" s={15} />
          </button>
        </div>
      </div>
      {!folded && (
        <div className="artin">
          {state === "idle" ? (
            <button
              type="button"
              className="artin-go press"
              aria-label={`Lancer l'aperçu de ${item.title}`}
              title="Lancer l'aperçu"
              onClick={() => go("tap")}
            >
              <span className="go">
                <I n="play" s={20} />
              </span>
            </button>
          ) : error ? (
            <div className="artin-st" role="alert">
              <span>{error}</span>
              <button type="button" className="mini press" disabled={!online} onClick={load}>
                Réessayer
              </button>
            </div>
          ) : !url ? (
            <div className="artin-st">
              {online ? (
                <span className="t2-spin" role="status" aria-label="Chargement de l'aperçu" />
              ) : (
                <span>Hors ligne</span>
              )}
            </div>
          ) : (
            // Same strict sandbox as the full sheet: opaque origin, scripts only, no network.
            <iframe
              key={url}
              src={url}
              title={`Aperçu de ${item.title}`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
            />
          )}
        </div>
      )}
    </div>
  );
}
