// What shows an artifact from where it is kept: the short-lived address it is asked for, and
// an image's own picture as its thumbnail. Small, for the thread's cards in the main chunk.
import type { Artifact, ArtifactVersion } from "@moonagentic/protocol";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { connection, newId } from "../connection.ts";
import { I } from "../v2/I.tsx";
import { isPageHidden, onPageVisibility } from "../visibility.ts";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * An address that shows the artifact for some minutes, asked for when `on` and the connection
 * is open, and again when it opens anew: one asked while it was closed failed at once. A
 * published one is shown at `version`, else at its latest, and says which versions it has.
 */
export function useArtifactUrl(
  artifact: Artifact | null,
  on: boolean,
  online: boolean,
  version?: number,
) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [versions, setVersions] = useState<{ shown: number; all: ArtifactVersion[] } | null>(null);
  const asked = useRef(0);
  const threadId = artifact?.threadId;
  const artifactId = artifact?.id;
  const path = artifact?.path || artifactId;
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
          setUrl(reply.url);
          if (reply.version && reply.versions)
            setVersions({ shown: reply.version, all: reply.versions });
        },
        (e: unknown) => seq === asked.current && setError(message(e)),
      );
  }, [threadId, path, artifactId, version]);
  useEffect(() => {
    if (!on || !online) return;
    load();
    return () => {
      asked.current += 1;
    };
  }, [load, on, online]);
  return { url, error, load, versions };
}

/** Becomes true once `ref` enters (or nears) the viewport; stays true thereafter. */
export function useSeen(ref: React.RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const watch = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setSeen(true),
      { rootMargin: "200px" },
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref, seen]);
  return seen;
}

/** True while `ref` intersects (or nears) the viewport, false again once scrolled away. */
function useInView(ref: React.RefObject<Element | null>): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const watch = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last) setInView(last.isIntersecting);
      },
      { rootMargin: "120px" },
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
  return inView;
}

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
  const seen = useSeen(box);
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

/** The width a page is laid out at in its thumbnail, as on a computer, then scaled down. */
export const THUMB_PAGE_WIDTH = 1280;

/**
 * A page's own top, drawn small: loaded in the same strict sandbox as its full view while the
 * card is in sight and the window is visible, laid out at a computer's width and scaled to the
 * card. Unmounted once scrolled away or hidden so off-screen pages hold no RAM or timers.
 */
function PageThumb({
  artifact,
  online,
  version,
}: {
  artifact: Artifact;
  online: boolean;
  version?: number | undefined;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const inView = useInView(box);
  const pageVisible = useSyncExternalStore(onPageVisibility, () => !isPageHidden());
  const active = inView && pageVisible;
  const { url } = useArtifactUrl(artifact, active, online, version);
  const [scale, setScale] = useState(0);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setShown(false);
  }, [url, active]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setScale(el.clientWidth / THUMB_PAGE_WIDTH);
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(fit);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);
  return (
    <span
      ref={box}
      className={`thumb pg${shown && active ? " on" : ""}`}
      style={scale ? ({ "--k": scale } as React.CSSProperties) : undefined}
    >
      <I n="code" s={22} />
      {active && url && scale > 0 && (
        <iframe
          key={url}
          src={url}
          title=""
          aria-hidden="true"
          tabIndex={-1}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          loading="lazy"
          scrolling="no"
          onLoad={() => setShown(true)}
        />
      )}
    </span>
  );
}

/** What a card shows of an artifact: a page's top, an image, or a PDF's mark. */
export function ArtifactPreview({
  artifact,
  online,
  version,
}: {
  artifact: Artifact;
  online: boolean;
  version?: number | undefined;
}) {
  if (artifact.kind === "image") {
    return <ImageThumb artifact={artifact} online={online} {...(version ? { version } : {})} />;
  }
  if (artifact.kind === "html") {
    return <PageThumb artifact={artifact} online={online} version={version} />;
  }
  return (
    <span className="thumb ic">
      <I n="file" s={24} />
    </span>
  );
}
