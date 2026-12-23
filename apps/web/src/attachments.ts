// The server's side of the images joined to messages: sent before the message, read back
// with the token, which an <img> address cannot carry.
import type { ImageRef } from "@moonagentic/protocol";
import { useEffect, useState } from "react";
import { connection, newId } from "./connection.ts";

const PATH = "/api/attachments";
/** How many images no message shows any more are kept ready, in case one comes back. */
const IDLE_KEPT = 24;

const authorization = () => ({ authorization: `Bearer ${connection.getToken()}` });

/** Sends an image or video ahead of its message. Rejects with what to tell the user. */
export async function uploadImage(
  blob: Blob,
  name: string,
  signal?: AbortSignal,
): Promise<ImageRef> {
  const headers = { ...authorization(), "x-draft-key": newId() };
  let response: Response | undefined;
  try {
    response = await fetch(PATH, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": blob.type || "application/octet-stream",
        "x-file-name": encodeURIComponent(name),
      },
      body: blob,
      ...(signal ? { signal } : {}),
    });
    const body = (await response.json().catch(() => null)) as
      (Partial<ImageRef> & { message?: string }) | null;
    if (!response.ok || !body?.id)
      throw new Error(body?.message ?? `Le fichier n'a pas pu être envoyé (${response.status}).`);
    return body as ImageRef;
  } catch (error) {
    // abort() may win after the server persisted the file. The cancel request
    // uses the same credentials and key even when the response never arrived.
    if (!response || response.ok || signal?.aborted)
      void fetch(PATH, { method: "DELETE", headers, keepalive: true }).catch(() => undefined);
    if (signal?.aborted || response) throw error;
    throw new Error("Pas de connexion : le fichier n'est pas parti.");
  }
}

