import { appText } from "../i18n/messages/app.ts";
import { tr } from "../i18n/text.ts";
import type {
  Artifact,
  ArtifactKind,
  ArtifactVersion,
  Item,
  Project,
  Thread,
} from "@moonagentic/protocol";
import {
  lazy,
  Suspense,
  type CSSProperties,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  type ArtifactFilter,
  artifactKey,
  artifactLine,
  artifactName,
  byProject,
  counts,
  deleteItems,
  deleteQuestion,
  FILTERS,
  filtered,
  KIND_LABEL,
  pickedLabel,
  workingKey,
} from "../artifacts.ts";
import { connection, newId } from "../connection.ts";
import { isDiscussionsProject } from "../default-models.ts";
import { shortAgo } from "../project-threads.ts";
import { seenAgo } from "../remote.ts";
import { Dropdown } from "../v2/Dropdown.tsx";
import { I } from "../v2/I.tsx";
import { Sheet } from "../v2/Sheet.tsx";
import "../v2/artefacts.css";
import { scrRoot } from "../v2/scr.ts";
import { useExit } from "../v2/use-exit.ts";
import { ShareReading } from "../reading/ShareReading.tsx";
import { ArtifactPreview, useArtifactUrl, useSeen } from "./ArtifactThumb.tsx";
import { type Confirmation, ConfirmDialog } from "./ConfirmDialog.tsx";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const Studio = lazy(() => import("../studio/Studio.tsx"));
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
        aria-label={tr("version")}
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
          label={tr("version")}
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
                {tr("version")} {v.n}
                {v.n === last ? appText("current") : ""}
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

/**
 * One artifact shown as it is, from an address that works for some minutes. A page runs its
 * scripts in a sandbox of its own: nothing of the app's is in its reach, and nothing it does
 * leaves the page.
 */
