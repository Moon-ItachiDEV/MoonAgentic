import type { AgentInfo } from "@moonagentic/protocol";
import { lazy, Suspense, useState } from "react";
import { tr } from "../i18n/text.ts";
import { Sheet } from "../v2/Sheet.tsx";

export type ComparisonSource = { agents: AgentInfo[]; agent?: AgentInfo; model?: string };
const Comparison = lazy(() => import("./ModelComparison.tsx"));
export function CompareModels({
  className = "mp-compare",
  ...props
}: ComparisonSource & { className?: string }) {
  const [open, show] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`${className} press`}
        aria-haspopup="dialog"
        onClick={() => show(true)}
      >
        {tr("compareModels")}
      </button>
      {open && (
        <Sheet open tall title={tr("compareModels")} onClose={() => show(false)}>
          <Suspense fallback={<p role="status">{tr("loading")}</p>}>
            <Comparison {...props} />
          </Suspense>
        </Sheet>
      )}
    </>
  );
}
