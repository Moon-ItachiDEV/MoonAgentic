import { region } from "../i18n/locale.ts";
import type { ReadingPlace, ReadingPoint } from "@moonagentic/protocol";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { connection, newId } from "../connection.ts";
import { appLock } from "../app-lock.ts";
import { ArtifactSheet } from "../components/Artifacts.tsx";
import { FileView } from "../components/WorktreeFiles.tsx";
import { Sheet } from "../v2/Sheet.tsx";

function FilePlace({ place }: { place: Extract<ReadingPlace, { kind: "file" }> }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = ref.current?.querySelectorAll<HTMLElement>('[role="row"]')[place.line - 1];
    if (row) {
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "center" });
    }
  }, [place]);
  return (
    <div ref={ref} className="detail-page">
      <p>
        {place.path} · ligne {place.line}
      </p>
      <FileView
        read={{ text: place.text, path: place.path }}
        change={undefined}
        onShowChange={() => {}}
      />
    </div>
  );
}
export function ResumeReading({
  onClose,
  onOpen,
}: {
  onClose: () => void;
  onOpen: (threadId: string, itemId: string, section?: number) => void;
}) {
  const state = useSyncExternalStore(connection.subscribe, connection.getState);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [points, list] = useState<ReadingPoint[]>();
  const [error, setError] = useState(false);
  const [busy, working] = useState(false);
  const [result, set] = useState<{ threadId: string; place: ReadingPlace }>();
  const [turn, reload] = useState(0);
  const lifetime = useRef(0);
  useEffect(() => {
    const run = ++lifetime.current;
    setError(false);
    list(undefined);
    set(undefined);
    void connection.ask({ type: "reading.list", requestId: newId() }).then(
      (r) => {
        if (run === lifetime.current) list(r.points);
      },
      () => {
        if (run === lifetime.current) setError(true);
      },
    );
    return () => {
      lifetime.current++;
    };
  }, [turn]);
  const accessible = (threadId: string) => {
    const s = connection.getState();
    const thread = s.threads.find((t) => t.id === threadId);
    return (
      !appLock.locked() &&
      s.ready &&
      s.status === "open" &&
      thread &&
      s.projects.some((p) => p.id === thread.projectId && !p.locked)
    );
  };
  const open = async (point: ReadingPoint) => {
    const gen = lifetime.current;
    working(true);
    try {
      const { threadId, place } = await connection.ask({
        type: "reading.resume",
        requestId: newId(),
        id: point.id,
      });
      if (gen !== lifetime.current) return;
      if (!place || !threadId || !accessible(threadId)) {
        setError(true);
        return;
      }
      if (place.kind === "message") {
        onOpen(threadId, place.itemId, place.section);
        return;
      }
      set({ threadId, place });
    } catch {
      if (gen === lifetime.current) setError(true);
    } finally {
      working(false);
    }
  };
  const unavailable =
    error || state.status !== "open" || !!(result && !accessible(result.threadId));
  if (locked) return null;
  if (!unavailable && result?.place.kind === "artifact")
    return (
      <ArtifactSheet
        artifact={result.place.artifact}
        version={result.place.version}
        online
        onClose={onClose}
      />
    );
  return (
    <Sheet
      open
      tall={result?.place.kind === "file"}
      title="Reprendre une lecture"
      onClose={onClose}
    >
      {!unavailable && result?.place.kind === "file" ? (
        <FilePlace place={result.place} />
      ) : (
        <div className="detail-page">
          {unavailable ? (
            <p role="status">
              Lecture indisponible. Le repère a expiré, la source a changé ou elle n’est plus
              accessible.
            </p>
          ) : !points ? (
            <p>Recherche des repères…</p>
          ) : !points.length ? (
            <p>
              Aucun repère actif. Utilise « Relayer la lecture » depuis une réponse, un fichier ou
              un artefact publié.
            </p>
          ) : (
            points.map((p) => (
              <button
                className="b2 soft press"
                key={p.id}
                disabled={busy}
                onClick={() => void open(p)}
              >
                {{ message: "Message", file: "Fichier", artifact: "Artefact" }[p.kind]} ·{" "}
                {p.id.slice(-4)} · {new Date(p.createdAt).toLocaleTimeString(region())}
              </button>
            ))
          )}
          <button className="b2 soft press" disabled={busy} onClick={() => reload((v) => v + 1)}>
            Actualiser les repères
          </button>
        </div>
      )}
    </Sheet>
  );
}
