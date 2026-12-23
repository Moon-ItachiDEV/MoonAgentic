import { sharingText } from "../i18n/messages/sharing.ts";
import { tr } from "../i18n/text.ts";
import {
  recipientRevision,
  contextWords,
  type ContextTarget,
  type AgentInfo,
  type Thread,
  type Project,
} from "@moonagentic/protocol";
import { useSyncExternalStore, useState } from "react";
import { type Submission } from "../commands.ts";
import { prParts } from "../pr-links.ts";
import { connection, newId } from "../connection.ts";
import { sizeLabel } from "../transfers.ts";
import type { ImageDrafts } from "../use-image-drafts.ts";
import ShareCheck from "./ShareCheck.tsx";

function Excerpts({
  value,
  project,
  thread,
  change,
}: {
  value: string;
  project: Project | undefined;
  thread: Thread | undefined;
  change: (value: string) => void;
}) {
  const [report, setReport] = useState<ContextTarget[] | "busy" | "failed">();
  const links = prParts(value).flatMap((part) => ("link" in part ? [part.link.url] : []));
  const words = contextWords(value);
  const counts = new Map<string, number>();
  for (const name of [...links, ...words.map((w) => w.raw)])
    counts.set(name, 1 + (counts.get(name) ?? 0));
  const preview = async () => {
    if (!project) return;
    setReport("busy");
    try {
      const answer = await connection.ask({
        type: "composer.context",
        requestId: newId(),
        projectId: project.id,
        ...(thread ? { threadId: thread.id } : {}),
        words: words.map((w) => w.raw),
      });
      setReport(answer.targets);
    } catch {
      setReport("failed");
    }
  };
  return (
    <div className="detail-card">
      <h4>{sharingText("textKept", sizeLabel(new TextEncoder().encode(value).length))}</h4>
      <p>{sharingText("excerptsCopyBelowPrAddresses")}</p>
      {links.length > 0 && (
        <ul>
          {[...new Set(links)].map((x) => (
            <li key={x}>
              {x} {counts.get(x)! > 1 && sharingText("duplicate")}
            </li>
          ))}
        </ul>
      )}
      {words.length > 0 && (
        <>
          <p>{sharingText("mentionsCanAutomaticallyAttachFiles")}</p>
          {project && words.length <= 100 && words.every((w) => w.raw.length <= 512) ? (
            <button
              className="b2 soft press"
              disabled={report === "busy"}
              onClick={() => void preview()}
            >
              {sharingText("checkMentionsHost")}
            </button>
          ) : (
            <p>{sharingText("cantCheckList")}</p>
          )}
          {report === "failed" && <p role="status">{sharingText("theseMentionsCantChecked")}</p>}
          <ul>
            {words.slice(0, 100).map((w) => {
              const target =
                Array.isArray(report) &&
                report.find(
                  (t) => t.name === w.name || t.name === w.name.replace(/[.,;:!?)\]'"»]+$/, ""),
                );
              return (
                <li key={w.from}>
                  {w.raw}
                  {counts.get(w.raw)! > 1 && sharingText("duplicate")} ·{" "}
                  {!Array.isArray(report)
                    ? sharingText("notChecked")
                    : !target
                      ? sharingText("leftOutAttachment")
                      : target.canEmbed
                        ? target.inline
                          ? sharingText("textPlanned")
                          : sharingText("textLinkDependingAgent")
                        : sharingText("linkPlanned")}
                  <button
                    className="detail-link"
                    onClick={() => change(value.slice(0, w.from) + value.slice(w.to))}
                  >
                    {sharingText("removeMention")}
                  </button>
                </li>
              );
            })}
          </ul>
          <small>{sharingText("estimateTimeCheckFilesInstructions")}</small>
        </>
      )}
      <small>{sharingText("providerMayAddShortenIgnore")}</small>
    </div>
  );
}

