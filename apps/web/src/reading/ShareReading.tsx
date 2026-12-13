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
        Relayer la lecture
      </button>
      {open && (
        <Sheet open onClose={() => show(false)} title="Relayer la lecture">
          <div className="detail-page">
            <section className="detail-card">
              {point ? (
                <p role="status">
                  Repère {point.id.slice(-4)} disponible jusqu’à{" "}
                  {new Date(point.until).toLocaleTimeString(region())}. Sur l’autre appareil, ouvre
                  la recherche puis « Reprendre une lecture ».
                </p>
              ) : (
                <>
                  <p>
                    Les appareils autorisés pourront reprendre ici pendant dix minutes. Le repère
                    disparaît au redémarrage de l’hôte. Aucun brouillon ni accord n’est transmis.
                  </p>
                  {target.kind === "file" && (
                    <label>
                      Ligne à afficher
                      <input
                        type="number"
                        min={1}
                        max={lineCount ?? 1}
                        value={line || ""}
                        onChange={(e) => setLine(Number(e.target.value))}
                      />
                    </label>
                  )}
                  {target.kind === "artifact" && <p>Version {target.version} de l’artefact</p>}
                  {titles.length > 0 && (
                    <label>
                      Section
                      <select value={section} onChange={(e) => choose(Number(e.target.value))}>
                        <option value={-1}>Message entier</option>
                        {titles.map((s) => (
                          <option key={s.index} value={s.index}>
                            {s.index + 1}. {s.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {error && (
                    <p role="alert">
                      Impossible de créer ce repère. Vérifie la connexion et la source.
                    </p>
                  )}
                  <button
                    className="b2 ink press"
                    disabled={
                      busy ||
                      (target.kind === "file" &&
                        (!Number.isInteger(line) || line < 1 || line > (lineCount ?? 1)))
                    }
                    onClick={() => void send()}
                  >
                    Rendre disponible 10 minutes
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
