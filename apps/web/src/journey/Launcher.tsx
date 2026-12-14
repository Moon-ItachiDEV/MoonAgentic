import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { connection } from "../connection.ts";
import { tr } from "../i18n/text.ts";

const Viewer = lazy(() => import("./Viewer.tsx"));
export function JourneyLauncher({ compact = false }: { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const session = connection.journey;
  const { mode } = useSyncExternalStore(session.subscribe, session.get);
  const idle = mode === "off" || mode === "ended";
  if (compact && idle && !open) return null;
  const label = idle
    ? "pathOpen"
    : mode === "tracking"
      ? "pathView"
      : mode === "armed"
        ? "pathBadge"
        : mode === "pending"
          ? "pathPending"
          : "pathBadgeListen";
  return (
    <>
      <button
        className={compact ? "mini press journey-badge" : "mini press"}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {tr(label)}
      </button>
      {open && (
        <Suspense fallback={<span role="status">{tr("preparing")}</span>}>
          <Viewer onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
