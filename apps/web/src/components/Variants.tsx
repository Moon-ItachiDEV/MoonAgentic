import type { Item, Thread } from "@moonagentic/protocol";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { connection, newId } from "../connection.ts";
import { imageBlob } from "../attachments.ts";
import { appLock } from "../app-lock.ts";
import { carryFiles } from "../composer-fill.ts";
import { MAX_DRAFT_CHARS, readDraft, writeDraft } from "../drafts.ts";
import { focusItem } from "../focus.ts";
import { Sheet } from "../v2/Sheet.tsx";
type Base = NonNullable<Thread["variant"]>["base"];
type User = Extract<Item, { kind: "user" }>;
type Message = Extract<Item, { kind: "agent" | "user" }>;
type Open = (id: string) => void;
const where = {
  head: "Dernier commit du projet",
  blank: "Dossier vide indépendant",
  checkpoint: "Fichiers juste avant le message",
};
const error = (e: unknown) => (e instanceof Error ? e.message : "Cette opération n’a pas abouti.");
function visible(t: Thread) {
  const s = connection.getState();
  return (
    s.ready &&
    s.status === "open" &&
    !appLock.locked() &&
    s.threads.some((x) => x.id === t.id && x.projectId === t.projectId) &&
    s.projects.some((p) => p.id === t.projectId && !p.locked)
  );
}
async function messages(threadId: string, focus?: string) {
  const { items } = await connection.ask({
    type: "thread.page",
    requestId: newId(),
    threadId,
    before: Number.MAX_SAFE_INTEGER,
    apart: true,
    size: 120,
    ...(focus ? { excerpt: { focus } } : {}),
  });
  const index = focus ? items.findIndex((i) => i.id === focus) : items.length;
  if (index < 0) throw new Error("Le message de départ a disparu.");
  return items
    .slice(0, index)
    .filter((i): i is Message => i.kind === "agent" || (i.kind === "user" && !i.byTeam && !i.from));
}
export function Explore({
  thread,
  item,
  onOpen,
  onClose,
}: {
  thread: Thread;
  item: User;
  onOpen: Open;
  onClose: () => void;
}) {
  const s = useSyncExternalStore(connection.subscribe, connection.getState);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const git = !!s.projects.find((p) => p.id === thread.projectId)?.git;
  const [base, setBase] = useState<Base>(
    item.checkpoint && git ? "checkpoint" : git ? "head" : "blank",
  );
  const [label, name] = useState("Variante · " + thread.title.slice(0, 70));
  const [body, edit] = useState(item.text);
  const [choices, setChoices] = useState<Message[]>([]);
  const [selected, pick] = useState<string[]>([]);
  const [images, include] = useState<string[]>([]);
  const [problem, fail] = useState("");
  const [busy, working] = useState(false);
  const [found, confirm] = useState(false);
  useEffect(() => {
    let stale = false;
    messages(thread.id, item.id).then(
      (lines) => {
        if (!stale) {
          setChoices(lines.slice(-20));
          confirm(true);
        }
      },
      (e) => {
        if (!stale) fail(error(e));
      },
    );
    return () => {
      stale = true;
    };
  }, [thread.id, item.id]);
  const text = useMemo(() => {
    const parts = choices
      .filter((t) => selected.includes(t.id))
      .map((t) => `${t.kind === "user" ? "Consigne précédente" : "Réponse précédente"}\n${t.text}`);
    return parts.length ? [...parts, "Nouvelle consigne\n" + body].join("\n\n") : body;
  }, [body, selected, choices]);
  if (locked || !visible(thread)) return null;
  const create = async () => {
    working(true);
    fail("");
    try {
      const files = await Promise.all(
        (item.images ?? [])
          .filter((img) => images.includes(img.id))
          .map(async (img) => {
            const blob = await imageBlob(thread.id, img.id);
            return new File([blob], img.name, { type: img.mime });
          }),
      );
      if (!visible(thread)) return;
      const id = await connection.request({
        type: "thread.variant",
        requestId: newId(),
        threadId: thread.id,
        itemId: item.id,
        title: label.trim(),
        base,
      });
      if (!visible(thread)) return;
      if (writeDraft(id, text) === false)
        connection.notify("Ce brouillon reste seulement en mémoire. Garde cette fenêtre ouverte.");
      carryFiles(id, files);
      onClose();
      onOpen(id);
    } catch (e) {
      fail(error(e));
      working(false);
    }
  };
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((v) => v !== id) : [...list, id];
  return (
    <Sheet
      open
      tall
      onClose={() => {
        if (!busy) onClose();
      }}
      title="Explorer une variante"
      sub={thread.title}
    >
      <div className="detail-page">
        <section className="detail-card">
          <p>
            Un nouveau fil, en mode supervisé. Relis le brouillon avant de l’envoyer. Aucune session
            ni autorisation du fil d’origine n’est reprise.
          </p>
          <label>
            Nom de la variante
            <input value={label} maxLength={100} onChange={(e) => name(e.target.value)} />
          </label>
          <label>
            Point de départ
            <select value={base} onChange={(e) => setBase(e.target.value as Base)}>
              {git && item.checkpoint && <option value="checkpoint">{where.checkpoint}</option>}
              {git && <option value="head">{where.head}</option>}
              <option value="blank">{where.blank}</option>
            </select>
          </label>
          <small>
            {base === "checkpoint"
              ? item.beforeMove
                ? "Les fichiers correspondent au déplacement du fil."
                : "La copie isolée reprendra le point de retour de ce message. Les changements ultérieurs restent dans le fil initial."
              : base === "blank"
                ? "Aucun fichier du projet ne sera copié."
                : "Aucun changement local non validé ne sera repris dans la nouvelle branche."}
          </small>
          {!item.checkpoint && (
            <p role="status">
              Aucun instantané des fichiers pour ce message. Les fichiers d’origine de ce tour ne
              peuvent pas être reconstitués.
            </p>
          )}
          <label>
            Consigne à retravailler
            <textarea value={body} rows={4} onChange={(e) => edit(e.target.value)} />
          </label>
          {choices.length > 0 && (
            <details>
              <summary>
                Contexte précédent ({selected.length} sur {choices.length})
              </summary>
              <small>
                Jusqu’aux 20 derniers messages de la plage chargée. Seuls les textes cochés
                rejoindront le brouillon.
              </small>
              {choices.map((c) => (
                <label key={c.id} className="check-line">
                  <input
                    type="checkbox"
                    checked={selected.includes(c.id)}
                    onChange={() => pick(toggle(selected, c.id))}
                  />
                  {c.kind === "user" ? "Toi" : "Agent"} · {c.text.slice(0, 130)}
                </label>
              ))}
            </details>
          )}
          {!!item.images?.length && (
            <>
              <h4>Pièces à reprendre</h4>
              <small>
                Les pièces cochées seront préparées sur l’hôte à l’ouverture du brouillon.
              </small>
              {item.images.map((i) => (
                <label key={i.id} className="check-line">
                  <input
                    type="checkbox"
                    checked={images.includes(i.id)}
                    onChange={() => include(toggle(images, i.id))}
                  />
                  {i.name}
                </label>
              ))}
            </>
          )}
          <details>
            <summary>Aperçu du brouillon · {text.length} caractères</summary>
            <pre>{text}</pre>
          </details>
          {text.length > MAX_DRAFT_CHARS && (
            <p role="alert">
              Réduis le contexte avant de créer ce brouillon. Limite de {MAX_DRAFT_CHARS}{" "}
              caractères.
            </p>
          )}
          {problem && <p role="alert">{problem}</p>}
          <button
            className="b2 ink press"
            disabled={
              !found ||
              !label.trim() ||
              busy ||
              text.length > MAX_DRAFT_CHARS ||
              (!text.trim() && !images.length)
            }
            onClick={() => void create()}
          >
            {busy ? "Préparation…" : "Créer le brouillon isolé"}
          </button>
        </section>
      </div>
    </Sheet>
  );
}

