import { clockLabel } from "../i18n/locale.ts";
import { tr } from "../i18n/text.ts";
// The Planner's lines of today shown above the phone's « Planner » tab: what waits for him
// first. Fetched on its own, with the Planner's styles.
import type { PlannerTask, Project, Thread } from "@moonagentic/protocol";
import { useMemo } from "react";
import { type PnItem, STATE_LABEL, tabItems, taskItems } from "./model.ts";
import "./planner.css";

export default function PlannerTabList(props: {
  tasks: readonly PlannerTask[];
  threads: readonly Thread[];
  projects: readonly Project[];
  onOpenThread: (id: string) => void;
  onOpenAgenda: () => void;
}) {
  const rows = useMemo(
    () => tabItems(taskItems(props.tasks, props.threads, Date.now())),
    [props.tasks, props.threads],
  );
  const where = (x: PnItem): string => props.projects.find((p) => p.id === x.projectId)?.name ?? "";
  return (
    <>
      {rows.map((x) => (
        <button
          key={x.key}
          className="pi2 pntb"
          role="menuitem"
          onClick={() => (x.threadId ? props.onOpenThread(x.threadId) : props.onOpenAgenda())}
        >
          <span className={`pndt ${x.st}`} />
          <span className="nm">
            {x.title}
            <small>
              {[
                x.st === "next"
                  ? x.time
                    ? clockLabel(x.time)
                    : tr("afterwards")
                  : STATE_LABEL[x.st],
                where(x),
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </span>
        </button>
      ))}
    </>
  );
}
