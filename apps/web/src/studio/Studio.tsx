import type { Artifact } from "@moonagentic/protocol";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { appLock } from "../app-lock.ts";
import { artifactName } from "../artifacts.ts";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { localTarget } from "../preparation/file-store.ts";
import { type Board, type Frame, emptyBoard, format } from "./board.ts";
import { loadBoard, saveBoard } from "./storage.ts";
import { renderImage, renderPage, type Specs } from "./render.ts";
import { Inspect } from "./Inspect.tsx";
import { PackageBuilder } from "./Package.tsx";
import { Trials } from "./Trial.tsx";

const tabs = {
  capture: "Capture",
  inspect: "Annoter et comparer",
  trial: "Avis à l’aveugle",
  package: "Dossier hors ligne",
};
type Tab = keyof typeof tabs;
interface Props {
  artifact: Artifact;
  url: string;
  version?: number;
  onClose: () => void;
}
const why = (e: unknown) => (e instanceof Error ? e.message : "Stockage indisponible.");
export default function Studio({ artifact, url, version, onClose }: Props) {
  const { projectId, threadId } = artifact;
  const token = connection.getToken();
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  const state = useSyncExternalStore(connection.subscribe, connection.getState);
  const project = state.projects.find((p) => p.id === projectId && !p.locked);
  const [board, load] = useState<Board>(),
    [key, setKey] = useState("");
  const [tab, go] = useState<Tab>("capture");
  const [id, select] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [discard, remove] = useState(false);
  const alive = useRef(false);
  const [spec, setSpec] = useState<Specs>({
    width: 390,
    height: 844,
    theme: "clair",
    state: "Accueil",
    environment: navigator.userAgent.slice(0, 200),
  });
  const asset = JSON.stringify([
    threadId,
    artifact.id ? "id" : "path",
    artifact.id ?? artifact.path,
  ]);
  const label = version
    ? "Version " + version
    : "Copie du " + new Date(artifact.mtime).toLocaleString();
  const valid = () =>
    alive.current &&
    !appLock.locked() &&
    !!token &&
    connection.getToken() === token &&
    connection.getState().projects.some((p) => p.id === projectId && !p.locked);
  useEffect(() => {
    let stopped = false;
    alive.current = true;
    void localTarget(token, projectId)
      .then(async (k) => {
        const data = await loadBoard(k);
        if (!stopped && valid()) {
          setKey(k);
          load(data);
          select(
            data.frames.findLast((f) => f.asset === asset)?.id ?? data.frames.at(-1)?.id ?? "",
          );
        }
      })
      .catch((e) => {
        if (!stopped) setError(why(e));
      });
    return () => {
      stopped = true;
      alive.current = false;
    };
  }, [token, projectId, asset]);
  useEffect(() => {
    if (!project || locked || !token) onClose();
  }, [project, locked, token, onClose]);
  if (!project || locked || !token) return null;
  const save = async (next: Board) => {
    setBusy(true);
    setError("");
    try {
      const updated = await saveBoard(key, next, valid);
      if (valid()) load(updated);
    } finally {
      setBusy(false);
    }
  };
  async function create(file?: File) {
    if (!board || !valid()) return;
    setBusy(true);
    setError("");
    try {
      const specs = { ...spec, state: spec.state.trim(), environment: spec.environment.trim() };
      if (!specs.state || !specs.environment)
        throw Error("Précise l’état et l’environnement du rendu.");
      const start = {
        asset,
        threadId,
        version: label,
        name: artifactName(artifact),
        id: newId(),
        at: Date.now(),
        ...specs,
      };
      let frame: Frame;
      if (file)
        frame = {
          ...start,
          source: "Capture importée · version déclarée",
          ...(await renderImage(file)),
        };
      else {
        const resource = new URL(url, location.href);
        if (resource.origin !== location.origin || !resource.pathname.startsWith("/api/artifacts/"))
          throw Error("Adresse de l’artefact inattendue.");
        const response = await fetch(resource, {
          credentials: "omit",
          referrerPolicy: "no-referrer",
          redirect: "error",
          cache: "no-store",
        });
        if (!response.ok) throw Error("Réouvre l’artefact pour renouveler son accès.");
        if (artifact.kind === "html") {
          const rendered = await renderPage(await response.text(), specs);
          frame = {
            ...start,
            source: rendered.partial
              ? "Rendu statique · géométrie partielle"
              : "Rendu statique sans scripts ni ressources externes",
            ...rendered,
          };
        } else
          frame = {
            ...start,
            source: "Image figée",
            ...(await renderImage(await response.blob(), specs)),
          };
      }
      await save({ ...board, frames: [...board.frames, frame] });
      select(frame.id);
      go("inspect");
    } catch (e) {
      setError(why(e));
    } finally {
      setBusy(false);
    }
  }
  const target = board?.frames.find((f) => f.id === id) ?? board?.frames.at(-1);
  return (
    <Sheet open tall onClose={onClose} title="Atelier visuel" sub={project.name}>
      <div className="detail-page">
        <div className="detail-actions">
          {(Object.keys(tabs) as Tab[]).map((k) => (
            <button
              key={k}
              className="b2 soft press"
              aria-pressed={tab === k}
              disabled={busy || !board || (!target && k !== "capture")}
              onClick={() => {
                go(k);
                setError("");
                remove(false);
              }}
            >
              {tabs[k]}
            </button>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        {board && tab === "capture" && (
          <>
            <h3>
              {artifactName(artifact)} · {label}
            </h3>
            <small>
              Planche locale du projet · {board.frames.length} captures conservées sur cet appareil
              jusqu’à leur suppression.
            </small>
            <label>
              État à comparer
              <input
                value={spec.state}
                maxLength={120}
                onChange={(e) => setSpec({ ...spec, state: e.target.value })}
              />
            </label>
            <div className="view-filters">
              <label>
                Largeur (px)
                <input
                  type="number"
                  value={spec.width || ""}
                  min={64}
                  max={4096}
                  onChange={(e) => setSpec({ ...spec, width: Number(e.target.value) })}
                />
              </label>
              <label>
                Hauteur (px)
                <input
                  type="number"
                  value={spec.height || ""}
                  min={64}
                  max={4096}
                  onChange={(e) => setSpec({ ...spec, height: Number(e.target.value) })}
                />
              </label>
              <label>
                Thème
                <select
                  value={spec.theme}
                  onChange={(e) => setSpec({ ...spec, theme: e.target.value as Specs["theme"] })}
                >
                  <option>clair</option>
                  <option>sombre</option>
                </select>
              </label>
            </div>
            <label>
              Environnement
              <input
                maxLength={240}
                value={spec.environment}
                onChange={(e) => setSpec({ ...spec, environment: e.target.value })}
              />
            </label>
            {artifact.kind === "html" && (
              <p>
                Le rendu statique reprend les textes et styles intégrés. Les scripts, médias,
                polices distantes et styles externes sont écartés. Pour un état interactif précis,
                importe sa capture.
              </p>
            )}
            {artifact.kind !== "pdf" && (
              <button className="b2 ink press" disabled={busy} onClick={() => create()}>
                Figer ce rendu
              </button>
            )}
            <label>
              Importer une capture de cette version
              <input
                type="file"
                accept="image/png,image/webp,image/jpeg"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void create(file);
                }}
              />
            </label>
            <small>
              L’import conserve les dimensions de l’image. Une simple image ne permet pas de mesurer
              les rectangles de texte.
            </small>
            {!!board.frames.length &&
              (discard ? (
                <div className="detail-card">
                  <p>
                    Les captures, annotations et avis de ce projet seront effacés sur cet appareil.
                  </p>
                  <button className="b2 soft press" onClick={() => remove(false)}>
                    Annuler
                  </button>
                  <button
                    className="b2 ink press"
                    disabled={busy}
                    onClick={async () => {
                      try {
                        await save({ ...emptyBoard(), revision: board.revision });
                        remove(false);
                      } catch (e) {
                        setError(why(e));
                      }
                    }}
                  >
                    Confirmer l’effacement local
                  </button>
                </div>
              ) : (
                <button className="detail-link" onClick={() => remove(true)}>
                  Effacer la planche locale
                </button>
              ))}
          </>
        )}
        {board && target && tab === "inspect" && (
          <>
            <label>
              Capture cible
              <select value={target.id} onChange={(e) => select(e.target.value)}>
                {board.frames.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} · {f.version} · {format(f)} · {f.digest.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
            <Inspect
              key={target.id}
              target={target}
              board={board}
              save={save}
              busy={busy}
              valid={valid}
            />
          </>
        )}
        {board && tab === "trial" && <Trials board={board} save={save} busy={busy} />}
        {board && tab === "package" && <PackageBuilder board={board} />}
      </div>
    </Sheet>
  );
}