function Result({ thread }: { thread: Thread }) {
  const [result, display] = useState("");
  useEffect(() => {
    let gone = false;
    messages(thread.id).then(
      (items) => {
        if (gone) return;
        const answer = items.findLast((m) => m.kind === "agent");
        display(
          answer?.text ??
            (readDraft(thread.id)
              ? "Brouillon local\n" + readDraft(thread.id)
              : "Aucune réponse récente."),
        );
      },
      () => {
        if (!gone) display("Résultat indisponible.");
      },
    );
    return () => {
      gone = true;
    };
  }, [thread.id, thread.updatedAt]);
  return <pre>{result || "Lecture du résultat…"}</pre>;
}

export function Variants({ thread, onOpen }: { thread: Thread; onOpen: Open }) {
  const state = useSyncExternalStore(connection.subscribe, connection.getState);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [open, compare] = useState(false);
  const [remove, ask] = useState("");
  const [problem, fail] = useState("");
  const root = thread.variant?.threadId ?? thread.id;
  const origin = state.threads.find((t) => t.id === root && t.projectId === thread.projectId);
  const sourceItem = thread.variant?.itemId;
  const [checked, found] = useState(false);
  const others = state.threads.filter(
    (t) =>
      t.projectId === thread.projectId &&
      t.variant?.threadId === root &&
      (!sourceItem || t.variant.itemId === sourceItem),
  );
  useEffect(() => {
    let stale = false;
    found(false);
    if (sourceItem && origin && state.status === "open")
      connection
        .ask({ type: "item.get", requestId: newId(), threadId: root, itemId: sourceItem })
        .then(
          ({ item }) => {
            if (!stale) found(item.kind === "user");
          },
          () => {},
        );
    return () => {
      stale = true;
    };
  }, [root, sourceItem, origin?.updatedAt, state.status, !!origin]);
  if (locked || !visible(thread) || !others.length) return null;
  const jump = (t: Thread, itemId?: string) => {
    if (itemId) focusItem(t.id, itemId);
    compare(false);
    onOpen(t.id);
  };
  const discard = async (t: Thread) => {
    if (remove !== t.id) {
      ask(t.id);
      return;
    }
    try {
      await connection.request({ type: "thread.delete", requestId: newId(), threadId: t.id });
      ask("");
      fail("");
    } catch (e) {
      fail(error(e));
    }
  };
  return (
    <div className="variant-links">
      {thread.variant && <small>Variante · {where[thread.variant.base]}</small>}
      {thread.variant &&
        (origin && checked ? (
          <button className="press" onClick={() => jump(origin, sourceItem)}>
            Revenir au message d’origine
          </button>
        ) : (
          <small>Point de départ indisponible</small>
        ))}
      <button className="press" onClick={() => compare(true)}>
        Comparer les variantes ({others.length})
      </button>
      {open && (
        <Sheet open tall onClose={() => compare(false)} title="Comparer les variantes">
          <div className="detail-page">
            <p>
              Dernières réponses ou brouillons locaux. Aucun contenu n’est envoyé pendant la
              comparaison.
            </p>
            {problem && <p role="alert">{problem}</p>}
            <div className="variant-grid">
              {others.map((t) => (
                <section key={t.id} className="detail-card">
                  <h3>{t.title}</h3>
                  <small>
                    {t.workspace?.branch ?? "Dossier indépendant"} ·{" "}
                    {t.id === thread.id ? "Fil ouvert" : "Variante"}
                  </small>
                  <Result thread={t} />
                  <div className="detail-actions">
                    <button className="b2 soft press" onClick={() => jump(t)}>
                      Ouvrir
                    </button>
                    {t.id !== thread.id && (
                      <button
                        className="b2 soft press"
                        disabled={t.status === "running" || t.status === "waiting"}
                        onClick={() => void discard(t)}
                      >
                        {remove === t.id ? "Confirmer la suppression" : "Supprimer cette variante"}
                      </button>
                    )}
                  </div>
                  {remove === t.id && (
                    <small>
                      La suppression efface le fil et son dossier isolé, y compris les changements
                      non validés.
                    </small>
                  )}
                </section>
              ))}
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
}
