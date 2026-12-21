import { UPLOAD_CHUNK, type UploadProgress, type ImageRef } from "@moonagentic/protocol";
import { appLock } from "../app-lock.ts";
import { connection } from "../connection.ts";
import type { PendingFile } from "./file-store.ts";

const address = "/api/attachments/resume";
function headers(row: PendingFile) {
  return { authorization: "Bearer " + connection.getToken(), "x-upload-key": row.key };
}
export async function removeUpload(row: PendingFile) {
  const res = await fetch(address, { method: "DELETE", headers: headers(row) });
  if (!res.ok && res.status !== 410)
    throw new Error("Hôte injoignable. La pièce distante expirera automatiquement.");
}

/** Only an explicit user action calls this. Ask for the committed length even when a prior
 * connection broke before the first receipt. Never infer success or queue a message here. */
export async function resumeUpload(
  row: PendingFile,
  signal: AbortSignal,
  progress: (value: number) => void,
): Promise<ImageRef> {
  const { blob } = row;
  const token = connection.getToken();
  if (!blob || row.expires <= Date.now()) throw new Error("Pièce expirée.");
  const active = () => {
    if (signal.aborted || appLock.locked() || !token || connection.getToken() !== token)
      throw new Error("Transfert suspendu.");
    if (row.expires <= Date.now()) throw new Error("Pièce expirée.");
  };
  const request = async (offset?: number): Promise<UploadProgress> => {
    active();
    const res = await fetch(address, {
      method: offset === undefined ? "GET" : "POST",
      signal,
      cache: "no-store",
      headers: {
        ...headers(row),
        ...(offset === undefined
          ? {}
          : {
              "x-upload-total": String(blob.size),
              "x-upload-offset": String(offset),
              "x-upload-sha256": row.digest,
              "x-file-name": encodeURIComponent(row.name),
            }),
      },
      ...(offset !== undefined ? { body: blob.slice(offset, offset + UPLOAD_CHUNK) } : {}),
    });
    if (res.status === 404 || res.status === 405)
      throw new Error("Reprise indisponible sur cette version de l’hôte.");
    let body: UploadProgress & { message?: string };
    try {
      body = (await res.json()) as UploadProgress & { message?: string };
    } catch {
      throw new Error(`Le serveur a renvoyé une réponse inattendue (${res.status}).`);
    }
    active();
    if (!res.ok) throw new Error(body.message ?? "Transfert interrompu.");
    if (
      !Number.isSafeInteger(body.offset) ||
      body.offset < 0 ||
      body.offset > blob.size ||
      (body.offset > 0 && body.digest !== row.digest) ||
      (offset !== undefined && body.offset <= offset && !body.image)
    ) {
      throw new Error("Position non confirmée. Réessaie depuis la file.");
    }
    progress(body.offset);
    return body;
  };
  let state = await request();
  while (!state.image) state = await request(state.offset);
  if (state.image.size !== blob.size || state.offset !== blob.size || state.digest !== row.digest)
    throw new Error("Réception incomplète.");
  return state.image;
}