export default function SendPreview({
  thread,
  project,
  agent,
  model,
  mode,
  settings,
  images,
  running,
  isolated,
  busy,
  canSend,
  submission,
  onClose,
  onSend,
}: {
  thread: Thread | undefined;
  project: Project | undefined;
  agent: AgentInfo | undefined;
  model: string | undefined;
  mode: string;
  settings: Record<string, string>;
  images: ImageDrafts;
  running: boolean;
  isolated: boolean;
  busy: boolean;
  canSend: boolean;
  submission: Submission;
  onClose: () => void;
  onSend: (copy: { text: string; expected?: string }) => void;
}) {
  const online = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().status === "open" && connection.getState().ready,
  );
  const expected = thread ? recipientRevision(thread) : undefined;
  const action = submission.kind === "action";
  const source = submission.kind === "send" ? submission.text : "";
  const branch =
    thread?.workspace?.branch ??
    (!thread && project?.git && isolated ? sharingText("newBranch") : "");
  const dest = [
    project?.name ?? tr("discussions"),
    thread?.title ?? tr("newChat"),
    agent?.name ?? sharingText("agentUnavailable"),
    model ?? tr("defaultModel"),
    mode,
    branch,
  ]
    .filter(Boolean)
    .join(" · ");
  const route = location.pathname;
  const revision = JSON.stringify([
    route,
    dest,
    expected,
    agent?.id,
    project?.id,
    settings,
    isolated,
    online,
    images.drafts.map((i) => [i.key, i.image?.id]),
  ]);
  const blocked =
    !online ||
    busy ||
    action ||
    !agent?.available ||
    project?.locked ||
    (!source && images.drafts.length === 0) ||
    (running ? images.drafts.length > 0 : !canSend);
  return (
    <ShareCheck
      title={tr("checkSend")}
      key={JSON.stringify([source, project?.id, thread?.id])}
      source={[source]}
      dest={dest}
      revision={revision}
      label={running ? tr("enqueue") : sharingText("sendCopy")}
      disabled={!!blocked}
      canSendEmpty={images.ready.length > 0}
      onClose={onClose}
      onConfirm={(copies) => {
        const state = connection.getState();
        const current = state.threads.find((t) => t.id === thread?.id);
        if (
          route !== location.pathname ||
          state.status !== "open" ||
          !state.ready ||
          (project && !state.projects.some((p) => p.id === project.id && !p.locked)) ||
          (thread && (!current || expected !== recipientRevision(current)))
        ) {
          onClose();
          connection.notify(sharingText("destinationChangedCheckMessageAgain"));
          return;
        }
        onSend({
          text: running ? copies[0]!.trim() : copies[0]!,
          ...(expected ? { expected } : {}),
        });
      }}
      extra={(value, change) => (
        <>
          {thread && <small>{sharingText("threadProject", thread.id, thread.projectId)}</small>}
          {!online && <p role="status">{sharingText("reconnectionNeeded")}</p>}
          {action ? (
            <p>{sharingText("localCommandGoBackDraft")}</p>
          ) : (
            <>
              <p>
                {running
                  ? sharingText("queuedAfterCurrentTurnWaiting", thread?.queue?.length ?? 0)
                  : sharingText("directSending")}
              </p>
              <div className="detail-card">
                <h4>{sharingText("attachmentsReceivedHost", images.ready.length)}</h4>
                {images.drafts.map((d, i) => (
                  <div className="detail-actions" key={d.key}>
                    <span>
                      {d.image?.name ?? d.name} ·{" "}
                      {d.image ? sizeLabel(d.image.size) : tr("pending")}
                      {d.image &&
                        images.drafts
                          .slice(0, i)
                          .some(
                            (other) =>
                              other.image?.name === d.image!.name &&
                              other.image?.size === d.image!.size,
                          ) &&
                        sharingText("possibleDuplicate")}
                    </span>
                    <button
                      type="button"
                      className="b2 soft press"
                      onClick={() => images.remove(d.key)}
                    >
                      {sharingText("removeDraft")}
                    </button>
                  </div>
                ))}
                {running && images.drafts.length > 0 && (
                  <p>{sharingText("queueTakesNoAttachmentsRemove")}</p>
                )}
                {images.drafts.length > 0 && (
                  <small>{sharingText("alsoCheckNamesContentsAttachments")}</small>
                )}
              </div>
              <Excerpts
                key={value}
                value={value}
                change={change}
                thread={thread}
                project={project}
              />
            </>
          )}
        </>
      )}
    />
  );
}
