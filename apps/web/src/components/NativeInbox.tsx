import { sharingText } from "../i18n/messages/sharing.ts";
import { tr } from "../i18n/text.ts";
import type { AgentInfo, Thread, Project } from "@moonagentic/protocol";
import { useEffect, useRef, useState } from "react";
import { appLock } from "../app-lock.ts";
import { connection } from "../connection.ts";
import {
  type DesktopShare,
  type DesktopDraft,
  type NativeOffer,
  type ShareContent,
} from "../desktop.ts";
import { conflict } from "../native-inbox.ts";
import { Sheet } from "../v2/Sheet.tsx";

function Photo({ file }: { file: ShareContent["files"][number] }) {
  const [url, set] = useState<string>();
  useEffect(() => {
    if (!file.image) return;
    const src = URL.createObjectURL(new Blob([file.image], { type: file.type }));
    set(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return url ? (
    <img
      src={url}
      alt={file.name}
      style={{ maxInlineSize: "100%", maxBlockSize: 140, objectFit: "contain" }}
    />
  ) : null;
}
export function NativeInbox({
  share,
  offer,
  projects,
  threads,
  agents,
  initial,
  onDone,
  onClose,
}: {
  share: DesktopShare;
  offer: NativeOffer;
  projects: Project[];
  threads: Thread[];
  agents: AgentInfo[];
  initial?: string;
  onDone: (d: DesktopDraft) => void;
  onClose: () => void;
}) {
  const [chosen, pick] = useState(
    initial || projects.find((p) => !p.archived && !p.locked)?.id || "",
  );
  const [target, select] = useState("");
  const [agentId, assign] = useState(agents.find((a) => a.available)?.id ?? "");
  const [text, write] = useState("");
  const [content, load] = useState<ShareContent>();
  const [exclude, remove] = useState<string[]>([]);
  const [error, warn] = useState("");
  const [busy, work] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const project = projects.find((p) => p.id === chosen && !p.archived && !p.locked);
  const choices = threads.filter(
    (t) => t.projectId === project?.id && !t.archived && !t.bot && t.kind !== "coordinator",
  );
  const thread = choices.find((t) => t.id === target);
  useEffect(() => {
    if (!project) {
      load(undefined);
      write("");
      remove([]);
    }
  }, [project]);
  const agent = agents.find((a) => a.id === (target ? thread?.agentId : agentId) && a.available);
  const selected = content?.files.filter((f) => f.image && !exclude.includes(f.name)) ?? [];
  const clear = () => {
    load(undefined);
    write("");
    remove([]);
    warn("");
  };
  const cancel = () => {
    alive.current = false;
    share.cancel(offer.id);
    onClose();
  };
  const inspect = async (finish: boolean) => {
    if (!project || busy || (finish && (!content || !agent || (target && !thread)))) return;
    work(true);
    warn("");
    try {
      const fresh = await share.read(
        offer.id,
        project.id,
        finish ? content?.fingerprint : undefined,
      );
      if (!alive.current || appLock.locked()) return;
      const state = connection.getState();
      if (
        state.status !== "open" ||
        !state.projects.some((p) => p.id === chosen && !p.locked && !p.archived)
      ) {
        clear();
        warn(sharingText("accessProjectInterrupted"));
        return;
      }
      if ("error" in fresh) {
        clear();
        warn(fresh.error);
        return;
      }
      if (!finish) {
        load(fresh);
        write(fresh.text);
        return;
      }
      if (
        !agent ||
        !state.agents.some((a) => a.id === agent.id && a.available) ||
        (target &&
          !state.threads.some(
            (t) =>
              t.id === target &&
              t.agentId === agent.id &&
              t.projectId === project.id &&
              !t.archived &&
              !t.bot &&
              t.kind !== "coordinator",
          ))
      ) {
        warn(sharingText("destinationHasChangedCheckThread"));
        return;
      }
      const draft: DesktopDraft = {
        id: offer.id,
        projectId: project.id,
        threadId: thread?.id,
        agentId: agent.id,
        text,
        files: selected.map(
          (f) => new File([f.image!], f.name.split("/").at(-1)!, { type: f.type }),
        ),
      };
      const issue = conflict(draft);
      if (issue) {
        warn(issue);
        return;
      }
      share.cancel(offer.id);
      onDone(draft);
    } catch {
      warn(sharingText("selectionCouldntPreparedTryAgain"));
    } finally {
      if (alive.current) work(false);
    }
  };
  return (
    <Sheet open tall onClose={cancel} title={sharingText("draftDesktop")}>
      <div className="detail-page">
        <p>
          {sharingText(
            "nothingSentAgentPreviewExpires",
            offer.source === "text"
              ? sharingText("textClipboard")
              : sharingText("selectedFiles", offer.count),
          )}
        </p>
        <section className="detail-card">
          <label>
            {sharingText("destinationProject")}
            <select
              value={project?.id ?? ""}
              disabled={busy}
              onChange={(e) => {
                pick(e.target.value);
                select("");
                clear();
              }}
            >
              <option value="">{sharingText("chooseProject")}</option>
              {projects
                .filter((p) => !p.locked && !p.archived)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
          {project && <small>{project.path}</small>}
          {project && (
            <label>
              {sharingText("destinationThread")}
              <select
                value={target}
                disabled={busy}
                onChange={(e) => {
                  select(e.target.value);
                  warn("");
                }}
              >
                <option value="">{sharingText("newThread")}</option>
                {choices.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {target ? (
            <p>
              {sharingText(
                "threadsAgentChooseNewThread",
                agent?.name ?? sharingText("unavailable"),
              )}
            </p>
          ) : (
            <label>
              {sharingText("receivingAgent")}
              <select
                value={agent?.id ?? ""}
                disabled={busy}
                onChange={(e) => assign(e.target.value)}
              >
                <option value="">{sharingText("chooseAgent")}</option>
                {agents
                  .filter((a) => a.available)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {!project && <p role="status">{sharingText("firstOpenProjectCanAccess")}</p>}
          {project && !content && (
            <button className="b2 soft press" disabled={busy} onClick={() => void inspect(false)}>
              {sharingText("loadPreview")}
            </button>
          )}
        </section>
        {project && content && (
          <>
            <section className="detail-card">
              {content.files.map((f) => (
                <div key={f.name}>
                  <p>
                    <bdi>{f.name}</bdi>
                    {sharingText("bytes", f.type, f.size)}
                  </p>
                  {f.image && (
                    <>
                      <Photo file={f} />
                      <label className="check-line">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={!exclude.includes(f.name)}
                          onChange={(e) =>
                            remove(
                              e.target.checked
                                ? exclude.filter((p) => p !== f.name)
                                : [...exclude, f.name],
                            )
                          }
                        />
                        {sharingText("includeImage")}
                      </label>
                    </>
                  )}
                </div>
              ))}
              <label>
                {sharingText("draftText")}
                <textarea
                  rows={7}
                  maxLength={45000}
                  readOnly={busy}
                  value={text}
                  onChange={(e) => write(e.target.value)}
                />
              </label>
              <p>{sharingText("checkSensitiveInformationBeforeContinue")}</p>
              <strong>
                {project.name} · {thread?.title ?? sharingText("newThread")} ·{" "}
                {agent?.name ?? sharingText("agentUnavailable")}
              </strong>
            </section>
          </>
        )}
        {busy && <p role="status">{sharingText("checking")}</p>}
        {error && <p role="alert">{error}</p>}
        <div className="detail-actions">
          <button className="b2 soft press" onClick={cancel}>
            {tr("cancel")}
          </button>
          {project && content && (
            <button
              className="b2 ink press"
              disabled={
                busy || !agent || (!!target && !thread) || (!selected.length && !text.trim())
              }
              onClick={() => void inspect(true)}
            >
              {sharingText("placeDraft")}
            </button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
