// The images and videos joined to the message being written: each is prepared and sent to
// the server as soon as it is picked, and taken back if the message leaves without it.
import { appText } from "./i18n/messages/app.ts";
import { deletePending } from "./preparation/file-store.ts";
import { isVideoMime, type ImageRef, MAX_VIDEO_BYTES } from "@moonagentic/protocol";
import { useEffect, useRef, useState } from "react";
import { discardImage, rememberImage, uploadImage, uploadVideoFrame } from "./attachments.ts";
import { connection, newId } from "./connection.ts";
import { isVideoFile, prepareImage, roomFor, tooHeavyVideo, tooMany } from "./images.ts";

export interface ImageDraft {
  key: string;
  recovered?: boolean;
  name: string;
  /** True when the draft is a video attachment. */
  video?: boolean;
  /** Video duration in seconds once probed. */
  duration?: number;
  /** An address of this page's own to show it (poster for videos), once read. */
  preview?: string;
  /** Known to the server once it (and any extracted frames) are uploaded. */
  image?: ImageRef;
}

interface Entry extends ImageDraft {
  stop: AbortController;
}

export interface ImageDrafts {
  drafts: ImageDraft[];
  /** True while one is still being analyzed or uploaded to the server. */
  sending: boolean;
  /** Those the server has, in the order they were joined. */
  ready: ImageRef[];
  add(files: File[]): void;
  restore(key: string, image: ImageRef, blob: Blob): void;
  remove(key: string): void;
  /** Marks uploaded ids as in-flight so unmounting the composer does not delete them on disk. */
  hold(ids: readonly string[]): void;
  /** Releases held ids after a failed send; deletes them if the composer already unmounted. */
  release(ids: readonly string[]): void;
  /** The message left with them: they are its own now (scoped to `ids` when given). */
  sent(ids?: readonly string[]): void;
}

