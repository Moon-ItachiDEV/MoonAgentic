import { tr, count as plural } from "../i18n/text.ts";
import { changesText } from "../i18n/messages/changes.ts";
import { trackDiff } from "../DesktopSession.tsx";
import { desktopShell } from "../desktop.ts";
import {
  fileMarks,
  readCommitBatch,
  writeCommitBatch,
  rememberReview,
  resumeReview,
  type Marks,
  type ReviewView,
} from "../desktop-resume.ts";
import type { ReviewFile, Thread } from "@moonagentic/protocol";
import { useStudy, EvidenceBadge, StudyView } from "../changes/Study.tsx";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { connection, newId, type Review } from "../connection.ts";
import {
  type DiffLine,
  findRow,
  type LineComment,
  parsePatch,
  placeComments,
  reviewMessage,
  rowPlace,
  withoutFile,
} from "../diff.ts";
import { baseName } from "../file-tree.ts";
import { conflictRequest, type Forecast, forecastLine } from "../forecast.ts";
import { readReviewDrafts, writeReviewDrafts } from "../review-drafts.ts";
import { Glyph, I } from "../v2/I.tsx";
import { Sheet } from "../v2/Sheet.tsx";
import { type Confirmation, ConfirmDialog } from "./ConfirmDialog.tsx";
import { WorktreeFiles } from "./WorktreeFiles.tsx";

const STATUS: Record<ReviewFile["status"], string | undefined> = {
  get added() {
    return changesText("added");
  },
  modified: undefined,
  get deleted() {
    return changesText("deleted");
  },
  get renamed() {
    return changesText("renamed");
  },
};

/** Files that often hold secrets start unticked, so they never leave by accident. */
export function looksSecret(file: string): boolean {
  const name = file.slice(file.lastIndexOf("/") + 1).toLowerCase();
  return (
    /^\.env($|\.)/.test(name) ||
    /\.(pem|key|p12|pfx|keystore|jks)$/.test(name) ||
    /^id_(rsa|dsa|ecdsa|ed25519)/.test(name) ||
    /^(credentials|secrets?)(\.|$)/.test(name) ||
    name === ".npmrc" ||
    name === ".netrc"
  );
}

/** How long a sent review may take to start the agent before its remarks come back. */
const SEND_WAIT = 10_000;

const dirName = (file: string) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");

/** The remark being written: the line it goes on, found again by its code if lines move. */
type Editing = { id?: string; line: number; removed: boolean; code: string; text: string };

