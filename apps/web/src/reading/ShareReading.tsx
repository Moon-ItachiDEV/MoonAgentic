import { readingText } from "../i18n/messages/reading.ts";
import { region } from "../i18n/locale.ts";
import type { ReadingPoint, ReadingTarget } from "@moonagentic/protocol";
import { useState } from "react";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { sections } from "./report.ts";

export function ShareReading({
  threadId,
  target,
  body,
  lineCount,
}: {
  threadId: string;
  target: ReadingTarget;
  body?: string;
  lineCount?: number;
}) {
  const [open, show] = useState(false);
  const [point, setPoint] = useState<ReadingPoint>();
  const [busy, working] = useState(false);
  const [error, setError] = useState(false);
  const [line, setLine] = useState(1);
  const [section, choose] = useState(-1);
  const send = async () => {
    working(true);
    setError(false);
    try {
      const reply = await connection.ask({
        type: "reading.share",
        requestId: newId(),
        threadId,
        target:
          target.kind === "file"
            ? { ...target, line }
            : target.kind === "message" && section >= 0
              ? { ...target, section }
              : target,
      });
      setPoint(reply.points[0]);
    } catch {
      setError(true);
    } finally {
      working(false);
    }
  };
  const titles = open && body ? sections(body) : [];
  return (
    <>
      <button
        className="b2 soft press"
        onClick={() => {
          show(true);
          setError(false);
          setPoint(undefined);
          setLine(1);
          choose(-1);
        }}
      >
        {readingText("relay")}
      </button>
      {open && (
        <Sheet open onClose={() => show(false)} title={readingText("relay")}>
          <div className="detail-page">
            <section className="detail-card">
              {point ? (
                <p role="status">
                  {readingText(
                    "relayPoint",
                    point.id.slice(-4),
                    new Date(point.until).toLocaleTimeString(region()),
                  )}
                </p>
              ) : (
                <>
                  <p>{readingText("how")}</p>
                  {target.kind === "file" && (
                    <label>
                      {readingText("line")}
                      <input
                        type="number"
                        min={1}
                        max={lineCount ?? 1}
                        value={line || ""}
                        onChange={(e) => setLine(Number(e.target.value))}
                      />
                    </label>
                  )}
                  {target.kind === "artifact" && (
                    <p>{readingText("artifactVersion", target.version)}</p>
                  )}
                  {titles.length > 0 && (
                    <label>
                      {readingText("section")}
                      <select value={section} onChange={(e) => choose(Number(e.target.value))}>
                        <option value={-1}>{readingText("message")}</option>
                        {titles.map((s) => (
                          <option key={s.index} value={s.index}>
                            {s.index + 1}. {s.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {error && <p role="alert">{readingText("relayFailed")}</p>}
                  <button
                    className="b2 ink press"
                    disabled={
                      busy ||
                      (target.kind === "file" &&
                        (!Number.isInteger(line) || line < 1 || line > (lineCount ?? 1)))
                    }
                    onClick={() => void send()}
                  >
                    {readingText("publish")}
                  </button>
                </>
              )}
            </section>
          </div>
        </Sheet>
      )}
    </>
  );
}
