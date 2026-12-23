import { appText } from "../i18n/messages/app.ts";
import { stamp } from "../i18n/locale.ts";
import { useEffect, useState } from "react";
import { DRAFT_VERSION_PREFIX, discardVersion, versionsFor } from "../draft-history.ts";
import { Sheet } from "../v2/Sheet.tsx";

export function DraftVersions({
  thread,
  current,
  writer,
  restore,
}: {
  thread: string;
  current: string;
  writer: string;
  restore: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState(() => versionsFor(thread));
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (!event.key || event.key.startsWith(DRAFT_VERSION_PREFIX))
        setVersions(versionsFor(thread));
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [thread]);
  useEffect(() => {
    setVersions(versionsFor(thread));
  }, [thread, writer, !current]);
  const others = versions.filter((v) => v.text !== current && v.id !== writer);
  if (!others.length) return null;
  return (
    <>
      <button
        type="button"
        className="b2 soft press draft-alert"
        onClick={() => {
          setVersions(versionsFor(thread));
          setOpen(true);
        }}
      >
        {appText("compareDrafts", others.length)}
      </button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={appText("draftsDevice")}
        sub={appText("otherVersionsKept14Days")}
      >
        <div className="draft-versions">
          <strong>{appText("currentText")}</strong>
          <pre>{current || appText("emptyField")}</pre>
          {others.map((v) => (
            <section key={v.id}>
              <strong>{appText("editor", v.id.slice(-5), stamp(v.at))}</strong>
              <pre>{v.text}</pre>
              <button
                type="button"
                className="b2 ink press"
                onClick={() => {
                  restore(v.text);
                  setOpen(false);
                }}
              >
                {appText("restoreVersion")}
              </button>{" "}
              <button
                type="button"
                className="b2 soft press"
                onClick={() => {
                  discardVersion(v);
                  setVersions(versionsFor(thread));
                }}
              >
                {appText("removeHistory")}
              </button>
            </section>
          ))}
        </div>
      </Sheet>
    </>
  );
}
