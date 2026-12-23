// Deliberately separate from the media picker. The video never reaches uploadImage.
import { preparationText, preparationCount } from "../i18n/messages/preparation.ts";
import { tr } from "../i18n/text.ts";
import { useEffect, useRef, useState } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { appLock } from "../app-lock.ts";
import { roomFor } from "../images.ts";
import { fitSize, formatVideoTime, resolveDuration, seekVideo } from "../video-frames.ts";

const titles = [
  () => preparationText("stepStart"),
  () => preparationText("stepAction"),
  () => preparationText("stepResult"),
];
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface Still {
  at: number;
  canvas: HTMLCanvasElement;
  boxes: Box[];
  png: string;
}
const filename = (i: number, at: number) => `etape-${i + 1}-${Math.round(at * 1000)}ms.png`;
const output = (canvas: HTMLCanvasElement, boxes: Box[]) => {
  const copy = document.createElement("canvas");
  copy.width = canvas.width;
  copy.height = canvas.height;
  const ctx = copy.getContext("2d")!;
  ctx.drawImage(canvas, 0, 0);
  ctx.fillStyle = "#101216";
  for (const b of boxes) {
    const x = Math.floor((b.left * copy.width) / 100),
      y = Math.floor((b.top * copy.height) / 100);
    ctx.fillRect(
      x,
      y,
      Math.ceil(((b.left + b.width) * copy.width) / 100) - x,
      Math.ceil(((b.top + b.height) * copy.height) / 100) - y,
    );
  }
  return copy.toDataURL("image/png");
};
const file = (still: Still, i: number) => {
  const raw = atob(still.png.slice(still.png.indexOf(",") + 1));
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  return new File([bytes], filename(i, still.at), { type: "image/png" });
};

function Picture({
  still,
  index,
  replace,
  go,
  editing,
  pending,
  edit,
}: {
  editing: boolean;
  pending: boolean;
  edit: (on: boolean) => void;
  still: Still;
  index: number;
  replace: (next: Still | undefined) => void;
  go: () => void;
}) {
  const [box, setBox] = useState<Box>({ left: 20, top: 20, width: 30, height: 30 });

  const apply = (boxes: Box[]) => {
    replace({ ...still, boxes, png: output(still.canvas, boxes) });
    edit(false);
  };
  return (
    <>
      <div style={{ position: "relative" }}>
        <img
          className="story-picture"
          alt={preparationText("imageKept", titles[index]!())}
          src={still.png}
        />
        {editing && (
          <span
            style={{
              position: "absolute",
              left: box.left + "%",
              top: box.top + "%",
              width: box.width + "%",
              height: box.height + "%",
              background: "#101216",
            }}
          />
        )}
      </div>
      <div className="detail-actions">
        <button className="detail-link" onClick={go}>
          {preparationText("goBack", formatVideoTime(still.at, true))}
        </button>
        <button className="detail-link" disabled={pending} onClick={() => replace(undefined)}>
          {preparationText("removeImage")}
        </button>
      </div>
      {!editing ? (
        <div className="detail-actions">
          <button className="b2 soft press" disabled={pending} onClick={() => edit(true)}>
            {preparationText("hideArea")}
          </button>
          {still.boxes.length > 0 && (
            <button
              className="detail-link"
              disabled={pending}
              onClick={() => apply(still.boxes.slice(0, -1))}
            >
              {preparationText("undoLastMask")}
            </button>
          )}
        </div>
      ) : (
        <>
          {(["left", "top", "width", "height"] as const).map((field, i) => (
            <label key={field}>
              {
                [
                  preparationText("left"),
                  preparationText("top"),
                  preparationText("width"),
                  preparationText("height"),
                ][i]
              }{" "}
              · {tr("percent", box[field])}
              <input
                type="range"
                min={i < 2 ? 0 : 1}
                max={i < 2 ? 99 : 100 - (i === 2 ? box.left : box.top)}
                value={box[field]}
                onChange={(e) => {
                  const next = { ...box, [field]: Number(e.target.value) };
                  setBox({
                    ...next,
                    width: Math.min(next.width, 100 - next.left),
                    height: Math.min(next.height, 100 - next.top),
                  });
                }}
              />
            </label>
          ))}
          <div className="detail-actions">
            <button className="b2 ink press" onClick={() => apply([...still.boxes, box])}>
              {preparationText("applyMask")}
            </button>
            <button className="b2 soft press" onClick={() => edit(false)}>
              {preparationText("discardArea")}
            </button>
          </div>
        </>
      )}
    </>
  );
}

