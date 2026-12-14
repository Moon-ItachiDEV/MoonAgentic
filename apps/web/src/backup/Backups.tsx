import { stamp } from "../i18n/locale.ts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { appLock } from "../app-lock.ts";
import { connection } from "../connection.ts";
import { archiveName, downloadZip } from "../data-export.ts";
import ShareCheck from "../sharing/ShareCheck.tsx";
import { readTheme } from "../theme.ts";
import { Sheet } from "../v2/Sheet.tsx";
import {
  type Edition,
  type Library,
  type Profile,
  inspectBackup,
  makeBackup,
  numbered,
  simulate,
} from "./archive.ts";
import { collect } from "./collect.ts";
import {
  type Header,
  listProfiles,
  openProfile,
  removeProfile,
  commitProfile,
} from "./profiles.ts";
import { ImportPlan, Passphrase, ProfileText } from "./ReadProfile.tsx";
import { MAX_ARCHIVE } from "./zip.ts";
interface Release {
  source: string[];
  groups: number[];
  ids: Set<string>;
  version: Edition;
}
function accessible(ids?: Set<string>) {
  const s = connection.getState();
  if (appLock.locked() || s.status !== "open" || !s.ready || s.pairedDevice) return false;
  if (!ids) return true;
  const allowed = new Set(s.projects.filter((p) => !p.locked).map((p) => p.id));
  const visible = new Set(s.threads.filter((t) => allowed.has(t.projectId)).map((t) => t.id));
  return [...ids].every((id) => visible.has(id));
}
export function Backups({ onClose }: { onClose: () => void }) {
  const state = useSyncExternalStore(connection.subscribe, connection.getState);
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const [version, choose] = useState<Edition>(1);
  const [review, setReview] = useState<Release>();
  const [file, pick] = useState<File>();
  const [library, load] = useState<Library>();
  const [profile, read] = useState<Profile>();
  const [expected, compare] = useState("");
  const [phrase, set] = useState("");
  const [rows, list] = useState<Header[]>([]);
  const [id, select] = useState("");
  const [deleting, confirm] = useState(false);
  const [notice, inform] = useState("");
  const [progress, report] = useState("");
  const [issue, warn] = useState("");
  const active = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);
  const busy = !!progress;
  const available = accessible(review?.ids);
  const refresh = async () => {
    const all = await listProfiles();
    if (mounted.current) {
      list(all);
      select(all[0]?.id ?? "");
      confirm(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    void refresh().catch(() => {
      if (mounted.current) warn("Impossible d’afficher les copies de cet appareil.");
    });
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (locked || !available) {
      active.current?.abort();
      onClose();
    }
  }, [locked, available, onClose]);
  const task = async (label: string, action: (signal: AbortSignal) => Promise<void>) => {
    if (active.current || !accessible()) return;
    const ctl = new AbortController();
    active.current = ctl;
    report(label);
    inform("");
    warn("");
    try {
      await action(ctl.signal);
    } catch (e) {
      if (mounted.current) {
        if (ctl.signal.aborted) inform("Opération annulée. Les originaux sont intacts.");
        else warn(e instanceof Error ? e.message : "Stockage indisponible.");
      }
    } finally {
      active.current = undefined;
      if (mounted.current) report("");
    }
  };
  const prepare = () =>
    task("Préparation…", async (signal) => {
      const parts = await collect(
        () => signal.aborted || !accessible(),
        (done, total) => report(`Préparation · ${done} / ${total}`),
      );
      signal.throwIfAborted();
      const decoder = new TextDecoder();
      const items = JSON.parse(decoder.decode(parts.at(-1)!.data)) as { id: string }[];
      if (!items.length) throw Error("Aucun fil disponible.");
      const data = numbered(
        items.map(({ id }, i) => {
          const thread = connection.getState().threads.find((t) => t.id === id);
          if (!thread) throw Error("Un fil n’est plus disponible.");
          return { projectId: thread.projectId, text: decoder.decode(parts[i]!.data) };
        }),
        connection.getToken(),
      );
      setReview({
        source: data.map((d) => d.text),
        groups: data.map((d) => d.group),
        ids: new Set(items.map((t) => t.id)),
        version,
      });
    });
  const download = (r: Release, texts: string[]) => {
    setReview(undefined);
    void task("Calcul des empreintes…", async (signal) => {
      const { bytes, digest } = await makeBackup(
        texts.map((text, i) => ({ text, group: r.groups[i] })),
        r.version,
        readTheme(),
        signal,
        connection.getToken(),
      );
      signal.throwIfAborted();
      if (!accessible(r.ids))
        throw Error("Un projet est verrouillé ou un fil n’est plus accessible.");
      downloadZip("sauvegarde-v" + r.version + "-" + archiveName(), bytes);
      inform(
        "Conserve cette empreinte SHA-256 séparément du ZIP pour vérifier sa provenance. " + digest,
      );
    });
  };
  const checkFile = async (signal: AbortSignal, hash: string) => {
    if (!file || file.size > MAX_ARCHIVE)
      throw Error("Choisis un ZIP MoonAgentic de 64 Mio maximum.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    return inspectBackup(bytes, signal, (n, total) => report(`Contrôle · ${n} / ${total}`), hash);
  };
  const submit = (plan: Profile, secret: string) =>
    void task("Nouvelle vérification…", async (signal) => {
      const checked = await checkFile(signal, plan.library.digest);
      const ready = () =>
        accessible() &&
        simulate(
          checked,
          plan.links,
          connection.getState().projects,
          plan.useAppearance,
          readTheme(),
        ).ready;
      if (!ready()) throw Error("Une référence n’est plus disponible. Vérifie la simulation.");
      signal.throwIfAborted();
      report("Chiffrement du profil…");
      const current = { ...plan, library: checked };
      const entry = await commitProfile(current, secret, signal, ready);
      if (!mounted.current) return;
      list((rows) => [entry, ...rows]);
      select(entry.id);
      read(current);
      load(undefined);
      pick(undefined);
      compare("");
      inform("Copie importée dans un profil distinct. Aucun original remplacé.");
    });
  const reset = () => {
    read(undefined);
    load(undefined);
    pick(undefined);
    compare("");
    set("");
    warn("");
    inform("");
    confirm(false);
  };
  if (!available || locked) return null;
  if (review)
    return (
      <ShareCheck
        title="Relire la sauvegarde"
        source={review.source}
        dest="ZIP local non chiffré. Fichiers numérotés et indices sensibles masqués automatiquement. Vérifie chaque copie. Les éléments sensibles détectés seront aussi masqués à la création."
        label="Créer le ZIP vérifiable"
        onClose={() => setReview(undefined)}
        onConfirm={(texts) => download(review, texts)}
      />
    );
  return (
    <Sheet
      open
      tall
      onClose={() => {
        active.current?.abort();
        onClose();
      }}
      title="Sauvegardes"
    >
      <div className="detail-page" style={{ overflowWrap: "anywhere" }}>
        {notice && <p role="status">{notice}</p>}
        {issue && <p role="alert">{issue}</p>}
        {busy && (
          <section className="detail-card">
            <div role="status">{progress}</div>
            <button className="b2 soft press" onClick={() => active.current?.abort()}>
              Annuler l’opération
            </button>
          </section>
        )}
        {!profile && !library && (
          <>
            <section className="detail-card">
              <h4>Créer une archive</h4>
              <p>
                Les fils accessibles sont copiés en Markdown. Les noms des projets, chemins de
                travail et identifiants sont exclus de l’index. Le texte peut contenir des
                informations privées.
              </p>
              <label>
                Contenu de la sauvegarde
                <select
                  disabled={busy}
                  value={version}
                  onChange={(e) => choose(Number(e.target.value) as Edition)}
                >
                  <option value="1">V1 · Discussions seules</option>
                  <option value="2">V2 · Discussions et groupes de projets anonymes</option>
                  <option value="3">V3 · Discussions, groupes et thème</option>
                </select>
              </label>
              <button
                className="b2 soft press"
                disabled={busy || !state.threads.length}
                onClick={() => void prepare()}
              >
                Préparer la sauvegarde
              </button>
            </section>
            <section className="detail-card">
              <h4>Vérifier et restaurer</h4>
              <p>
                Choisis un ZIP de MoonAgentic non recompressé. Limite de 64 Mio et 2 000 fils. Sans
                empreinte de référence, le contrôle interne seul ne garantit pas la provenance.
              </p>
              <label>
                ZIP à vérifier
                <input
                  type="file"
                  accept=".zip,application/zip"
                  disabled={busy}
                  onChange={(e) => {
                    pick(e.target.files?.[0]);
                    warn("");
                    inform("");
                  }}
                />
              </label>
              <label>
                Empreinte SHA-256 de référence (facultative)
                <input
                  type="text"
                  disabled={busy}
                  maxLength={70}
                  value={expected}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => compare(e.target.value)}
                />
              </label>
              <button
                className="b2 ink press"
                disabled={!file || busy}
                onClick={() =>
                  void task("Lecture de l’inventaire…", async (signal) => {
                    const restored = await checkFile(signal, expected);
                    signal.throwIfAborted();
                    load(restored);
                  })
                }
              >
                Vérifier et ouvrir en lecture seule
              </button>
            </section>
            {rows.length > 0 && (
              <section className="detail-card">
                <h4>Profils de lecture sur cet appareil</h4>
                <label>
                  Profil chiffré
                  <select
                    value={id}
                    disabled={busy}
                    onChange={(e) => {
                      select(e.target.value);
                      confirm(false);
                      set("");
                    }}
                  >
                    {rows.map((h, i) => (
                      <option key={h.id} value={h.id}>
                        {stamp(h.at)} · {rows.length - i}
                      </option>
                    ))}
                  </select>
                </label>
                <Passphrase phrase={phrase} set={set} />
                <div className="detail-actions">
                  <button
                    className="b2 soft press"
                    disabled={busy || !phrase}
                    onClick={() =>
                      void task("Ouverture…", async (signal) => {
                        const found = await openProfile(id, phrase);
                        signal.throwIfAborted();
                        set("");
                        read(found);
                      })
                    }
                  >
                    Lire le profil
                  </button>
                  {!deleting ? (
                    <button className="b2 soft press" disabled={busy} onClick={() => confirm(true)}>
                      Supprimer le profil
                    </button>
                  ) : (
                    <>
                      <button
                        className="b2 soft press"
                        disabled={busy}
                        onClick={() => confirm(false)}
                      >
                        Garder le profil
                      </button>
                      <button
                        className="b2 ink press"
                        disabled={busy}
                        onClick={() => {
                          void task("Suppression…", async (signal) => {
                            await removeProfile(id, signal);
                            set("");
                            await refresh();
                            inform("Profil local supprimé.");
                          });
                        }}
                      >
                        Confirmer la suppression locale
                      </button>
                    </>
                  )}
                </div>
              </section>
            )}
          </>
        )}
        {profile && (
          <ProfileText library={profile.library} profile={profile} projects={state.projects} />
        )}
        {library && (
          <>
            <ProfileText library={library} projects={state.projects} />
            <ImportPlan library={library} projects={state.projects} busy={busy} submit={submit} />
          </>
        )}
        {(profile || library) && (
          <button className="b2 soft press" disabled={busy} onClick={reset}>
            {profile ? "Fermer le profil" : "Annuler la restauration"}
          </button>
        )}
      </div>
    </Sheet>
  );
}