/** One changed file's numbered diff: each line is open to a remark for the agent. */
function FileDiff(props: {
  study: ReturnType<typeof useStudy>;
  file: ReviewFile;
  canComment: boolean;
  /** This file's remarks, by row of its diff as it is now. */
  comments: Map<number, LineComment> | undefined;
  onComment: (comment: LineComment) => void;
  onRemove: (id: string) => void;
}) {
  const { file, study } = props;
  const anchor = useRef<HTMLDivElement>(null);
  const jump = study.jump?.path === file.path ? study.jump.row : undefined;
  useEffect(() => {
    if (jump !== undefined)
      anchor.current
        ?.querySelector<HTMLElement>('[data-diff-row="' + jump + '"]')
        ?.scrollIntoView({ block: "center" });
  }, [jump, file]);
  const lines = useMemo(() => parsePatch(file.patch), [file.patch]);
  const [editing, setEditing] = useState<Editing | null>(null);
  // Found again on each render: a fresh diff moves the box with its line.
  const editRow = editing ? findRow(lines, editing, file.truncated) : -1;

  const edit = (line: DiffLine, row: number, comment: LineComment | undefined) => {
    if (editRow === row) return setEditing(null);
    const place = rowPlace(line);
    if (!place) return;
    setEditing({ id: comment?.id, ...place, code: line.text, text: comment?.text ?? "" });
  };

  const save = () => {
    if (!editing?.text.trim()) return;
    props.onComment({
      id: editing.id ?? newId(),
      path: file.path,
      line: editing.line,
      removed: editing.removed,
      code: editing.code,
      text: editing.text,
    });
    setEditing(null);
  };

  if (!file.patch)
    return (
      <p className="pcw">
        {file.added === null ? changesText("binaryFile") : changesText("empty")}
      </p>
    );
  return (
    <div
      className="dfc"
      ref={anchor}
      role="table"
      aria-label={changesText("changesFor", file.path)}
    >
      {lines.map((line, i) => {
        const key = `${i}:${line.kind}:${line.text}`;
        if (line.kind === "hunk" || line.kind === "note")
          return (
            <div
              key={key}
              data-diff-row={i}
              data-jump={jump === i || undefined}
              className="dl hk"
              role="row"
            >
              <span />
              <span />
              <span className="dt mono">{line.text}</span>
            </div>
          );
        const comment = props.comments?.get(i);
        const kind = line.kind === "add" ? " add" : line.kind === "del" ? " del" : "";
        return (
          <div key={key} data-diff-row={i} data-jump={jump === i || undefined} className="dlg">
            <button
              className={`dl${kind}${editRow === i ? " sel" : ""}`}
              role="row"
              disabled={!props.canComment}
              title={props.canComment ? changesText("comment") : undefined}
              onClick={() => edit(line, i, comment)}
            >
              <span className="dn mono">{line.new ?? line.old ?? ""}</span>
              <span className="dk mono">
                {line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}
              </span>
              <span className="dt mono">{line.text || " "}</span>
            </button>
            {study.report && line.kind === "add" && line.new !== undefined && (
              <EvidenceBadge
                data={study.report.byFile.get(file.path)?.get(line.new)}
                inspect={() => study.inspect(file.path, i)}
              />
            )}
            {editing && editRow === i ? (
              <div className="dce">
                <textarea
                  className="rni dct"
                  autoFocus
                  rows={2}
                  aria-label={changesText("forAgent")}
                  placeholder={changesText("changeHere")}
                  value={editing.text}
                  onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      save();
                    }
                    if (e.key === "Escape") {
                      // Only the box closes: the sheet stays.
                      e.preventDefault();
                      e.stopPropagation();
                      setEditing(null);
                    }
                  }}
                />
                <div className="dbt">
                  {comment && (
                    <button
                      className="b2 soft press"
                      onClick={() => {
                        props.onRemove(comment.id);
                        setEditing(null);
                      }}
                    >
                      {tr("remove")}
                    </button>
                  )}
                  <button className="b2 ink press" disabled={!editing.text.trim()} onClick={save}>
                    {comment ? tr("edit") : tr("add")}
                  </button>
                </div>
              </div>
            ) : (
              comment && (
                <button className="dcm" onClick={() => edit(line, i, comment)}>
                  <span className="ppill">
                    <I n="bubble" s={13} />
                    {tr("you")}
                  </span>
                  {comment.text}
                </button>
              )
            )}
          </div>
        );
      })}
      {file.truncated && (
        <div className="dl hk">
          <span />
          <span />
          <span className="dt mono">{changesText("clipped")}</span>
        </div>
      )}
    </div>
  );
}

const isOnline = () => connection.getState().status === "open";

/**
 * « Modifications »: what the thread's agent changed on its branch. The files first, each
 * ticked or not for the commit; a file opens on its numbered diff, where any line takes a
 * remark, sent to the agent in one turn; then commit, push and pull request.
 */
