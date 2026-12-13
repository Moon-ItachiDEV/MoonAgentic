import type { Project, Thread } from "@moonagentic/protocol";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { appLock } from "../app-lock.ts";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
import {
  allowed,
  decodeView,
  encodeView,
  initial,
  matches,
  prefix,
  savedViews,
  states,
  type Criteria,
  type SavedView,
} from "./views.ts";

function load() {
  try {
    return savedViews(localStorage);
  } catch {
    return [];
  }
}
function distinct(values: string[]) {
  return [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
export function SearchViews({
  projects,
  threads,
  onClose,
  onOpen,
}: {
  projects: Project[];
  threads: Thread[];
  onClose: () => void;
  onOpen: (threadId: string) => void;
}) {
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [saved, refresh] = useState(load);
  const [c, update] = useState(initial);
  const [id, pick] = useState("");
  const [name, title] = useState("");
  const [code, setCode] = useState("");
  const [status, tell] = useState("");
  const [limit, more] = useState(30);
  const visible = useMemo(() => allowed(threads, projects), [threads, projects]);
  const agents = useMemo(() => distinct(visible.map((t) => t.agentId)), [visible]);
  const branches = useMemo(
    () => distinct(visible.map((t) => t.workspace?.branch ?? "")),
    [visible],
  );
  const rows = useMemo(() => matches(visible, c), [visible, c]);
  useEffect(() => {
    const reload = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith(prefix)) refresh(load());
    };
    window.addEventListener("storage", reload);
    return () => window.removeEventListener("storage", reload);
  }, []);
  if (locked) return null;
  const edit = (change: Partial<Criteria>) => {
    update({ ...c, ...change });
    more(30);
    tell("");
    setCode("");
  };
  const apply = (v?: SavedView) => {
    pick(v?.id ?? "");
    title(v?.name ?? "");
    update(v?.criteria ?? initial);
    setCode("");
    more(30);
    tell("");
  };
  const store = (remove = false) => {
    try {
      if (remove) {
        if (!id) return;
        localStorage.removeItem(prefix + id);
        apply();
      } else {
        const entry: SavedView = { id: id || newId(), name: name.trim(), criteria: c };
        if (!entry.name) {
          tell("Choisis un nom pour cette vue.");
          return;
        }
        localStorage.setItem(prefix + entry.id, JSON.stringify(entry));
        apply(entry);
      }
      refresh(load());
      tell(remove ? "Vue retirée de cet appareil." : "Vue enregistrée sur cet appareil.");
    } catch {
      tell("Stockage local indisponible.");
    }
  };
  const share = async () => {
    try {
      const value = await encodeView(c);
      setCode(value);
      tell("Définition prête. Copie le code à transmettre.");
    } catch {
      tell("Une adresse HTTPS ou locale est nécessaire pour créer le code.");
    }
  };
  const receive = async () => {
    try {
      const criteria = await decodeView(code, visible);
      const live = connection.getState();
      const fresh = allowed(live.threads, live.projects);
      if (
        appLock.locked() ||
        !live.ready ||
        live.status !== "open" ||
        (criteria.agent && !fresh.some((t) => t.agentId === criteria.agent)) ||
        (criteria.branch && !fresh.some((t) => t.workspace?.branch === criteria.branch))
      )
        throw new Error();
      apply();
      update(criteria);
      tell("Critères importés. Vérifie les résultats avant d’enregistrer.");
    } catch {
      tell("Définition invalide ou critères indisponibles avec les accès actuels.");
    }
  };
  const unavailable =
    (c.agent && !agents.includes(c.agent)) || (c.branch && !branches.includes(c.branch));
  return (
    <Sheet open tall onClose={onClose} title="Vues de recherche" sub="Sur cet appareil">
      <div className="detail-page">
        <section className="detail-card">
          <label>
            Vue enregistrée
            <select value={id} onChange={(e) => apply(saved.find((v) => v.id === e.target.value))}>
              <option value="">Nouvelle vue</option>
              {saved.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <div className="view-filters">
            <label>
              Agent
              <select value={c.agent} onChange={(e) => edit({ agent: e.target.value })}>
                <option value="">Tous</option>
                {c.agent && !agents.includes(c.agent) && (
                  <option value={c.agent}>Indisponible</option>
                )}
                {agents.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
            <label>
              État
              <select
                value={c.status}
                onChange={(e) => edit({ status: e.target.value as Criteria["status"] })}
              >
                {Object.entries(states).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Branche
            <select value={c.branch} onChange={(e) => edit({ branch: e.target.value })}>
              <option value="">Toutes</option>
              {c.branch && !branches.includes(c.branch) && (
                <option value={c.branch}>Indisponible</option>
              )}
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          <label>
            Mots du titre · privés
            <input
              type="search"
              value={c.words}
              maxLength={200}
              onChange={(e) => edit({ words: e.target.value })}
            />
          </label>
          <label>
            Nom local de la vue
            <input value={name} maxLength={60} onChange={(e) => title(e.target.value)} />
          </label>
          <div className="detail-actions">
            <button className="b2 ink press" disabled={!name.trim()} onClick={() => store()}>
              {id ? "Mettre à jour" : "Enregistrer"}
            </button>
            {id && (
              <button className="b2 soft press" onClick={() => store(true)}>
                Retirer
              </button>
            )}
            <button className="b2 soft press" onClick={() => apply()}>
              Réinitialiser
            </button>
          </div>
          <details>
            <summary>Partager ou importer une définition</summary>
            <small>
              Seuls l’état et les empreintes des filtres agent et branche sont partagés. Chaque
              appareil applique ses propres accès. Le nom, les mots du titre et les résultats
              restent ici.
            </small>
            <label>
              Code de la vue
              <textarea
                value={code}
                spellCheck={false}
                onChange={(e) => {
                  setCode(e.target.value);
                  tell("");
                }}
                maxLength={250}
                onFocus={(e) => e.target.select()}
              />
            </label>
            <div className="detail-actions">
              <button
                className="b2 soft press"
                disabled={!!unavailable}
                onClick={() => void share()}
              >
                Créer le code
              </button>
              <button className="b2 soft press" disabled={!code} onClick={() => void receive()}>
                Importer le code
              </button>
            </div>
          </details>
          {status && <p role="status">{status}</p>}
        </section>
        <h3>
          {rows.length} {rows.length === 1 ? "discussion" : "discussions"}
        </h3>
        {unavailable && <p>Un critère est indisponible avec les droits actuels.</p>}
        {rows.slice(0, limit).map((t) => (
          <button key={t.id} className="b2 soft press" onClick={() => onOpen(t.id)}>
            {t.title} · {states[t.archived ? "archived" : t.status]}
          </button>
        ))}
        {rows.length > limit && (
          <button className="b2 soft press" onClick={() => more((v) => v + 30)}>
            Afficher plus de résultats
          </button>
        )}
      </div>
    </Sheet>
  );
}
