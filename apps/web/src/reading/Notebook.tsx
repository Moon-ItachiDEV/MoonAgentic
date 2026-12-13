import { date as calendarDate } from "../i18n/locale.ts";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { appLock } from "../app-lock.ts";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { findNotes, notesFor, revision, sourceState, updateNote, type Note } from "./notes.ts";

function openProject(threadId: string) {
  const s = connection.getState();
  const thread = s.threads.find((t) => t.id === threadId);
  if (!thread || !s.ready || s.status !== "open" || appLock.locked()) return;
  return s.projects.find((p) => p.id === thread.projectId && !p.locked);
}

export function SaveNote({
  body,
  threadId,
  itemId,
}: {
  body: string;
  threadId: string;
  itemId: string;
}) {
  const [memo, setMemo] = useState("");
  const [quote, setQuote] = useState("");
  const [whole, setWhole] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  async function save() {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const project = openProject(threadId);
      if (!project || !crypto.subtle)
        throw new Error("Connecte-toi au projet via HTTPS ou depuis l’hôte.");
      if (!whole && (!quote.trim() || quote.length > 4096 || !body.includes(quote)))
        throw new Error("Choisis un extrait du texte de 4 096 caractères maximum.");
      const hash = await revision(body);
      if (project.id !== openProject(threadId)?.id) return;
      const n: Note = {
        id: newId(),
        projectId: project.id,
        threadId,
        itemId,
        quote: whole ? Array.from(body.slice(0, 320)).slice(0, 159).join("") : quote,
        memo: memo.trim(),
        created: Date.now(),
        revision: hash,
        whole,
      };
      updateNote(undefined, n);
      setSaved(true);
      setMemo("");
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof DOMException)
          ? e.message
          : "Stockage indisponible ou plein. La note n’a pas été conservée.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="detail-card">
      <summary>Ajouter au carnet du projet</summary>
      <small>
        Note privée et citation sur ce navigateur. Seul cet appareil peut les retrouver dans le menu
        du projet. Aucune note n’est envoyée à l’agent.
      </small>
      <label className="check-line">
        <input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} />
        Repérer toute la réponse avec un aperçu
      </label>
      {!whole && (
        <>
          <label>
            Sélectionne le passage à conserver
            <textarea
              readOnly
              value={body}
              rows={7}
              onSelect={(e) => {
                const el = e.currentTarget;
                if (el.selectionStart !== el.selectionEnd)
                  setQuote(body.slice(el.selectionStart, el.selectionEnd));
              }}
            />
          </label>
          <label>
            Citation exacte
            <textarea value={quote} maxLength={4096} onChange={(e) => setQuote(e.target.value)} />
          </label>
        </>
      )}
      <label>
        Note privée
        <textarea
          value={memo}
          maxLength={2000}
          onChange={(e) => {
            setMemo(e.target.value);
            setSaved(false);
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">Repère ajouté au carnet du projet.</p>}
      <button className="b2 soft press" disabled={busy || saved} onClick={() => void save()}>
        Ajouter le repère
      </button>
    </details>
  );
}

