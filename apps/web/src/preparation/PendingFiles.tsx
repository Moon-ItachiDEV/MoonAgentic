import { stamp } from "../i18n/locale.ts";
import { useEffect, useRef, useState } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { appLock } from "../app-lock.ts";
import { connection, newId } from "../connection.ts";
import { MEDIA_ACCEPT, prepareImage, roomFor } from "../images.ts";
import { sizeLabel } from "../transfers.ts";
import type { ImageDrafts } from "../use-image-drafts.ts";
import {
  deletePending,
  keepFile,
  LOCAL_LIMIT,
  localTarget,
  pendingFiles,
  type PendingFile,
} from "./file-store.ts";
import { removeUpload, resumeUpload } from "./resume-upload.ts";

function Thumb({ blob, name }: { blob: Blob; name: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!blob.type.startsWith("image/")) return;
    const url = URL.createObjectURL(blob);
    setUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return url ? (
    <img
      alt={name}
      width={84}
      height={72}
      loading="lazy"
      src={url}
      style={{ objectFit: "contain" }}
    />
  ) : null;
}
const errorText = (e: unknown) =>
  e instanceof Error && !(e instanceof TypeError)
    ? e.message
    : "Connexion interrompue. Reprends le transfert quand tu seras prêt.";

export default function PendingFiles({
  project,
  thread,
  images,
  onClose,
}: {
  project: string;
  thread: string | undefined;
  images: ImageDrafts;
  onClose: () => void;
}) {
  const [target, setTarget] = useState("");
  const [rows, setRows] = useState<PendingFile[]>([]);
  const [bytes, setBytes] = useState(0);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [sent, setSent] = useState(0);
  const task = useRef<AbortController | null>(null);
  const token = connection.getToken();
  const valid = () =>
    !appLock.locked() &&
    token === connection.getToken() &&
    connection.getState().projects.some((p) => p.id === project && !p.locked);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const refresh = async (id: string) => {
    const data = await pendingFiles(id);
    if (alive.current && valid()) {
      setRows(data.files);
      setBytes(data.bytes);
    }
  };
  useEffect(() => {
    let live = true;
    void localTarget(token, project, thread)
      .then(async (id) => {
        if (!live || !valid()) return;
        setTarget(id);
        await refresh(id);
      })
      .catch((e) => {
        if (live) setMessage(errorText(e));
      });
    return () => {
      live = false;
      task.current?.abort();
    };
  }, [project, thread, token]);
  useEffect(() => {
    const next = Math.min(...rows.filter((r) => r.blob).map((r) => r.expires));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(
      () => {
        void refresh(target).catch((e) => {
          if (alive.current) setMessage(errorText(e));
        });
      },
      Math.max(1, next - Date.now() + 1),
    );
    return () => clearTimeout(timer);
  }, [target, rows]);
  const run = async (key: string, fn: (signal: AbortSignal) => Promise<void>) => {
    if (task.current || !valid() || !target) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(key);
    setSent(0);
    setMessage("");
    try {
      await fn(controller.signal);
    } catch (e) {
      if (alive.current)
        setMessage(
          controller.signal.aborted
            ? "Transfert suspendu. Tu peux reprendre la pièce."
            : errorText(e),
        );
    } finally {
      if (alive.current) {
        try {
          await refresh(target);
        } catch (e) {
          if (alive.current) setMessage(errorText(e));
        }
        if (alive.current) setBusy("");
      }
      task.current = null;
    }
  };
  const keep = (files: File[]) =>
    void run("add", async (signal) => {
      const warnings: string[] = [];
      for (const file of files) {
        if (signal.aborted || !valid()) return;
        try {
          const prepared = await prepareImage(file);
          await keepFile(target, newId(), prepared.name, prepared.blob, signal);
        } catch (e) {
          warnings.push(file.name + " · " + errorText(e));
        }
      }
      setMessage(warnings.join(" · ") || "Pièces conservées sur cet appareil.");
    });
  const resume = (row: PendingFile) =>
    void run(row.key, async (signal) => {
      const image = await resumeUpload(row, signal, setSent);
      if (signal.aborted || !row.blob || !valid()) return;
      images.restore(row.key, image, row.blob);
      setMessage("Pièce reçue par l’hôte et jointe au brouillon. Relis le message pour l’envoyer.");
    });
  const discard = (row: PendingFile) =>
    void run("remove", async () => {
      await deletePending(row.key);
      try {
        await removeUpload(row);
        setMessage("Pièce retirée.");
      } catch {
        setMessage("Copie locale retirée. L’hôte supprimera les éventuels fragments à expiration.");
      }
    });
  return (
    <Sheet
      open
      title="File de pièces jointes"
      sub="Sur cet appareil · reprise manuelle"
      onClose={onClose}
    >
      <div className="detail-page">
        <p>
          Les pièces choisies ici restent 24 h dans ce navigateur, sans chiffrement supplémentaire.
          Limite de 50 pièces et {sizeLabel(LOCAL_LIMIT)} sur cet appareil.
        </p>
        <small>
          La reprise transfère le fichier à l’hôte. Pour une vidéo, elle transfère l’original sans
          extraire d’images. Utilise « Scénario vidéo » pour limiter le partage. La reconnexion
          seule ne transfère rien.
        </small>
        <h4>
          Stockage local · {sizeLabel(bytes)} sur {sizeLabel(LOCAL_LIMIT)}
        </h4>
        <label>
          Ajouter à la file locale
          <input
            type="file"
            accept={MEDIA_ACCEPT}
            multiple
            disabled={!target || !!busy}
            onChange={(e) => {
              keep([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
        </label>
        {message && <p role="status">{message}</p>}
        {busy && busy !== "remove" && (
          <button className="b2 soft press" onClick={() => task.current?.abort()}>
            Suspendre
          </button>
        )}
        {rows.map((row, i) => {
          const attached = images.drafts.some((d) => d.key === row.key);
          const running = busy === row.key;
          return (
            <div key={row.key} className="detail-card">
              {row.blob && i < 8 && <Thumb blob={row.blob} name={row.name} />}
              <h4>{row.name}</h4>
              {row.blob && (
                <small>
                  {sizeLabel(row.blob.size)} · expiration {stamp(row.expires)}
                </small>
              )}
              {running && row.blob && (
                <progress
                  value={sent}
                  max={row.blob.size}
                  aria-label="Octets confirmés par l’hôte"
                />
              )}
              {attached ? (
                <small>Jointe au brouillon. Tu peux la retirer depuis le message.</small>
              ) : (
                <div className="detail-actions">
                  {row.blob && (
                    <button
                      className="b2 ink press"
                      disabled={!!busy || !roomFor(images.drafts.length, 1)}
                      onClick={() => resume(row)}
                    >
                      Transférer ou reprendre
                    </button>
                  )}
                  <button className="b2 soft press" disabled={!!busy} onClick={() => discard(row)}>
                    Retirer de la file
                  </button>
                </div>
              )}
            </div>
          );
        })}
        <button className="b2 soft press" onClick={onClose}>
          Revenir au brouillon
        </button>
      </div>
    </Sheet>
  );
}