/** Uploads a pre-extracted sidecar frame (`poster`, `sheet`, or `key`) for a pending video. */
export async function uploadVideoFrame(
  id: string,
  blob: Blob,
  options: {
    kind: "poster" | "sheet" | "key";
    at?: number;
    meta?: { duration?: number; width?: number; height?: number; hasAudio?: boolean };
  },
  signal?: AbortSignal,
): Promise<ImageRef> {
  let response: Response;
  try {
    response = await fetch(`${PATH}/${encodeURIComponent(id)}/frame`, {
      method: "POST",
      headers: {
        ...authorization(),
        "content-type": blob.type || "image/jpeg",
        "x-frame-kind": options.kind,
        ...(options.at !== undefined ? { "x-frame-at": String(options.at) } : {}),
        ...(options.meta
          ? { "x-video-meta": encodeURIComponent(JSON.stringify(options.meta)) }
          : {}),
      },
      body: blob,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Pas de connexion : l'aperçu vidéo n'est pas parti.");
  }
  const body = (await response.json().catch(() => null)) as
    (Partial<ImageRef> & { message?: string }) | null;
  if (!response.ok || !body?.id) {
    throw new Error(body?.message ?? `L'aperçu vidéo n'a pas pu être envoyé (${response.status}).`);
  }
  return body as ImageRef;
}

/** Requests a short-lived playback URL for `<video src>` streaming with HTTP Range support. */
export async function fetchPlaybackUrl(
  threadId: string,
  id: string,
  signal?: AbortSignal,
): Promise<{ url: string; expiresAt: number }> {
  const response = await fetch(
    `${PATH}/${encodeURIComponent(threadId)}/${encodeURIComponent(id)}/ticket`,
    {
      method: "POST",
      headers: authorization(),
      ...(signal ? { signal } : {}),
    },
  );
  const body = (await response.json().catch(() => null)) as {
    url?: string;
    expiresAt?: number;
    message?: string;
  } | null;
  if (!response.ok || !body?.url) {
    throw new Error(body?.message ?? `Vidéo introuvable (${response.status}).`);
  }
  return { url: body.url, expiresAt: body.expiresAt ?? Date.now() + 60_000 };
}

/** Takes back an attachment sent ahead of a message that will not carry it. */
export function discardImage(id: string): void {
  void fetch(`${PATH}/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: authorization(),
    keepalive: true,
  }).catch(() => undefined);
}

interface Read {
  /** An address of this page's own for the image. */
  url: string;
  blob: Blob;
}
interface Held {
  threadId?: string;
  read: Promise<Read>;
  users: number;
  used: number;
}

/** The images (and video posters) read so far, by cache key. */
const held = new Map<string, Held>();
let clock = 0;

const cacheKey = (id: string, frameId?: string) => (frameId ? `${id}:${frameId}` : id);

/** Drops cached attachment blobs and revokes their object URLs (optionally for hidden threads only). */
export function clearAttachmentCache(keepThreadIds?: ReadonlySet<string>): void {
  for (const [id, entry] of held) {
    if (keepThreadIds && (!entry.threadId || keepThreadIds.has(entry.threadId))) continue;
    held.delete(id);
    void entry.read.then(({ url }) => URL.revokeObjectURL(url)).catch(() => undefined);
  }
}

let lastThreadsRef: readonly { id: string }[] | null = null;
let lastThreads: Set<string> | null = null;
connection.subscribe(() => {
  const state = connection.getState();
  if (state.status === "unauthorized") {
    lastThreadsRef = null;
    lastThreads = null;
    clearAttachmentCache();
    return;
  }
  if (!state.ready || state.threads === lastThreadsRef) return;
  lastThreadsRef = state.threads;
  const current = new Set(state.threads.map((t) => t.id));
  if (lastThreads) {
    for (const id of lastThreads) {
      if (!current.has(id)) {
        clearAttachmentCache(current);
        break;
      }
    }
  }
  lastThreads = current;
});

function trim(): void {
  const idle = [...held].filter(([, h]) => h.users === 0).sort((a, b) => a[1].used - b[1].used);
  for (const [id, h] of idle.slice(0, Math.max(0, idle.length - IDLE_KEPT))) {
    held.delete(id);
    void h.read.then(({ url }) => URL.revokeObjectURL(url)).catch(() => undefined);
  }
}

/** Keeps the image (or video poster) just sent, so its message shows it without reading it back. */
export function rememberImage(id: string, blob: Blob): void {
  if (held.has(id)) return;
  const read = Promise.resolve({ url: URL.createObjectURL(blob), blob });
  held.set(id, { read, users: 0, used: ++clock });
  trim();
}

async function fetchImage(threadId: string, id: string, frameId?: string): Promise<Read> {
  const suffix = frameId ? `/${encodeURIComponent(frameId)}` : "";
  const response = await fetch(
    `${PATH}/${encodeURIComponent(threadId)}/${encodeURIComponent(id)}${suffix}`,
    {
      headers: authorization(),
    },
  );
  if (!response.ok) throw new Error(`Image introuvable (${response.status}).`);
  const blob = await response.blob();
  return { url: URL.createObjectURL(blob), blob };
}

function acquire(threadId: string, id: string, frameId?: string): Promise<Read> {
  const key = cacheKey(id, frameId);
  let entry = held.get(key);
  if (!entry) {
    const fresh: Held = { threadId, read: fetchImage(threadId, id, frameId), users: 0, used: 0 };
    held.set(key, fresh);
    // One that could not be read is asked for again the next time it shows.
    fresh.read.catch(() => held.get(key) === fresh && held.delete(key));
    entry = fresh;
  } else if (!entry.threadId) {
    entry.threadId = threadId;
  }
  entry.users += 1;
  entry.used = ++clock;
  return entry.read;
}

function release(id: string, frameId?: string): void {
  const entry = held.get(cacheKey(id, frameId));
  if (!entry) return;
  entry.users = Math.max(0, entry.users - 1);
  trim();
}

/** The bytes of an attachment of a thread, to send it again with another message. */
export async function imageBlob(threadId: string, id: string): Promise<Blob> {
  if (held.has(id)) {
    try {
      return (await acquire(threadId, id)).blob;
    } finally {
      release(id);
    }
  }
  // Direct fetch without retaining a 50 MB video blob or an unused Object URL in cache.
  const response = await fetch(
    `${PATH}/${encodeURIComponent(threadId)}/${encodeURIComponent(id)}`,
    { headers: authorization() },
  );
  if (!response.ok) throw new Error(`Fichier introuvable (${response.status}).`);
  return response.blob();
}

/** An address for an image (or a video's sidecar frame) of a thread; `failed` when unreadable. */
export function useAttachedImage(
  threadId: string,
  id: string | undefined,
  frameId?: string,
): { url: string | undefined; failed: boolean } {
  const key = id ? cacheKey(id, frameId) : "";
  const [state, setState] = useState<{ key: string; url?: string; failed?: true }>({ key });
  useEffect(() => {
    if (!id) return;
    let current = true;
    acquire(threadId, id, frameId).then(
      ({ url }) => current && setState({ key, url }),
      () => current && setState({ key, failed: true }),
    );
    return () => {
      current = false;
      release(id, frameId);
    };
  }, [threadId, id, frameId, key]);
  return state.key === key
    ? { url: state.url, failed: !!state.failed }
    : { url: undefined, failed: false };
}
