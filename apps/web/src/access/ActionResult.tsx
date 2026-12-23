import { useLayoutEffect, useRef, useState } from "react";
import { keyboardActive } from "./focus.ts";

/** The triggering button was removed or disabled by this operation. Announce
 * by focus OR through a live region. Don't make both speak the same receipt. */
export function ActionResult({ message }: { message: string }) {
  return message ? <Receipt key={message} message={message} /> : null;
}
function Receipt({ message }: { message: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [viaFocus] = useState(keyboardActive);
  useLayoutEffect(() => {
    if (message && viaFocus) ref.current?.focus();
  }, [message, viaFocus]);
  return (
    <div
      ref={ref}
      className="display-status"
      role={viaFocus ? "note" : "status"}
      tabIndex={-1}
      aria-label={viaFocus ? message : undefined}
    >
      <span aria-hidden={viaFocus || undefined}>{message}</span>
    </div>
  );
}
