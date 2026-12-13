import { stamp } from "../i18n/locale.ts";
import type { RestorePreview, RestoreSource, Thread } from "@moonagentic/protocol";
import { useEffect, useState } from "react";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
const short = (v: string | null) =>
  v ? `${v.split(":")[1]?.slice(0, 10)} (${v.split(":")[0]})` : "absent";
const reason = (error: unknown) =>
  error instanceof Error ? error.message : "La restauration n’a pas abouti.";

export function RestoreSheet({
  thread,
  itemId,
  onClose,
  onRestore,
  beforeMove,
}: {
  thread: Thread;
  itemId?: string;
  onClose: () => void;
  onRestore?: (expected: string) => Promise<void>;
  beforeMove?: boolean | undefined;
}) {
  const [preview, set] = useState<RestorePreview>();
  const [source, select] = useState<RestoreSource | undefined>(
    itemId ? { kind: "turn", itemId } : undefined,
  );
  const [round, reload] = useState(0);
  const [selected, pick] = useState<string[]>([]);
  const [busy, working] = useState(false);
  const [error, setError] = useState("");
  const [note, tell] = useState("");
  const id = thread.id;
  const active =
    !thread.archived && !!thread.workspace?.base && ["idle", "error"].includes(thread.status);
  useEffect(() => {
    let stale = false;
    set(undefined);
    pick([]);
    setError("");
    if (!active) return;
    void connection
      .ask({
        type: "thread.restorePreview",
        requestId: newId(),
        threadId: id,
        ...(source ? { source } : {}),
      })
      .then(
        (r) => {
          if (!stale) set(r.preview);
        },
        (e) => {
          if (!stale) setError(reason(e));
        },
      );
    return () => {
      stale = true;
    };
  }, [id, round, source, active]);
  const apply = async (full: boolean) => {
    const stamp = preview?.expected;
    if (!active || !preview?.source || !stamp || busy) return;
    setError("");
    working(true);
    tell("");
    try {
      if (full && preview.source.kind === "turn" && onRestore) {
        await onRestore(stamp);
        onClose();
      } else if (!full && selected.length) {
        await connection.ask({
          type: "thread.restoreFiles",
          requestId: newId(),
          threadId: id,
          source: preview.source,
          expected: stamp,
          paths: selected,
        });
        tell(
          "Sélection rétablie. Le fil reste entier. Une copie de récupération est disponible dans les actions du fil.",
        );
        reload((n) => n + 1);
      }
    } catch (e) {
      set(undefined);
      setError(reason(e));
    } finally {
      working(false);
    }
  };
  const files = preview?.files ?? [];
  const recovery = preview?.source?.kind === "copy";
  return (
    <Sheet
      open
      tall
      onClose={() => {
        if (!busy) onClose();
      }}
      title={itemId ? "Aperçu de la restauration" : "Copies de récupération"}
      sub={thread.title}
    >
      <div className="detail-page">
        {!active ? (
          <p role="status">Attends la fin du tour pour revenir aux fichiers.</p>
        ) : (
          <>
            <small>Copie de travail isolée · {thread.workspace?.branch}</small>
            <p>
              Les modifications locales peuvent inclure tes propres changements. Avant toute
              restauration, les fichiers et l’index sont sauvegardés dans ce dépôt, hors des
              messages envoyés à l’agent. Les fichiers ignorés restent en dehors de la copie.
            </p>
            {note && <p role="status">{note}</p>}
            {error && <p role="alert">{error}</p>}
            <div className="detail-actions">
              <button
                className="b2 soft press"
                disabled={busy}
                onClick={() => reload((v) => v + 1)}
              >
                Actualiser l’aperçu
              </button>
              <button className="b2 soft press" disabled={busy} onClick={onClose}>
                Annuler
              </button>
            </div>
            {!preview ? (
              !error && <p role="status">Comparaison des fichiers et de l’index…</p>
            ) : (
              <>
                {preview.copies.length > 0 && (
                  <label>
                    État à restaurer
                    <select
                      disabled={busy}
                      value={preview.source?.kind === "copy" ? String(preview.source.at) : "turn"}
                      onChange={(e) => {
                        set(undefined);
                        tell("");
                        select(
                          e.target.value === "turn" && itemId
                            ? { kind: "turn", itemId }
                            : { kind: "copy", at: Number(e.target.value) },
                        );
                      }}
                    >
                      {itemId && <option value="turn">Avant ce message</option>}
                      {preview.copies.map((at) => (
                        <option key={at} value={at}>
                          Copie du {stamp(at)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {!preview.source ? (
                  <p>Aucune copie de récupération disponible.</p>
                ) : (
                  <>
                    <h3>
                      {files.length} {files.length > 1 ? "fichiers concernés" : "fichier concerné"}
                    </h3>
                    {files.length > 0 && (
                      <>
                        <small>
                          Identifiants de contenu et modes Git.{" "}
                          {recovery
                            ? "Les chemins cochés retrouveront aussi leur index de l’époque, quand il est disponible."
                            : "La restauration par fichier préserve l’index. Un retour complet remet aussi l’index au dernier commit."}
                        </small>
                        {files.map((f) => (
                          <div key={f.path} className="detail-card">
                            <label className="check-line">
                              <input
                                type="checkbox"
                                checked={selected.includes(f.path)}
                                disabled={busy || (!recovery && f.current === f.proposed)}
                                onChange={(e) =>
                                  pick(
                                    e.target.checked
                                      ? [...selected, f.path]
                                      : selected.filter((p) => p !== f.path),
                                  )
                                }
                              />
                              {f.from ? f.from + " → " : ""}
                              {f.path}
                            </label>
                            <strong>
                              {[
                                f.inIndex && "Index modifié",
                                f.local && "Modification locale",
                                f.binary && "Binaire",
                                f.current !== f.proposed
                                  ? !f.current
                                    ? "Recréation"
                                    : !f.proposed
                                      ? "Suppression"
                                      : "Remplacement"
                                  : "Index seul",
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </strong>
                            <small>
                              Maintenant · {short(f.current)}
                              <br />
                              Après · {short(f.proposed)}
                              <br />
                              Index · {short(f.staged)} → {short(f.nextIndex)}
                            </small>
                          </div>
                        ))}
                        <button
                          className="b2 soft press"
                          disabled={busy || !selected.length}
                          onClick={() => void apply(false)}
                        >
                          Restaurer la sélection ({selected.length}) et garder le fil
                        </button>
                      </>
                    )}
                    {onRestore && !recovery && (
                      <div className="detail-card" role="group" aria-label="Revenir à ce message">
                        <p>
                          {beforeMove
                            ? "Fichiers du projet remis comme au déplacement, suite du fil effacée"
                            : "Fichiers remis comme avant, suite du fil effacée"}
                        </p>
                        <small>
                          Ce retour complet concerne tous les fichiers, quelle que soit la
                          sélection. La copie de récupération conserve les fichiers uniquement.
                        </small>
                        <button
                          className="b2 red press"
                          disabled={busy}
                          onClick={() => void apply(true)}
                        >
                          Revenir ici
                        </button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