export default function Scenario({
  existing,
  onAdd,
  onClose,
}: {
  existing: number;
  onAdd: (files: File[], body: string) => void;
  onClose: () => void;
}) {
  const [clip, setClip] = useState<File>();
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState("0");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState(["", "", ""]);
  const [frames, setFrames] = useState<(Still | undefined)[]>([undefined, undefined, undefined]);
  const [agreed, setAgreed] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [editing, setEditing] = useState<number>();
  useEffect(() => {
    const v = video.current;
    if (!clip || !v) return;
    const url = URL.createObjectURL(clip);
    const stop = new AbortController();
    abort.current = stop;
    const failed = () => {
      setBusy(false);
      setError(preparationText("videoCantReadTryFormat"));
    };
    const loaded = async () => {
      const seconds = await resolveDuration(v, stop.signal);
      if (stop.signal.aborted) return;
      if (!seconds || !v.videoWidth || !v.videoHeight) return failed();
      setDuration(seconds);
      setBusy(false);
    };
    v.addEventListener("loadedmetadata", loaded, { once: true });
    v.addEventListener("error", failed);
    v.src = url;
    v.load();
    return () => {
      stop.abort();
      v.removeEventListener("loadedmetadata", loaded);
      v.removeEventListener("error", failed);
      v.pause();
      v.removeAttribute("src");
      v.load();
      URL.revokeObjectURL(url);
    };
  }, [clip]);
  const put = (i: number, frame?: Still) => {
    if (editing === i) setEditing(undefined);
    setAgreed(false);
    setFrames((before) => before.with(i, frame));
  };
  const go = async (seconds: number, index?: number) => {
    const v = video.current;
    if (!v || busy || !abort.current) return;
    const { signal } = abort.current;
    v.pause();
    setBusy(true);
    setError("");
    try {
      const at = await seekVideo(v, seconds, signal);
      if (signal.aborted) return;
      if (at === undefined || Math.abs(at - seconds) > 0.25 || v.readyState < 2) throw new Error();
      setTime(String(Number(at.toFixed(3))));
      if (index === undefined) {
        v.scrollIntoView({ block: "center" });
        return;
      }
      const canvas = document.createElement("canvas");
      const size = fitSize(v.videoWidth, v.videoHeight, 1280);
      canvas.width = size.width;
      canvas.height = size.height;
      canvas.getContext("2d")!.drawImage(v, 0, 0, size.width, size.height);
      put(index, { at, canvas, boxes: [], png: output(canvas, []) });
    } catch {
      if (!signal.aborted) setError(preparationText("noImageAvailableMomentChoose"));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  const timeOk = duration > 0 && time !== "" && Number(time) >= 0 && Number(time) <= duration;
  const files = frames.filter(Boolean).length;
  const room = roomFor(existing, files) === files;
  const summary = titles
    .map((title, i) => {
      const f = frames[i];
      return `${title()} · ${f ? formatVideoTime(f.at, true) + " · " + filename(i, f.at) : preparationText("missingImage")}\n${notes[i]!.trim() || preparationText("specified")}`;
    })
    .join("\n\n");
  const invalid = !room || !files || notes.some((n) => !n.trim());
  return (
    <Sheet
      open
      title={tr("storyboard")}
      sub={preparationText("localPreparation")}
      onClose={onClose}
    >
      <div className="detail-page" onChangeCapture={() => setAgreed(false)}>
        <p>{preparationText("videoSoundStayDeviceOnly")}</p>
        <label>
          {preparationText("localVideo")}
          <input
            type="file"
            accept="video/*"
            disabled={editing !== undefined}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setEditing(undefined);
              setFrames([undefined, undefined, undefined]);
              setNotes(["", "", ""]);
              setBusy(true);
              setDuration(0);
              setTime("0");
              setError("");
              setClip(f);
              e.target.value = "";
            }}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        {clip && (
          <>
            <video
              aria-label={preparationText("scenarioPlayer")}
              className="story-picture"
              controls
              playsInline
              muted
              preload="auto"
              ref={video}
              onTimeUpdate={(e) => {
                if (!busy && !e.currentTarget.seeking)
                  setTime(String(Number(e.currentTarget.currentTime.toFixed(3))));
              }}
            />
            <label>
              {preparationText("momentSeconds")}
              <input
                type="number"
                step="0.01"
                value={time}
                min={0}
                max={duration}
                onFocus={() => video.current?.pause()}
                onChange={(e) => setTime(e.target.value)}
              />
            </label>
            <button
              className="b2 soft press"
              disabled={!timeOk || busy}
              onClick={() => void go(Number(time))}
            >
              {preparationText("goMoment")}
            </button>
            {titles.map((title, i) => {
              const frame = frames[i];
              return (
                <div key={i} className="detail-card">
                  <label>
                    {title()}
                    <textarea
                      rows={2}
                      maxLength={1500}
                      value={notes[i]}
                      onChange={(e) => setNotes(notes.with(i, e.target.value))}
                    />
                  </label>
                  <button
                    className="b2 soft press"
                    disabled={!timeOk || busy || editing !== undefined}
                    onClick={() => void go(Number(time), i)}
                  >
                    {frame ? preparationText("replace") : tr("saveNote")} · {title()}
                  </button>
                  {frame ? (
                    <Picture
                      key={frame.at}
                      editing={editing === i}
                      pending={busy || editing !== undefined}
                      edit={(on) => {
                        setAgreed(false);
                        setEditing(on ? i : undefined);
                      }}
                      still={frame}
                      index={i}
                      replace={(v) => put(i, v)}
                      go={() => void go(frame.at)}
                    />
                  ) : (
                    <small>{preparationText("missingImage2")}</small>
                  )}
                </div>
              );
            })}
            <h4>{preparationCount("scenarioImages", files, files)}</h4>
            <pre>{summary}</pre>
            {!room && <p>{preparationText("removeAttachmentsDraftMakeRoom")}</p>}
            {invalid && <small>{preparationText("fillThreeDescriptionsChooseLeast")}</small>}
            <label className="check-line">
              <input
                type="checkbox"
                disabled={busy || editing !== undefined || !files}
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
              />
              {preparationText("iCheckedImagesMasksApplied")}
            </label>
            {editing !== undefined && (
              <p role="status">{preparationText("applyDiscardCurrentAreaBefore")}</p>
            )}
            <button
              className="b2 ink press"
              disabled={!agreed || invalid || busy || editing !== undefined}
              onClick={() => {
                if (!appLock.locked())
                  onAdd(
                    frames.flatMap((f, i) => (f ? [file(f, i)] : [])),
                    preparationText("videoScenario") + summary,
                  );
              }}
            >
              {preparationText("transferImagesCompleteDraft")}
            </button>
          </>
        )}
        <button className="detail-link" onClick={onClose}>
          {tr("cancel")}
        </button>
      </div>
    </Sheet>
  );
}
