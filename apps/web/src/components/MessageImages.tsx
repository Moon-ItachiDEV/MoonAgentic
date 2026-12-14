import { type ImageRef, isVideoMime } from "@moonagentic/protocol";
import { useEffect, useRef, useState } from "react";
import { fetchPlaybackUrl, useAttachedImage } from "../attachments.ts";
import { deferMedia, useMediaPrefs, sizeLabel } from "../transfers.ts";
import { tr } from "../i18n/text.ts";
import { formatDuration } from "../images.ts";
import { I } from "../v2/I.tsx";
import { Viewer } from "../v2/Viewer.tsx";

const posterFrameOf = (image: ImageRef) =>
  image.frames?.find((f) => f.kind === "poster") ??
  image.frames?.find((f) => f.kind === "sheet") ??
  image.frames?.[0];

const fallbackFrameOf = (image: ImageRef) =>
  image.frames?.find((f) => f.kind === "sheet") ??
  image.frames?.find((f) => f.kind === "poster") ??
  image.frames?.[0];

/** The images and videos sent with a message: lightweight at rest, full size / playable when pressed. */
export function MessageImages(props: { threadId: string; images: ImageRef[] }) {
  const prefs = useMediaPrefs();
  const [shown, setShown] = useState<ImageRef>();
  return (
    <div className={`u-imgs${props.images.length === 1 ? " one" : ""}`}>
      {props.images.map((image) =>
        deferMedia(prefs, image.size) ? (
          <button key={image.id} className="manual-media" onClick={() => setShown(image)}>
            {tr("transferLoad", image.name)} · {sizeLabel(image.size)}
          </button>
        ) : isVideoMime(image.mime) ? (
          <VideoThumbnail
            key={image.id}
            threadId={props.threadId}
            image={image}
            onOpen={() => setShown(image)}
          />
        ) : (
          <Thumbnail
            key={image.id}
            threadId={props.threadId}
            image={image}
            onOpen={() => setShown(image)}
          />
        ),
      )}
      {shown &&
        (isVideoMime(shown.mime) ? (
          <ShownVideo threadId={props.threadId} image={shown} onClose={() => setShown(undefined)} />
        ) : (
          <Shown threadId={props.threadId} image={shown} onClose={() => setShown(undefined)} />
        ))}
    </div>
  );
}

function Thumbnail(props: { threadId: string; image: ImageRef; onOpen: () => void }) {
  const { url, failed } = useAttachedImage(props.threadId, props.image.id);
  if (failed) {
    return (
      <span className="u-img gone" title={props.image.name}>
        <I n="image" s={15} />
        Image indisponible
      </span>
    );
  }
  return (
    <button
      className="u-img"
      aria-label={`Agrandir ${props.image.name}`}
      title={props.image.name}
      disabled={!url}
      onClick={props.onOpen}
    >
      {url && <img src={url} alt={props.image.name} />}
    </button>
  );
}

/**
 * Lightweight video card in the thread bubble: never mounts a `<video>` element or buffers
 * video bytes at rest. Displays the pre-extracted JPEG poster + play icon + duration pill.
 */
function VideoThumbnail(props: { threadId: string; image: ImageRef; onOpen: () => void }) {
  const poster = posterFrameOf(props.image);
  const { url, failed } = useAttachedImage(
    props.threadId,
    poster ? props.image.id : undefined,
    poster?.id,
  );
  const hasPoster = !!url && !failed;
  return (
    <button
      className="u-img vid"
      aria-label={`Lire ${props.image.name}`}
      title={props.image.name}
      onClick={props.onOpen}
    >
      {hasPoster ? (
        <>
          <img src={url} alt={props.image.name} />
          <span className="u-vplay" aria-hidden>
            <I n="play" s={20} />
          </span>
        </>
      ) : (
        <span className="u-vempty">
          <span className="u-vplay" aria-hidden>
            <I n="play" s={20} />
          </span>
          <span className="u-vname">{props.image.name}</span>
        </span>
      )}
      {props.image.duration !== undefined && (
        <span className="u-vdur">{formatDuration(props.image.duration)}</span>
      )}
    </button>
  );
}

/** One image at its full size, over the app. */
function Shown(props: { threadId: string; image: ImageRef; onClose: () => void }) {
  const { url } = useAttachedImage(props.threadId, props.image.id);
  return (
    <Viewer
      label={props.image.name}
      onClose={props.onClose}
      actions={
        url && (
          <a className="ivs press" href={url} download={props.image.name}>
            <I n="dl" s={18} />
            Télécharger
          </a>
        )
      }
    >
      {url ? (
        <img src={url} alt={props.image.name} />
      ) : (
        <span className="t2-spin" role="status" aria-label="Chargement" />
      )}
    </Viewer>
  );
}

/**
 * Full-screen video player backed by a short-lived HTTP Range playback ticket.
 * Releases the hardware decoder and stream buffers immediately when closed.
 */
function ShownVideo(props: { threadId: string; image: ImageRef; onClose: () => void }) {
  const poster = posterFrameOf(props.image);
  const fallback = fallbackFrameOf(props.image);
  const { url: posterUrl } = useAttachedImage(
    props.threadId,
    poster ? props.image.id : undefined,
    poster?.id,
  );
  const { url: fallbackUrl } = useAttachedImage(
    props.threadId,
    fallback ? props.image.id : undefined,
    fallback?.id,
  );
  const [streamUrl, setStreamUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [unsupported, setUnsupported] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const stop = new AbortController();
    setStreamUrl(undefined);
    setError(undefined);
    setUnsupported(false);
    fetchPlaybackUrl(props.threadId, props.image.id, stop.signal).then(
      ({ url }) => !stop.signal.aborted && setStreamUrl(url),
      (err: unknown) =>
        !stop.signal.aborted &&
        setError(err instanceof Error ? err.message : "Vidéo indisponible."),
    );
    return () => stop.abort();
  }, [props.threadId, props.image.id]);

  // Drop the browser's hardware video decoder and Range stream buffers as soon as the viewer closes.
  useEffect(() => {
    const el = videoRef.current;
    return () => {
      if (!el) return;
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [streamUrl]);

  return (
    <Viewer
      label={props.image.name}
      onClose={props.onClose}
      actions={
        streamUrl && (
          <a className="ivs press" href={streamUrl} download={props.image.name}>
            <I n="dl" s={18} />
            Télécharger
          </a>
        )
      }
    >
      {error ? (
        <div className="ivc" role="alert">
          <I n="play" s={28} />
          <strong>{props.image.name}</strong>
          <span>{error}</span>
        </div>
      ) : unsupported ? (
        <div className="iv-fallback">
          {fallbackUrl && <img src={fallbackUrl} alt={props.image.name} />}
          <div className="ivc">
            <strong>{props.image.name}</strong>
            <span>
              Ce navigateur ne sait pas lire ce format vidéo. Tu peux la télécharger pour l'ouvrir
              localement.
            </span>
          </div>
        </div>
      ) : streamUrl ? (
        <video
          ref={videoRef}
          src={streamUrl}
          poster={posterUrl}
          controls
          playsInline
          autoPlay
          preload="metadata"
          onError={() => setUnsupported(true)}
        />
      ) : (
        <span className="t2-spin" role="status" aria-label="Chargement" />
      )}
    </Viewer>
  );
}
