import {
  PERMISSION_MODES,
  type AccessReport,
  type PermissionMode,
  type Thread,
} from "@moonagentic/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import { connection, newId } from "../connection.ts";

import { useLocale } from "../i18n/locale.ts";
import { accessText } from "../i18n/messages/access.ts";
import { permissionText } from "../i18n/messages/permission.ts";
import { tr } from "../i18n/text.ts";

export function AccessMatrix({
  thread,
  current,
  name,
  apply,
}: {
  thread?: Thread;
  current: PermissionMode;
  name?: string;
  apply: (mode: PermissionMode, revision: string) => void;
}) {
  useLocale();
  const modeName = { supervised: tr("askFirst"), edits: tr("autoEdits"), full: tr("fullAccess") };
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<PermissionMode>(current === "full" ? "supervised" : "full");
  const [report, setReport] = useState<AccessReport>();
  const result = report?.agents;
  const helper = useSyncExternalStore(connection.subscribe, () =>
    thread?.helper ? connection.getState().threads.find((t) => t.id === thread.helper) : undefined,
  );
  const [failed, setFailed] = useState(false);
  const requests = useSyncExternalStore(connection.subscribe, () => connection.getState().requests);
  useEffect(() => {
    setReport(undefined);
    setFailed(false);
    if (!open || !thread) return;
    let here = true;
    connection.ask({ type: "thread.compareAccess", requestId: newId(), threadId: thread.id }).then(
      (reply) => {
        if (here) setReport(reply);
      },
      () => {
        if (here) setFailed(true);
      },
    );
    return () => {
      here = false;
    };
  }, [open, thread, helper, requests]);
  const valid =
    result?.[0]?.threadId === thread?.id &&
    result?.[0]?.current === current &&
    result?.[0]?.agentId === thread?.agentId;
  return (
    <details className="access-preview" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{accessText("summary")}</summary>
      {open && (
        <div className="detail-page">
          <small>{accessText("intro", name ?? accessText("agent"))}</small>
          {!thread ? (
            <>
              <h4>{accessText("before")}</h4>
              <p>{accessText("basic")}</p>
              <p>{accessText("automaticEdits")}</p>
              <p>{accessText("full")}</p>
            </>
          ) : (
            <>
              <label>
                {accessText("profile")}
                <select
                  value={target}
                  onChange={(event) => setTarget(event.target.value as PermissionMode)}
                >
                  {PERMISSION_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {modeName[mode]}
                    </option>
                  ))}
                </select>
              </label>
              {failed ? (
                <p role="alert">{accessText("failed")}</p>
              ) : !result || !report ? (
                <p role="status">{accessText("checking")}</p>
              ) : !valid || !report.revision ? (
                <p>{accessText("changed")}</p>
              ) : (
                <>
                  {result.map((a) => (
                    <section key={a.threadId} className="detail-card">
                      <h4>
                        {connection.getState().agents.find((agent) => agent.id === a.agentId)
                          ?.name ?? permissionText("unknownAgent")}
                        {a.planning && " · " + accessText("plan")}
                      </h4>
                      <small>
                        {modeName[a.current]} → {modeName[target]}
                      </small>
                      {a.actions.map((action, i) => {
                        const before = action.result[a.current],
                          after = action.result[target];
                        return (
                          <div key={i}>
                            <p>
                              {action.example === "pending"
                                ? accessText("pending", action.title)
                                : accessText(action.example)}
                            </p>
                            {before === after ? (
                              <strong>
                                {accessText(before)} · {accessText("same")}
                              </strong>
                            ) : (
                              <strong>
                                {accessText(before)} → {accessText(after)}
                              </strong>
                            )}
                            <br />
                            <small>{accessText(`rule_${action.rule}`)}</small>
                          </div>
                        );
                      })}
                    </section>
                  ))}
                  <button
                    key={report.revision + target}
                    className="b2 ink press"
                    disabled={target === current}
                    onClick={() => {
                      const t = connection.getState().threads.find((t) => t.id === thread.id);
                      if (t?.permissionMode === current && t.agentId === thread.agentId)
                        apply(target, report.revision);
                    }}
                  >
                    {accessText("apply", modeName[target])}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </details>
  );
}