export function useImageDrafts(): ImageDrafts {
  const list = useRef<Entry[]>([]);
  // Keep the mapping until the host replies, including after this pane unmounts.
  const recovered = useRef(new Map<string, string>());
  const dropSaved = (id: string) => {
    const key = recovered.current.get(id);
    if (!key) return;
    recovered.current.delete(id);
    void deletePending(key).catch(() => connection.notify(appText("localCopyRemoveQueue")));
  };
  const held = useRef<Set<string>>(new Set());
  const mounted = useRef(true);
  const [, render] = useState(0);
  const put = (next: Entry[]) => {
    if (!mounted.current) return;
    list.current = next;
    render((n) => n + 1);
  };
  const forget = (entry: Entry, keepOnServer = false) => {
    entry.stop.abort();
    if (entry.preview) URL.revokeObjectURL(entry.preview);
    if (entry.image && !keepOnServer && !held.current.has(entry.image.id)) {
      discardImage(entry.image.id);
    }
  };

  // Leaving the composer with files not sent: the server does not keep them waiting.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const entry of list.current) forget(entry, entry.recovered);
      list.current = [];
    };
  }, []);

  const add = (files: File[]) => {
    const room = roomFor(list.current.length, files.length);
    if (room < files.length) connection.notify(tooMany());
    for (const file of files.slice(0, room)) {
      const video = isVideoFile(file);
      const entry: Entry = {
        key: newId(),
        name: file.name || (video ? "video.mp4" : "image"),
        ...(video ? { video: true } : {}),
        stop: new AbortController(),
      };
      const { key, stop } = entry;
      const update = (change: Partial<ImageDraft>) =>
        put(list.current.map((e) => (e.key === key ? { ...e, ...change } : e)));
      put([...list.current, entry]);
      void (async () => {
        let uploadedId: string | undefined;
        try {
          if (video) {
            if (file.size > MAX_VIDEO_BYTES) throw new Error(tooHeavyVideo());
            // Lazy-load the browser video extractor only when a video is actually attached.
            const { extractVideoAnalysis } = await import("./video-frames.ts");
            const analysis = await extractVideoAnalysis(file, stop.signal);
            if (stop.signal.aborted) return;
            if (analysis) {
              update({
                preview: URL.createObjectURL(analysis.poster),
                duration: analysis.meta.duration,
              });
            }
            let image = await uploadImage(file, entry.name, stop.signal);
            uploadedId = image.id;
            if (stop.signal.aborted) return discardImage(image.id);
            if (analysis) {
              for (let i = 0; i < analysis.frames.length; i++) {
                if (stop.signal.aborted) return discardImage(image.id);
                const frame = analysis.frames[i]!;
                image = await uploadVideoFrame(
                  image.id,
                  frame.blob,
                  {
                    kind: frame.kind,
                    at: frame.at,
                    ...(i === 0 ? { meta: analysis.meta } : {}),
                  },
                  stop.signal,
                );
              }
              // Cache only the lightweight poster (~35 KB), never the 50 MB video blob in JS RAM.
              rememberImage(`${image.id}:poster`, analysis.poster);
            }
            if (stop.signal.aborted) return discardImage(image.id);
            update({ image });
            return;
          }

          const prepared = await prepareImage(file);
          if (stop.signal.aborted) return;
          update({ preview: URL.createObjectURL(prepared.blob), name: prepared.name });
          const image = await uploadImage(prepared.blob, prepared.name, stop.signal);
          uploadedId = image.id;
          if (stop.signal.aborted) return discardImage(image.id);
          rememberImage(image.id, prepared.blob);
          update({ image });
        } catch (error) {
          if (uploadedId) discardImage(uploadedId);
          if (stop.signal.aborted) return;
          const failed = list.current.find((e) => e.key === key);
          if (failed) forget(failed);
          put(list.current.filter((e) => e.key !== key));
          connection.notify(error instanceof Error ? error.message : String(error));
        }
      })();
    }
  };

  const restore = (key: string, image: ImageRef, blob: Blob) => {
    if (!mounted.current || list.current.some((d) => d.key === key || d.image?.id === image.id))
      return;
    if (!roomFor(list.current.length, 1)) throw new Error(tooMany());
    const video = isVideoMime(image.mime);
    const entry: Entry = {
      key,
      stop: new AbortController(),
      name: image.name,
      image,
      recovered: true,
      ...(video ? { video: true } : { preview: URL.createObjectURL(blob) }),
    };
    recovered.current.set(image.id, key);
    put([...list.current, entry]);
  };

  const remove = (key: string) => {
    const entry = list.current.find((e) => e.key === key);
    if (!entry) return;
    if (entry.image && held.current.has(entry.image.id)) return;
    if (entry.image) dropSaved(entry.image.id);
    forget(entry);
    put(list.current.filter((e) => e.key !== key));
  };

  const hold = (ids: readonly string[]) => {
    for (const id of ids) held.current.add(id);
  };

  const release = (ids: readonly string[]) => {
    for (const id of ids) {
      held.current.delete(id);
      if (!mounted.current && !recovered.current.has(id)) discardImage(id);
    }
  };

  const sent = (ids?: readonly string[]) => {
    for (const id of ids ?? recovered.current.keys()) dropSaved(id);
    if (!ids) {
      for (const entry of list.current) {
        if (entry.image) held.current.delete(entry.image.id);
        forget(entry, true);
      }
      put([]);
      return;
    }
    const done = new Set(ids);
    for (const id of done) held.current.delete(id);
    const kept: Entry[] = [];
    for (const entry of list.current) {
      if (entry.image && done.has(entry.image.id)) forget(entry, true);
      else kept.push(entry);
    }
    put(kept);
  };

  const drafts = list.current;
  return {
    drafts,
    sending: drafts.some((d) => !d.image),
    ready: drafts.flatMap((d) => (d.image ? [d.image] : [])),
    add,
    restore,
    remove,
    hold,
    release,
    sent,
  };
}