export function ReviewPanel({
  open,
  thread,
  review,
  initialView,
  onClose,
}: {
  open: boolean;
  thread: Thread;
  review: Review | undefined;
  initialView?: ReviewView;
  onClose: () => void;
}) {
  const files = review?.files;
  const study = useStudy(review, thread.id, open);
  const studyLink = (
    <div className="search-tools">
      <button className="press" onClick={() => study.inspect()}>
        {changesText("testsHeading")}
      </button>
    </div>
  );
  const workspace = thread.workspace;
  const running = thread.status === "running" || thread.status === "waiting";
  const [message, setMessage] = useState(thread.title);
  /** The tab shown: the branch's changes, or every file of its folder. */
  const [tab, setTab] = useState<"changes" | "files">(initialView?.tab ?? "changes");
  /** The changed file whose diff is open, by path. */
  const [shown, setShown] = useState<string | null>(null);
  /** The file of the folder being read, by path. */
  const [reading, setReading] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  // Defaults apply only until the first manual choice. After that, a refresh must not
  // silently add a newly arrived or renamed path to the commit.
  const [before] = useState(() => initialView ?? readCommitBatch(thread.id));
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(before ? new Set() : null);
  const manual = selection !== null;
  useEffect(() => {
    if (!files) return;
    const available = new Set(files.map((f) => f.path));
    setSelection((previous) => {
      if (!previous) return previous;
      const next = new Set([...previous].filter((path) => available.has(path)));
      return next.size === previous.size ? previous : next;
    });
  }, [files]);
  // Kept on this device until they are sent: closing the sheet does not lose them.
  const [comments, setComments] = useState<LineComment[]>(() => readReviewDrafts(thread.id));
  useEffect(() => writeReviewDrafts(thread.id, comments), [thread.id, comments]);
  /** The remarks just sent, until the agent's turn starts; they come back if it does not. */
  const [sending, setSending] = useState<string[] | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [preview, showPreview] = useState(false);
  const sendTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Where the branch stands against the one it started from, asked again after each turn. */
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [forecastError, setForecastError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  /** Why the last merge or request to the agent did not go. */
  const [syncError, setSyncError] = useState<string | null>(null);
  const [asks, setAsks] = useState(0);
  const ticked = (f: ReviewFile) => selection?.has(f.path) ?? !looksSecret(f.path);
  const picked = files?.filter(ticked) ?? [];
  // Each remark found again on its file and line in the review as it is now.
  const placed = useMemo(() => placeComments(files, comments), [files, comments]);
  const remarks = placed.all;
  const lost = remarks.filter((c) => c.lost);
  const file = shown ? files?.find((f) => f.path === shown) : undefined;
  const hasFiles = !!workspace?.base && !thread.archived;

  // Opened again, it starts from its list.
  useEffect(() => {
    if (!open) return;
    setShown(null);
    setReading(null);
    setError(null);
    showPreview(false);
  }, [open]);

  const resume = useRef(before);
  const choose = (next: ReadonlySet<string>) => {
    // A user action wins over an older asynchronous fingerprint comparison.
    resume.current = undefined;
    setSelection(next);
  };
  const [wakeNote, explainWake] = useState<string>();
  const [stamps, mark] = useState<{ files: ReviewFile[]; values: Marks }>();
  useEffect(() => {
    if (!open || !files || (!manual && !desktopShell()?.saveView)) return;
    let current = true;
    void fileMarks(files)
      .catch(() => [])
      .then((values) => {
        if (!current) return;
        mark({ files, values });
        if (!resume.current) return;
        const restored = resumeReview(resume.current, values);
        resume.current = undefined;
        setSelection(restored.selection);
        setShown(restored.shown);
        explainWake(restored.message);
      });
    return () => {
      current = false;
    };
  }, [files, open, manual]);
  useEffect(() => {
    if (!open || !files || !selection || resume.current) return;
    const marks = stamps?.files === files ? stamps.values : [];
    writeCommitBatch(
      thread.id,
      rememberReview(
        "changes",
        null,
        files.filter((f) => selection.has(f.path)),
        marks,
        false,
      ),
    );
  }, [open, thread.id, selection, files, stamps]);
  useEffect(() => {
    if (!open || !desktopShell()?.saveView) return;
    return trackDiff(
      thread.id,
      rememberReview(
        tab,
        shown,
        picked,
        stamps && stamps.files === files ? stamps.values : [],
        !!reading,
      ),
    );
  });
  // The server holds the files; ask on opening, once the branch exists, whenever a
  // turn starts or ends, and on each change of tab: files written meanwhile show up. Asked
  // again on a new connection: an answer on its way was lost with the one before.
  const online = useSyncExternalStore(connection.subscribe, isOnline);
  useEffect(() => {
    if (open && online) connection.send({ type: "workspace.review", threadId: thread.id });
  }, [open, online, thread.id, running, workspace?.base, tab]);

  const canForecast = !!workspace?.base && !!workspace.baseBranch && !thread.archived;
  useEffect(() => {
    if (!open || !online || !canForecast || running) return;
    let live = true;
    connection.ask({ type: "workspace.forecast", requestId: newId(), threadId: thread.id }).then(
      (reply) => {
        if (!live) return;
        setForecast({ target: reply.target, behind: reply.behind, conflicts: reply.conflicts });
        setForecastError(null);
      },
      (e: unknown) => live && setForecastError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [open, online, thread.id, canForecast, running, workspace?.base, asks]);

  const refresh = () => {
    connection.send({ type: "workspace.review", threadId: thread.id });
    setAsks((n) => n + 1);
  };

  const sync = async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      await connection.request({ type: "workspace.sync", requestId: newId(), threadId: thread.id });
    } catch (e) {
      setSyncError(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncing(false);
      refresh();
    }
  };

  const askMerge = () => {
    if (!forecast || running) return;
    setSyncError(null);
    if (
      !connection.send({
        type: "thread.send",
        threadId: thread.id,
        text: conflictRequest(forecast),
      })
    )
      setSyncError(tr("noConnection"));
    else onClose();
  };

  const rejectFile = async (f: ReviewFile) => {
    try {
      await connection.request({
        type: "workspace.rejectFile",
        requestId: newId(),
        threadId: thread.id,
        path: f.path,
        ...(f.from ? { from: f.from } : {}),
      });
      // Its remarks have nothing left to be about: they would reach the agent as lost.
      setComments((c) => withoutFile(c, f));
      setShown(null);
    } finally {
      refresh();
    }
  };

  const shipWith = async (pr: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await connection.request({
        type: "workspace.ship",
        requestId: newId(),
        threadId: thread.id,
        message: message.trim(),
        pr,
        // A rename goes with the path it had, so the old file leaves with the new one.
        files: picked.flatMap((f) => (f.from ? [f.path, f.from] : [f.path])),
      });
      connection.send({ type: "workspace.review", threadId: thread.id });
      // The pull request has its card in the thread: the sheet has nothing more to say.
      writeCommitBatch(thread.id);
      setSelection(null);
      connection.notify(pr ? changesText("pushedRequest") : changesText("pushed"));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // The agent's turn started: the remarks reached it and leave the list.
  useEffect(() => {
    if (!sending || !running) return;
    clearTimeout(sendTimer.current);
    const sent = new Set(sending);
    setComments((c) => c.filter((comment) => !sent.has(comment.id)));
    setSending(null);
  }, [sending, running]);
  useEffect(() => () => clearTimeout(sendTimer.current), []);

  const sendRemarks = () => {
    if (!remarks.length || running || sending) return;
    setSendError(null);
    const sent = connection.send({
      type: "thread.send",
      threadId: thread.id,
      text: reviewMessage(remarks),
    });
    if (!sent) {
      setSendError(changesText("offline"));
      return;
    }
    setSending(remarks.map((c) => c.id));
    // Refused by the server (the agent busy, the thread closed): nothing starts, and the
    // remarks stay here to send again.
    sendTimer.current = setTimeout(() => {
      setSending(null);
      setSendError(changesText("notStarted"));
    }, SEND_WAIT);
    onClose();
  };

  const added = files?.reduce((n, f) => n + (f.added ?? 0), 0) ?? 0;
  const removed = files?.reduce((n, f) => n + (f.removed ?? 0), 0) ?? 0;
  // One change to the branch at a time: no push while it merges, and the other way round.
  const canShip = !busy && !syncing && !running && !!message.trim() && picked.length > 0;
  const canReject = !thread.archived && !running && !syncing && !busy;
  const sendBar = remarks.length > 0 && (
    <>
      <button
        className="b2 soft press"
        disabled={!!sending}
        onClick={() => {
          setComments([]);
          setSendError(null);
        }}
      >
        {changesText("clear")}
      </button>
      <button
        className="b2 soft press"
        aria-label={changesText("reviewRemarks")}
        onClick={() => showPreview(true)}
      >
        {changesText("readAgain")}
      </button>
      <button
        className="b2 ink press"
        disabled={running || !!sending}
        title={running ? changesText("working") : undefined}
        onClick={sendRemarks}
      >
        {sending ? changesText("sending") : changesText("sendComments", remarks.length)}
      </button>
    </>
  );

  const lostItems = lost.map((c) => (
    <div key={c.id} className="dcm lost" role="status">
      <span className="ppill">
        {changesText("changedLine")} {baseName(c.path)}:{c.line}
      </span>
      {c.text}
      <button
        className="b2 soft press"
        disabled={!!sending}
        onClick={() => setComments((all) => all.filter((x) => x.id !== c.id))}
      >
        {tr("remove")}
      </button>
    </div>
  ));

  const head = study.active
    ? {
        title: changesText("reviewByBlock"),
        sub: study.focus ? changesText("detail") : changesText("groups"),
      }
    : file
      ? { title: baseName(file.path), sub: dirName(file.path) || STATUS[file.status] }
      : reading
        ? { title: baseName(reading), sub: dirName(reading) }
        : { title: tr("changes") };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={head.title}
      {...(head.sub ? { sub: head.sub } : {})}
      {...(file || reading || study.active
        ? {
            onBack: () => {
              if (study.active) {
                if (study.focus) study.setFocus(undefined);
                else study.show(false);
                return;
              }
              study.setJump(undefined);
              setShown(null);
              setReading(null);
            },
          }
        : {})}
      tall
      className="dsh"
    >
      {study.active && files ? (
        <StudyView
          s={study}
          files={files}
          omitted={review?.omitted}
          onRaw={(target) => {
            study.show(false);
            study.setJump({ path: target.path, row: target.row });
            setShown(target.path);
          }}
        />
      ) : file ? (
        <>
          <div className="sbody dfb">
            {wakeNote && (
              <p role="status" className="pcw">
                {wakeNote}
              </p>
            )}
            {studyLink}
            {looksSecret(file.path) && <p className="pcw t-err">{changesText("secret")}</p>}
            <FileDiff
              study={study}
              key={file.path}
              file={file}
              canComment={!thread.archived}
              comments={placed.rows.get(file.path)}
              onComment={(comment) =>
                setComments((c) =>
                  c.some((x) => x.id === comment.id)
                    ? c.map((x) => (x.id === comment.id ? comment : x))
                    : [...c, comment],
                )
              }
              onRemove={(id) => setComments((c) => c.filter((x) => x.id !== id))}
            />
            {canReject && (
              <div className="mga drj">
                <button
                  className="b2 soft press"
                  aria-label={changesText("revert", file.path)}
                  onClick={() =>
                    setConfirm({
                      title:
                        file.status === "added"
                          ? changesText("removeNew")
                          : changesText("revertToBase"),
                      text: changesText("loss"),
                      action: changesText("cancelChanges"),
                      run: () => rejectFile(file),
                    })
                  }
                >
                  {changesText("cancelChanges")}
                </button>
              </div>
            )}
          </div>
          {sendBar && <div className="dbar">{sendBar}</div>}
        </>
      ) : (
        <div className="sbody">
          {wakeNote && (
            <p role="status" className="pcw">
              {wakeNote}
            </p>
          )}
          {workspace && !reading && (
            <div className="dsum">
              <span className="mono">{workspace.branch}</span>
              {!!files?.length && (
                <>
                  <span className="dpl">+{added}</span>
                  <span className="dmi">−{removed}</span>
                </>
              )}
            </div>
          )}
          {hasFiles && !reading && (
            <div className="ovtabs dtabs" role="tablist">
              <button
                role="tab"
                aria-selected={tab === "changes"}
                onClick={() => setTab("changes")}
              >
                {tr("changes")}
                {!!files?.length && <span className="cnt">{files.length}</span>}
              </button>
              <button role="tab" aria-selected={tab === "files"} onClick={() => setTab("files")}>
                {tr("files")}
              </button>
            </div>
          )}
          {canForecast && !reading && (forecastError || (forecast && forecast.behind > 0)) && (
            <div className="dsy" role="status">
              <span
                className="tx"
                title={forecast?.conflicts.length ? forecast.conflicts.join("\n") : undefined}
              >
                {forecastError ?? (forecast && forecastLine(forecast))}
              </span>
              {forecast &&
                forecast.behind > 0 &&
                (forecast.conflicts.length ? (
                  <button
                    className="b2 soft press"
                    disabled={running || syncing || busy}
                    title={running ? changesText("working") : undefined}
                    onClick={askMerge}
                  >
                    {changesText("ask")}
                  </button>
                ) : (
                  <button
                    className="b2 soft press"
                    disabled={running || syncing || busy}
                    title={running ? changesText("working") : undefined}
                    onClick={() => void sync()}
                  >
                    {syncing ? changesText("syncing") : changesText("sync")}
                  </button>
                ))}
            </div>
          )}
          {syncError && <p className="pcw t-err">{syncError}</p>}
          {tab === "changes" && !!files?.length && studyLink}
          {tab === "files" && hasFiles ? (
            <WorktreeFiles
              thread={thread}
              files={files}
              path={reading}
              onRead={setReading}
              onShowChange={(path) => {
                setTab("changes");
                setReading(null);
                setShown(path);
              }}
            />
          ) : !workspace?.base ? (
            <p className="pcw">{changesText("branch")}</p>
          ) : review?.error ? (
            <p className="pcw t-err">
              {changesText("unreadableChanges")} {review.error}
            </p>
          ) : !files ? (
            <p className="pcw">
              <span className="shimmer">{changesText("loading")}</span>
            </p>
          ) : files.length === 0 ? (
            <>
              <p className="pcw">{changesText("unchanged")}</p>
              {lostItems}
            </>
          ) : (
            <>
              <div className="ins">
                {files.map((f) => {
                  const on = ticked(f);
                  const notes = placed.rows.get(f.path)?.size ?? 0;
                  const where = [dirName(f.path), STATUS[f.status]].filter(Boolean).join(" · ");
                  return (
                    <div key={f.path} className="it dfr">
                      <button
                        className={`tick${on ? " on" : ""}`}
                        role="checkbox"
                        aria-checked={on}
                        disabled={busy}
                        aria-label={changesText("send", f.path)}
                        title={on ? changesText("included") : changesText("excluded")}
                        onClick={() => {
                          const next = new Set(picked.map((p) => p.path));
                          if (on) next.delete(f.path);
                          else next.add(f.path);
                          choose(next);
                        }}
                      >
                        {on && <I n="check" s={13} />}
                      </button>
                      <button
                        className="dfo"
                        title={f.from ? `${f.from} → ${f.path}` : f.path}
                        onClick={() => setShown(f.path)}
                      >
                        <span className="tx">
                          {baseName(f.path)}
                          {looksSecret(f.path) ? (
                            <small className="mer">{changesText("secret")}</small>
                          ) : (
                            where && <small className="mono">{where}</small>
                          )}
                        </span>
                        {notes > 0 && <span className="cnt w">{notes}</span>}
                        {f.added === null ? (
                          <span className="dfd">{changesText("binaryShort")}</span>
                        ) : (
                          <>
                            <span className="dpl">+{f.added}</span>
                            {!!f.removed && <span className="dmi">−{f.removed}</span>}
                          </>
                        )}
                        <I n="right" s={15} />
                      </button>
                    </div>
                  );
                })}
              </div>
              {files.length > 1 && (
                <button
                  className="rvw"
                  disabled={busy}
                  onClick={() => {
                    const all = picked.length < files.length;
                    choose(new Set(all ? files.map((f) => f.path) : []));
                  }}
                >
                  {picked.length < files.length
                    ? changesText("selectAll", picked.length, files.length)
                    : changesText("deselectAll")}
                </button>
              )}
              {!!review?.omitted && <p className="pcw">{plural("otherFiles", review.omitted)}</p>}
              {lostItems}
              {sendError && <p className="pcw t-err">{sendError}</p>}
              {error && <p className="pcw t-err">{error}</p>}
              {sendBar ? (
                <div className="dbar in">{sendBar}</div>
              ) : (
                <div className="dship">
                  <details className="commit-batch">
                    <summary>{changesText("batch", picked.length, files.length)}</summary>
                    <ul>
                      {picked.map((f) => (
                        <li key={f.path}>
                          {f.from && (
                            <>
                              <bdi>{f.from}</bdi> →{" "}
                            </>
                          )}
                          <bdi>{f.path}</bdi>
                        </li>
                      ))}
                    </ul>
                  </details>
                  {selection && <small className="pcw">{changesText("sendWarning")}</small>}
                  {running && (
                    <span className="ppill">
                      <Glyph />
                      {tr("agentWorking")}
                    </span>
                  )}
                  <input
                    className="rni"
                    disabled={busy}
                    aria-label={changesText("message")}
                    placeholder={changesText("message")}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                  <div className="dbt">
                    {workspace?.pullRequest ? (
                      // A pull request taken over: its commits go to it, no other is opened.
                      <button
                        className="b2 ink press"
                        disabled={!canShip}
                        onClick={() => void shipWith(false)}
                      >
                        {changesText("pushTo", workspace.pullRequest)}
                      </button>
                    ) : (
                      <>
                        <button
                          className="b2 soft press"
                          disabled={!canShip}
                          onClick={() => void shipWith(false)}
                        >
                          {changesText("push")}
                        </button>
                        <button
                          className="b2 ink press"
                          disabled={!canShip}
                          onClick={() => void shipWith(true)}
                        >
                          {changesText("pr")}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {preview && open && remarks.length > 0 && (
        <Sheet open tall onClose={() => showPreview(false)} title={changesText("remarksPreview")}>
          <div className="detail-page review-preview">
            {remarks.map((c) => (
              <section key={c.id} className="detail-card">
                <h3>
                  <bdi>{c.path}</bdi>
                </h3>
                <p>{changesText(c.removed ? "oldLine" : "newLine", c.line)}</p>
                {c.lost && <strong>{changesText("movedComment")}</strong>}
                <h4>{changesText("originalCode")}</h4>
                <pre>{c.code || changesText("emptyLine")}</pre>
                <h4>{changesText("instruction")}</h4>
                <p className="review-note">{c.text}</p>
              </section>
            ))}
            <details className="detail-card">
              <summary>{changesText("completeMessage")}</summary>
              <pre>{reviewMessage(remarks)}</pre>
            </details>
          </div>
        </Sheet>
      )}
      {confirm && <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />}
    </Sheet>
  );
}
