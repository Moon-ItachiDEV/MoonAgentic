import { tr } from "../i18n/text.ts";
import { openDelivery } from "../delivery/open.ts";
import type { Thread, PullRequestInfo } from "@moonagentic/protocol";
import { lazy, Suspense, useState } from "react";
import { connection } from "../connection.ts";
import {
  canMerge,
  conflictFixRequest,
  fixCiRequest,
  prBoard,
  type PrRow,
  prSteps,
} from "../pr-board.ts";
import { Glyph, I } from "../v2/I.tsx";
import { usePullRequest } from "../use-pull-request.ts";

const MergeSheet = lazy(() => import("./PrCard.tsx").then((m) => ({ default: m.MergeSheet })));

const STEP_CLASS = { done: "ok", failed: "err", running: "run", yours: "cur", next: "" } as const;

/** One open pull request: where it stands on GitHub, read live, and what can be done from here. */
function Card(props: { row: PrRow; onOpenThread: (id: string) => void }) {
  const { row } = props;
  const { thread } = row;
  const { pr, error, merge } = usePullRequest(thread, thread.pr);
  const [merging, setMerging] = useState<PullRequestInfo | null>(null);
  const [mergeSeen, setMergeSeen] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const busy = thread.status === "running";
  const failed = pr?.checks.some((c) => c.state === "failed");

  const ask = (text: string) => {
    setSendError(null);
    if (!connection.send({ type: "thread.send", threadId: thread.id, text })) {
      setSendError(tr("noConnection"));
      return;
    }
    props.onOpenThread(thread.id);
  };

  return (
    <div className="prc2" data-kind={row.kind}>
      <div className="prh">
        <a className="prn" href={row.pr.url} target="_blank" rel="noopener noreferrer">
          #{row.pr.number}
        </a>
        {busy ? (
          <span className="wkp">
            <Glyph />
            {tr("assigned")}
          </span>
        ) : row.kind === "ready" ? (
          <span className="okp">{tr("readyToMerge")}</span>
        ) : row.kind === "unknown" ? (
          <span className="ppill">{tr("prToVerify")}</span>
        ) : row.kind === "failed" ? (
          <span className="errp">{tr("checksFailed")}</span>
        ) : row.kind === "conflict" ? (
          <span className="errp">{tr("conflictShort")}</span>
        ) : row.kind === "blocked" ? (
          <span className="errp">{tr("blocked")}</span>
        ) : row.kind === "pending" ? (
          <span className="wkp">
            <i className="t2-spin" />
            {row.pr.mergePending && row.pr.checks !== "pending"
              ? tr("checking")
              : tr("runningChecks")}
          </span>
        ) : (
          <span className="ppill">{tr("draft")}</span>
        )}
      </div>
      <b className="sct">{pr?.title ?? thread.title}</b>
      {thread.workspace?.branch && (
        <span className="mono prb">
          <I n="branch" s={12} />
          {thread.workspace.branch}
        </span>
      )}
      {pr ? (
        <div className="steps">
          {prSteps(pr).map((s) =>
            s.url ? (
              <a
                key={s.key}
                className={`stp2 ${STEP_CLASS[s.state]}`}
                href={s.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <i />
                {s.label}
              </a>
            ) : (
              <span key={s.key} className={`stp2 ${STEP_CLASS[s.state]}`}>
                <i />
                {s.label}
              </span>
            ),
          )}
        </div>
      ) : (
        <p className="pcw">{error ?? tr("readingGithub")}</p>
      )}
      {(row.kind === "ready" || sendError) && <p className="pcw">{sendError ?? row.note}</p>}
      <div className="rqa">
        <button className="b2 soft press" onClick={() => props.onOpenThread(thread.id)}>
          {tr("openThread")}
        </button>
        {pr && failed && !busy && (
          <button className="b2 ink press" onClick={() => ask(fixCiRequest(pr))}>
            {tr("askToFix")}
          </button>
        )}
        {pr && !failed && pr.conflicts && !busy && (
          <button className="b2 ink press" onClick={() => ask(conflictFixRequest(pr))}>
            {tr("resolveConflict")}
          </button>
        )}
        {pr && canMerge(pr) && (
          <button
            className="b2 ink press"
            onClick={() => {
              setMergeSeen(true);
              setMerging(pr);
            }}
          >
            {tr("merge")}
          </button>
        )}
      </div>
      {pr && mergeSeen && (
        <Suspense fallback={null}>
          <MergeSheet target={merging} pr={pr} onMerge={merge} onClose={() => setMerging(null)} />
        </Suspense>
      )}
    </div>
  );
}

/**
 * « Pull requests »: the open pull requests of the threads, those that need the user first,
 * each with its steps as GitHub gives them; then the ones merged today.
 */
export function PullRequests(props: { threads: Thread[]; onOpenThread: (id: string) => void }) {
  const board = prBoard(props.threads);
  const [tab, setTab] = useState<"open" | "merged">("open");
  return (
    <div className="view" id="view">
      <div className="ovtabs" role="tablist" aria-label={tr("pullRequests")}>
        <button role="tab" aria-selected={tab === "open"} onClick={() => setTab("open")}>
          {tr("openPrs")} {board.rows.length}
        </button>
        <button role="tab" aria-selected={tab === "merged"} onClick={() => setTab("merged")}>
          {tr("mergedPlural")}
        </button>
      </div>
      <div className="search-tools">
        <button className="press" onClick={() => openDelivery()}>
          {tr("dependenciesReleases")}
        </button>
      </div>
      {tab === "open" ? (
        board.rows.length ? (
          board.rows.map((r) => (
            <Card key={r.thread.id} row={r} onOpenThread={props.onOpenThread} />
          ))
        ) : (
          <div className="empty2">
            <span className="eic">
              <I n="check" s={24} />
            </span>
            <b>{tr("noOpenPr")}</b>
          </div>
        )
      ) : board.merged.length ? (
        <div className="ins prm">
          {board.merged.map((t) => (
            <a key={t.id} className="it" href={t.pr!.url} target="_blank" rel="noopener noreferrer">
              <span className="ic mg">
                <I n="merge" s={17} />
              </span>
              <span className="tx">
                {t.title}
                <small>
                  #{t.pr!.number} {tr("mergedToday")}
                </small>
              </span>
            </a>
          ))}
        </div>
      ) : (
        <div className="empty">
          <span className="ei">
            <I n="merge" s={24} />
          </span>
          <b>{tr("noMergeToday")}</b>
        </div>
      )}
      <div className="end" />
    </div>
  );
}