function Preview({
  artifact,
  online,
  onOpenThread,
  onDelete,
  version: first,
}: {
  artifact: Artifact;
  online: boolean;
  /** Not given in the thread itself, which is already open. */
  onOpenThread?: ((id: string) => void) | undefined;
  /** Given in « Artefacts » only. */
  onDelete?: ((artifact: Artifact) => void) | undefined;
  /** The version shown first; the latest when none. */
  version?: number | undefined;
}) {
  const [studio, show] = useState(false);
  const [version, setVersion] = useState<number | undefined>(first);
  const { url, error, load, versions } = useArtifactUrl(artifact, true, online, version);
  const name = artifactName(artifact);
  return (
    <div className="sbody artv">
      <div className="pcm">
        {versions && versions.all.length > 1 ? (
          <VersionMenu shown={versions.shown} versions={versions.all} onPick={setVersion} />
        ) : (
          artifact.path && <span className="mono">{artifact.path}</span>
        )}
      </div>
      <div className={`artst k-${artifact.kind}`}>
        {error ? (
          <div className="empty2" role="alert">
            <span className="eic e">
              <I n="errc" s={24} />
            </span>
            <b>{error}</b>
            <button className="newth press" disabled={!online} onClick={load}>
              {tr("retry")}
            </button>
          </div>
        ) : !url ? (
          <span className="t2-spin" role="status" aria-label={tr("load")} />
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
      <div className="rqa">
        <button
          className="b2 soft press"
          aria-label={tr("reloadPreview")}
          disabled={!online}
          onClick={load}
        >
          <I n="refresh" s={16} />
          {tr("refreshContent")}
        </button>
        {url && (
          <a className="b2 soft press" href={url} target="_blank" rel="noopener noreferrer">
            <I n="ext" s={16} />
            {tr("newTab")}
          </a>
        )}
        {url && (
          <>
            <button className="b2 soft press" onClick={() => show(true)}>
              {tr("visualStudio")}
            </button>
            {studio && (
              <Suspense fallback={null}>
                <Studio
                  key={versions?.shown}
                  artifact={artifact}
                  url={url}
                  version={versions?.shown}
                  onClose={() => show(false)}
                />
              </Suspense>
            )}
          </>
        )}
        {artifact.id && versions && url && (
          <ShareReading
            key={versions.shown}
            threadId={artifact.threadId}
            target={{ kind: "artifact", artifactId: artifact.id, version: versions.shown }}
          />
        )}
        {onDelete && (
          <button
            className="b2 soft dng press"
            aria-label={tr("deleteThis", name)}
            disabled={!online}
            onClick={() => onDelete(artifact)}
          >
            <I n="trash" s={16} />
            {tr("removeForever")}
          </button>
        )}
        {onOpenThread && (
          <button className="b2 ink press" onClick={() => onOpenThread(artifact.threadId)}>
            {tr("openThread")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Held this long without moving, a finger opens a card's menu. */
const HOLD_MS = 480;

/**
 * A card's menu, opened by a right click, a long press or its « ⋯ »: select it, or delete it.
 * `bind(artifact)` gives the card what it needs; `menu` is drawn once, anywhere.
 */
function useCardMenu(actions: {
  /** In selection already, a long press picks the card instead. */
  selecting: boolean;
  online: boolean;
  onPick: (artifact: Artifact) => void;
  onSelect: (artifact: Artifact) => void;
  onDelete: (artifact: Artifact) => void;
}) {
  const [at, setAt] = useState<{ artifact: Artifact; x: number; y: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  /** A long press did its part: the click that ends it must not open the card. */
  const held = useRef(false);
  const open = !!at;

  const drop = useCallback(() => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  }, []);

  useEffect(() => drop, [drop]);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Element)) setAt(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setAt(null);
    };
    const moved = () => setAt(null);
    // After this press ends: the press that opened the menu must not close it.
    const timer = setTimeout(() => document.addEventListener("pointerdown", away));
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", moved);
    window.addEventListener("scroll", moved, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", moved);
      window.removeEventListener("scroll", moved, true);
    };
  }, [open]);

  const show = (artifact: Artifact, x: number, y: number) =>
    actions.selecting ? actions.onPick(artifact) : setAt({ artifact, x, y });
  const bind = (artifact: Artifact) => ({
    onContextMenu: (event: React.MouseEvent) => {
      event.preventDefault();
      show(artifact, event.clientX, event.clientY);
    },
    onPointerDown: (event: React.PointerEvent) => {
      held.current = false;
      if (event.pointerType === "mouse") return;
      const { clientX: x, clientY: y } = event;
      drop();
      hold.current = {
        x,
        y,
        timer: setTimeout(() => {
          held.current = true;
          show(artifact, x, y);
          navigator.vibrate?.(8);
        }, HOLD_MS),
      };
    },
    onPointerMove: (event: React.PointerEvent) => {
      const start = hold.current;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) drop();
    },
    onPointerUp: drop,
    onPointerCancel: drop,
    onClickCapture: (event: React.MouseEvent) => {
      if (!held.current) return;
      held.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  });
  /** The « ⋯ » of a card: the menu opens under it. */
  const more = (artifact: Artifact, button: HTMLElement) => {
    const box = button.getBoundingClientRect();
    setAt({ artifact, x: box.right - 236, y: box.bottom + 6 });
  };
  const act = (run: (artifact: Artifact) => void) => () => {
    if (!at || !actions.online) return;
    setAt(null);
    run(at.artifact);
  };

  const menu =
    at &&
    createPortal(
      <div
        ref={ref}
        className="pmenu still rowm"
        role="menu"
        aria-label={tr("actionsOf", artifactName(at.artifact))}
        style={{ "--x": `${at.x}px`, "--y": `${at.y}px` } as CSSProperties}
      >
        <button
          className="pi2"
          role="menuitem"
          disabled={!actions.online}
          onClick={act(actions.onSelect)}
        >
          <I n="okc" s={20} />
          <span className="nm">{tr("select")}</span>
        </button>
        <div className="psep" />
        <button
          className="pi2 dng"
          role="menuitem"
          disabled={!actions.online}
          onClick={act(actions.onDelete)}
        >
          <I n="trash" s={20} />
          <span className="nm">{tr("deleteMenu")}</span>
        </button>
      </div>,
      scrRoot(),
    );

  return { bind, more, menu, openFor: at ? artifactKey(at.artifact) : null };
}

/**
 * « Artefacts »: the pages, images and PDFs the agents made in their threads' own branches,
 * found again each time a turn ends, to look at as they are: one project's on its own page,
 * every project's on the general one, a section each. One can be deleted from its menu, or
 * several at once once selected.
 */
export function Artifacts({
  projectId,
  threads,
  projects,
  online,
  onOpenThread,
}: {
  /** Only this project's; every project's, by section, when none. */
  projectId?: string | undefined;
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
  /** Set while cards are being selected: the keys of those picked. */
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const asked = useRef(0);
  const load = useCallback(() => {
    const seq = ++asked.current;
    setError(null);
    setLoading(true);
    connection
      .ask({ type: "artifacts.list", requestId: newId(), ...(projectId ? { projectId } : {}) })
      .then(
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
  }, [projectId]);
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
  const selecting = picked !== null;
  // Only what is still listed, and shown: a filter changed hides nothing that would then go.
  const chosen = shown.filter((a) => picked?.has(artifactKey(a)));
  const everything = selecting && shown.length > 0 && chosen.length === shown.length;

  useEffect(() => {
    if (all.length === 0) setPicked(null);
  }, [all.length]);

  const pick = (a: Artifact) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(artifactKey(a))) next.add(artifactKey(a));
      return next;
    });
  const askDelete = (gone: Artifact[]) => {
    if (!gone.length) return;
    setConfirm({
      ...deleteQuestion(gone),
      action: tr("removeForever"),
      // The box stays open, and says why, until the server has really deleted them.
      run: async () => {
        const reply = await connection.ask({
          type: "artifacts.delete",
          requestId: newId(),
          items: deleteItems(gone),
          ...(projectId ? { projectId } : {}),
        });
        // A list asked for before is older than this one.
        asked.current += 1;
        setList({ artifacts: reply.artifacts, capped: reply.capped });
        setLoading(false);
        setNow(Date.now());
        setPicked(null);
        const keys = new Set(gone.map(artifactKey));
        setOpen((o) => (o && keys.has(artifactKey(o)) ? null : o));
      },
    });
  };
  const cards = useCardMenu({
    selecting,
    online,
    onPick: pick,
    onSelect: (a) => setPicked(new Set([artifactKey(a)])),
    onDelete: (a) => askDelete([a]),
  });
  // Escape leaves the selection, as « Annuler » does.
  useEffect(() => {
    if (!selecting || confirm) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setPicked(null);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [selecting, confirm]);

  const grid = (items: Artifact[]) => (
    <div className={`agrid${selecting ? " sel" : ""}`}>
      {items.map((a) => {
        const key = artifactKey(a);
        const on = !!picked?.has(key);
        const name = artifactName(a);
        return (
          <div key={key} className="acw">
            <button
              className="acard press"
              title={artifactLine(a, projects, now)}
              aria-pressed={selecting ? on : undefined}
              onClick={() => (selecting ? pick(a) : setOpen(a))}
              {...cards.bind(a)}
            >
              <ArtifactPreview artifact={a} online={online} />
              <span className="af">
                <b>{name}</b>
                <small>{shortAgo(a.mtime, now)}</small>
              </span>
              {selecting && (
                <span className="apick" aria-hidden="true">
                  <I n="check" s={14} />
                </span>
              )}
            </button>
            {!selecting && (
              <button
                className="amore"
                aria-label={tr("actionsOf", name)}
                aria-haspopup="menu"
                aria-expanded={cards.openFor === key}
                onClick={(e) => cards.more(a, e.currentTarget)}
              >
                <I n="dots" s={16} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="view" id="view" role="region" aria-label={tr("artifacts")}>
      {all.length > 0 &&
        (selecting ? (
          <div className="chips asel" role="toolbar" aria-label={tr("selection")}>
            <button onClick={() => setPicked(null)}>{tr("cancel")}</button>
            <span className="asn" aria-live="polite">
              {pickedLabel(chosen.length)}
            </span>
            <span className="sp" />
            <button
              onClick={() => setPicked(everything ? new Set() : new Set(shown.map(artifactKey)))}
            >
              {everything ? tr("none") : tr("everything")}
            </button>
            <button
              className="dng"
              aria-label={tr("removeForever")}
              disabled={!chosen.length || !online}
              onClick={() => askDelete(chosen)}
            >
              <I n="trash" s={15} />
              <span>{tr("removeForever")}</span>
            </button>
          </div>
        ) : (
          <div className="chips" role="group" aria-label={tr("filterByType")}>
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
            {/* Kept in sight on a phone, the filters passing under them. */}
            <span className="aacts">
              <button disabled={!online} onClick={() => setPicked(new Set())}>
                {tr("select")}
              </button>
              <button aria-label={tr("reloadList")} disabled={loading || !online} onClick={load}>
                <I n="refresh" s={15} />
              </button>
            </span>
          </div>
        ))}
      {error && (
        <div className="empty2" role="alert">
          <span className="eic e">
            <I n="errc" s={24} />
          </span>
          <b>{error}</b>
          <button className="newth press" disabled={loading || !online} onClick={load}>
            {tr("retry")}
          </button>
        </div>
      )}
      {list && all.length === 0 && !error && (
        <div className="empty2">
          <span className="eic n">
            <I n="stack" s={24} />
          </span>
          <b>{tr("noArtifact")}</b>
        </div>
      )}
      {shown.length > 0 &&
        (projectId
          ? grid(shown)
          : byProject(shown, projects).map((section) => (
              <section key={section.projectId} className="asec" aria-label={section.name}>
                <h3 className="ash">
                  {section.project && !isDiscussionsProject(section.project) && (
                    <i
                      className={`pdot${section.project.color ? ` pc-${section.project.color}` : ""}`}
                    />
                  )}
                  {section.name}
                  <span className="gcn">{section.artifacts.length}</span>
                </h3>
                {grid(section.artifacts)}
              </section>
            )))}
      {list?.capped && (
        <span className="ppill">
          {all.length} {tr("newest")}
        </span>
      )}
      <div className="end" style={{ height: 40 }} />
      {cards.menu}
      <ArtifactSheet
        artifact={open}
        online={online}
        onClose={() => setOpen(null)}
        onOpenThread={onOpenThread}
        onDelete={(a) => askDelete([a])}
      />
      {confirm && <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />}
    </div>
  );
}

/** One artifact in a tall sheet: from the list, or from its card in a thread. */
export function ArtifactSheet(props: {
  artifact: Artifact | null;
  online: boolean;
  onClose: () => void;
  onOpenThread?: (id: string) => void;
  onDelete?: (artifact: Artifact) => void;
  version?: number;
}) {
  const { artifact } = props;
  return (
    <Sheet
      open={!!artifact}
      onClose={props.onClose}
      title={artifact ? artifactName(artifact) : tr("artifact")}
      tall
      className="artsh"
    >
      {artifact && (
        <Preview
          key={artifactKey(artifact)}
          artifact={artifact}
          online={props.online}
          onOpenThread={props.onOpenThread}
          onDelete={props.onDelete}
          version={props.version}
        />
      )}
    </Sheet>
  );
}

/** True when an artifact card fetches and mounts its inline sandboxed preview. */
export function inlinePreviewActive(
  kind: ArtifactKind,
  seen: boolean,
  collapsed: boolean,
): boolean {
  return kind === "html" && seen && !collapsed;
}

/**
 * Lazy sandboxed inline preview of an HTML artifact: waits until the card enters the viewport
 * (or nears it) before asking the server for a short-lived ticket, and unmounts the iframe when
 * folded so long threads stay light on phones.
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
  const seen = useSeen(box);
  const [collapsed, setCollapsed] = useState(false);

  const active = inlinePreviewActive(item.artifactKind, seen, collapsed);
  const { url, error, load } = useArtifactUrl(artifact, active, online, item.version);

  return (
    <div ref={box} className={`artbox${collapsed ? " folded" : ""}`}>
      <div className="artbar">
        <button
          type="button"
          className="artc-open press"
          aria-label={tr("openArtifact", item.title)}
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
            aria-expanded={!collapsed}
            aria-label={
              collapsed ? tr("previewName", item.title) : tr("collapsePreviewName", item.title)
            }
            title={collapsed ? tr("showPreview") : tr("collapsePreview")}
            onClick={() => setCollapsed((c) => !c)}
          >
            <I n={collapsed ? "down" : "up"} s={15} />
          </button>
          <button
            type="button"
            className="artbtn press"
            aria-label={tr("enlarge", item.title)}
            title={tr("fullSize")}
            onClick={onOpen}
          >
            <I n="ext" s={15} />
          </button>
        </div>
      </div>
      {!collapsed && (
        <div className="artin">
          {error ? (
            <div className="artin-st" role="alert">
              <span>{error}</span>
              <button type="button" className="mini press" disabled={!online} onClick={load}>
                {tr("retry")}
              </button>
            </div>
          ) : !url ? (
            <div className="artin-st">
              {online ? (
                <span className="t2-spin" role="status" aria-label={tr("loadingPreview")} />
              ) : (
                <span>{tr("offline")}</span>
              )}
            </div>
          ) : (
            // Same strict sandbox as the full sheet: opaque origin, scripts only, no network.
            <iframe
              key={url}
              src={url}
              title={tr("previewOf", item.title)}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              loading="lazy"
            />
          )}
        </div>
      )}
    </div>
  );
}
