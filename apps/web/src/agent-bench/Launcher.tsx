import { lazy, Suspense, useState } from "react";
import { tr } from "../i18n/text.ts";
import { I } from "../v2/I.tsx";

const Bench = lazy(() => import("./Bench.tsx"));
export function BenchLauncher() {
  const [open, show] = useState(false);
  return (
    <>
      <div className="ins">
        <button className="it" aria-haspopup="dialog" onClick={() => show(true)}>
          <span className="tx">
            {tr("benchTitle")}
            <small>{tr("benchDesc")}</small>
          </span>
          <I n="right" s={15} />
        </button>
      </div>
      {open && (
        <Suspense fallback={<p role="status">{tr("preparing")}</p>}>
          <Bench onClose={() => show(false)} />
        </Suspense>
      )}
    </>
  );
}