export function Notebook({
  projectId,
  onClose,
  onOpen,
}: {
  projectId: string;
  onClose: () => void;
  onOpen: (threadId: string, itemId: string) => void;
}) {
  const state = useSyncExternalStore(connection.subscribe, connection.getState);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const project = state.projects.find((p) => p.id === projectId && !p.locked);
  const allowed = !!project && !locked && state.ready && state.status === "open";
  const [key, reload] = useState(0);
  const [query, filter] = useState("");
  const [limit, more] = useState(20);
  const [error, fail] = useState("");
  const [editing, edit] = useState<Note>();
  const [draft, write] = useState("");
  const [confirmed, confirm] = useState("");
  const [checks, checked] = useState<Map<string, string | null>>(new Map());
  const rows = useMemo(() => {
    if (!allowed) return [];
    try {
      return notesFor(projectId);
    } catch {
      return null;
    }
  }, [key, projectId, allowed]);
  const results = useMemo(() => findNotes(rows ?? [], query), [rows, query]);
  const shown = useMemo(() => results.slice(0, limit), [results, limit]);
  const threads = useMemo(
    () => new Map(state.threads.filter((t) => t.projectId === projectId).map((t) => [t.id, t])),
    [state.threads, projectId],
  );
  useEffect(() => {
    let stale = false;
    const check = async () => {
      checked(new Map());
      for (let i = 0; i < shown.length && !stale; i += 40) {
        const batch = shown.slice(i, i + 40);
        try {
          const reply = await connection.ask({
            type: "item.revisions",
            projectId,
            requestId: newId(),
            refs: batch.map(({ threadId, itemId }) => ({ threadId, itemId })),
          });
          if (stale || reply.projectId !== projectId) return;
          checked((prev) => {
            const next = new Map(prev);
            batch.forEach((n, j) => next.set(n.id, reply.revisions[j] ?? null));
            return next;
          });
        } catch {
          if (!stale) fail("Vérification indisponible. Actualise le carnet pour réessayer.");
          return;
        }
      }
    };
    if (allowed && shown.length) {
      const t = setTimeout(() => void check(), 150);
      return () => {
        clearTimeout(t);
        stale = true;
      };
    }
  }, [projectId, shown, allowed]);
  useEffect(() => {
    if (!allowed) onClose();
  }, [allowed, onClose]);
  useEffect(() => {
    const refresh = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith("moonagentic.note.")) reload((v) => v + 1);
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);
  if (!allowed) return null;
  const apply = (n: Note, replacement?: Note) => {
    try {
      updateNote(n, replacement);
      fail("");
      edit(undefined);
      confirm("");
      reload((v) => v + 1);
    } catch (e) {
      fail(
        e instanceof Error && !(e instanceof DOMException)
          ? e.message
          : "Modification impossible. Vérifie le stockage local.",
      );
    }
  };
  return (
    <Sheet open tall onClose={onClose} title="Carnet du projet" sub={project.name}>
      <div className="detail-page">
        <label>
          Retrouver une note ou une citation
          <input
            type="search"
            value={query}
            onChange={(e) => {
              filter(e.target.value);
              more(20);
            }}
          />
        </label>
        <div className="detail-actions">
          <small>
            {results.length} / {rows?.length ?? 0} sur cet appareil
          </small>
          <button
            className="b2 soft press"
            onClick={() => {
              fail("");
              edit(undefined);
              reload((v) => v + 1);
            }}
          >
            Actualiser
          </button>
        </div>
        {!rows ? (
          <p role="alert">Stockage local indisponible.</p>
        ) : rows.length === 0 ? (
          <p>Dans les options de lecture d’une réponse, ajoute ton premier repère.</p>
        ) : (
          !results.length && <p>Aucun repère ne correspond.</p>
        )}
        {error && <p role="alert">{error}</p>}
        {shown.map((n) => {
          const thread = threads.get(n.threadId);
          const rev = thread ? checks.get(n.id) : null;
          return (
            <article className="detail-card" key={n.id}>
              <small>
                {thread?.title ?? "Discussion supprimée ou déplacée"} · {calendarDate(n.created)}
              </small>
              {editing?.id === n.id ? (
                <>
                  <label>
                    Modifier la note
                    <textarea
                      value={draft}
                      maxLength={2000}
                      onChange={(e) => write(e.target.value)}
                    />
                  </label>
                  <div className="detail-actions">
                    <button
                      className="b2 ink press"
                      onClick={() => apply(editing, { ...editing, memo: draft.trim() })}
                    >
                      Enregistrer
                    </button>
                    <button className="b2 soft press" onClick={() => edit(undefined)}>
                      Annuler
                    </button>
                  </div>
                </>
              ) : (
                n.memo && <p>{n.memo}</p>
              )}
              <pre>
                {n.quote}
                {n.whole && n.quote.length >= 159 ? "…" : ""}
              </pre>
              <small>{sourceState(n, rev)}</small>
              <div className="detail-actions">
                {rev !== null && (
                  <button
                    className="b2 soft press"
                    disabled={rev === undefined}
                    onClick={() => {
                      if (openProject(n.threadId)?.id === projectId) onOpen(n.threadId, n.itemId);
                    }}
                  >
                    Voir la source
                  </button>
                )}
                <button
                  className="b2 soft press"
                  onClick={() => {
                    edit(n);
                    write(n.memo);
                    confirm("");
                  }}
                >
                  Modifier
                </button>
                <button
                  className="b2 soft press"
                  onClick={() => (confirmed === n.id ? apply(n) : confirm(n.id))}
                >
                  {confirmed === n.id ? "Confirmer le retrait" : "Retirer"}
                </button>
              </div>
            </article>
          );
        })}
        {results.length > shown.length && (
          <button className="b2 soft press" onClick={() => more((v) => v + 20)}>
            Afficher plus de repères
          </button>
        )}
      </div>
    </Sheet>
  );
}
