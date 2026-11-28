// What shows an artifact from where it is kept: the short-lived address it is asked for, and
// an image's own picture as its thumbnail. Small, for the thread's cards in the main chunk.
import type { Artifact, ArtifactVersion } from "@moonagentic/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { connection, newId } from "../connection.ts";
import { I } from "../v2/I.tsx";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * How long an address is used again without asking anew, counted from when it came: well
 * within the server's ten minutes, and never past the time it said, whatever this device's
 * clock says against the computer's.
 */
export function keptUntil(receivedAt: number, expiresAt: number): number {
  return receivedAt + Math.max(0, Math.min(KEEP_MS, expiresAt - receivedAt - SAFETY_MS));
}
const KEEP_MS = 5 * 60_000;
const SAFETY_MS = 60_000;

/**
 * An address that shows the artifact for some minutes, asked for when `on` and the connection
 * is open: one asked while it was closed failed at once. One still good is kept, so a page
 * shown again (unfolded, or the connection back) is not loaded anew and keeps what was done
 * in it; one past its time is dropped before asking, never shown. A published one is shown at
 * `version`, else at its latest, and says which versions it has.
 */
export function useArtifactUrl(
  artifact: Artifact | null,
  on: boolean,
  online: boolean,
  version?: number,
) {
  const [error, setError] = useState<string | null>(null);
  const [versions, setVersions] = useState<{ shown: number; all: ArtifactVersion[] } | null>(null);
  const asked = useRef(0);
  const threadId = artifact?.threadId;
  const artifactId = artifact?.id;
  const path = artifact?.path || artifactId;
  const of = `${threadId}\n${path}\n${artifactId ?? ""}\n${version ?? ""}`;
  /** The address shown, what it is of, and until when it is used again without asking. */
  const [got, setGot] = useState<{ url: string; of: string; until: number } | null>(null);
  // Started again: an address too old to be used again is let go before anything shows it,
  // not after a first load that would find its ticket gone.
  const [wasOn, setWasOn] = useState(on);
  if (on !== wasOn) {
    setWasOn(on);
    if (on && got && got.until <= Date.now()) setGot(null);
  }
  const url = got?.of === of ? got.url : null;
  const load = useCallback(() => {
    if (!threadId || !path) return;
    const seq = ++asked.current;
    setError(null);
    connection
      .ask({
        type: "artifacts.open",
        requestId: newId(),
        threadId,
        path,
        ...(artifactId ? { artifactId } : {}),
        ...(artifactId && version ? { version } : {}),
      })
      .then(
        (reply) => {
          if (seq !== asked.current) return;
          setGot({ url: reply.url, of, until: keptUntil(Date.now(), reply.expiresAt) });
          if (reply.version && reply.versions)
            setVersions({ shown: reply.version, all: reply.versions });
        },
        (e: unknown) => seq === asked.current && setError(message(e)),
      );
  }, [threadId, path, artifactId, version, of]);
  // Asked only when nothing can be shown: a page already loaded stays as it is through a
  // reconnection, and a fold or a tap again within a few minutes uses the same address.
  useEffect(() => {
    if (!on || !online || url) return;
    load();
    return () => {
      asked.current += 1;
    };
  }, [load, on, online, url]);
  return { url, error, load, versions };
}

/**
 * What a card scrolls in: a margin counted from the window alone does nothing inside it, the
 * card being cut at its edge first.
 */
export const scroller = (el: Element): Element | null => el.closest(".view");

/** An image's own picture as its thumbnail, asked for once it comes into sight. */
export function ImageThumb({
  artifact,
  online,
  version,
}: {
  artifact: Artifact;
  online: boolean;
  version?: number;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el || seen) return;
    const watch = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setSeen(true),
      { root: scroller(el), rootMargin: "200px" },
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, [seen]);
  const { url } = useArtifactUrl(artifact, seen, online, version);
  const [broken, setBroken] = useState(false);
  return (
    <span ref={box} className={`thumb ${url && !broken ? "img" : "ic"}`}>
      {url && !broken ? (
        <img src={url} alt="" loading="lazy" onError={() => setBroken(true)} />
      ) : (
        <I n="image" s={26} />
      )}
    </span>
  );
}
