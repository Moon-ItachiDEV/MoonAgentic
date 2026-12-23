import { region } from "../i18n/locale.ts";
import { studioText, studioCount } from "../i18n/messages/studio.ts";
import { tr } from "../i18n/text.ts";
import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { connection, newId } from "../connection.ts";
import {
  addPin,
  collisions,
  comparable,
  format,
  noteText,
  type Frame,
  type Rect,
  type Board,
} from "./board.ts";
import { Picture } from "./Picture.tsx";
import { differences } from "./render.ts";
interface Props {
  board: Board;
  target: Frame;
  save: (b: Board) => Promise<void>;
  busy: boolean;
  valid: () => boolean;
}
const fit = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
const labels = {
  get x() {
    return studioText("left");
  },
  get y() {
    return studioText("top");
  },
  get width() {
    return studioText("width");
  },
  get height() {
    return studioText("height");
  },
};
function bounded(area: Rect, f: Frame) {
  const x = fit(area.x, 0, f.width - 1),
    y = fit(area.y, 0, f.height - 1);
  return {
    x,
    y,
    width: fit(area.width, 1, f.width - x),
    height: fit(area.height, 1, f.height - y),
  };
}
function marker(a: Rect, f: Frame) {
  return {
    left: (a.x / f.width) * 100 + "%",
    top: (a.y / f.height) * 100 + "%",
    width: (a.width / f.width) * 100 + "%",
    height: (a.height / f.height) * 100 + "%",
  };
}
function Zone({
  target,
  area,
  edit,
  source,
  opacity,
}: {
  target: Frame;
  source?: Frame;
  opacity: number;
  area: Rect;
  edit: (r: Rect) => void;
}) {
  const start = useRef<{ x: number; y: number } | undefined>(undefined);
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: fit(((e.clientX - rect.x) * target.width) / rect.width, 0, target.width - 1),
      y: fit(((e.clientY - rect.y) * target.height) / rect.height, 0, target.height - 1),
    };
  };
  return (
    <div
      className="studio-zone"
      style={{ aspectRatio: target.width + "/" + target.height }}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        start.current = point(e);
        e.currentTarget.setPointerCapture(e.pointerId);
        edit(bounded({ ...area, ...start.current }, target));
      }}
      onPointerMove={(e) => {
        const a = start.current;
        if (!a || !e.isPrimary) return;
        const b = point(e);
        edit(
          bounded(
            {
              x: Math.min(a.x, b.x),
              y: Math.min(a.y, b.y),
              width: Math.abs(a.x - b.x) + 1,
              height: Math.abs(a.y - b.y) + 1,
            },
            target,
          ),
        );
      }}
      onPointerUp={() => {
        start.current = undefined;
      }}
      onPointerCancel={() => {
        start.current = undefined;
      }}
    >
      <Picture png={target.png} alt={studioText("targetCapture")} />
      {source && (
        <Picture png={source.png} alt={studioText("overlaidReference")} opacity={opacity} />
      )}
      <span style={marker(area, target)} />
    </div>
  );
}
function Delta({ a, b, select }: { a: Frame; b: Frame; select: (rect: Rect) => void }) {
  const [result, update] = useState<Awaited<ReturnType<typeof differences>>>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void differences(a, b).then(
      (v) => {
        if (live) update(v);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [a, b]);
  if (failed) return <p>{studioText("pixelComparisonUnavailable")}</p>;
  if (!result) return <p>{studioText("comparing")}</p>;
  const { box, count } = result;
  return box ? (
    <button className="b2 soft press" onClick={() => select(box)}>
      {studioText("annotateDifferencePixels", count.toLocaleString(region()))}
    </button>
  ) : (
    <p>{studioText("identicalPixels")}</p>
  );
}
const title = (f: Frame) => [f.name, f.version, format(f), f.digest.slice(0, 8)].join(" · ");
export function Inspect({ board, target, save, busy, valid }: Props) {
  const [id, compare] = useState("");
  const source = board.frames.find((f) => f.id === id && f.id !== target.id);
  const matches = source && comparable(target, source);
  const [opacity, fade] = useState(40);
  const [area, edit] = useState<Rect>({
    x: 0,
    y: 0,
    width: Math.floor(target.width / 4),
    height: Math.floor(target.height / 5),
  });
  const [text, setText] = useState(""),
    [prior, copy] = useState("");
  const [confirmed, confirm] = useState(false);
  const [chosen, pick] = useState(new Set<string>());
  const [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const [preview, review] = useState("");
  const problems = useMemo(() => collisions(target.text ?? []), [target]);
  const adjust = (r: Rect) => {
    edit(bounded(r, target));
    confirm(false);
  };
  // IndexedDB may still be committing the last pin when the next note is typed.
  // Only reset the exact draft we submitted, even for two identical messages.
  const revision = useRef(0);
  const change = (value: string) => {
    revision.current++;
    setText(value);
  };
  const savePin = async () => {
    const submitted = revision.current;
    setError("");
    try {
      await save(
        addPin(
          board,
          {
            id: newId(),
            frame: target.id,
            at: Date.now(),
            area,
            note: text.trim(),
            ...(prior ? { prior } : {}),
          },
          confirmed,
        ),
      );
      if (submitted !== revision.current) return;
      change("");
      copy("");
      confirm(false);
      review("");
    } catch (e) {
      setError(e instanceof Error ? e.message : studioText("couldntSave"));
    }
  };
  const selected = noteText(board, chosen, target.threadId);
  return (
    <>
      <p>{title(target)}</p>
      <small>
        {target.source} · {new Date(target.at).toLocaleString(region())} · SHA-256 {target.digest}
      </small>
      <label>
        {studioText("reference")}
        <select
          value={id}
          onChange={(e) => {
            compare(e.target.value);
            copy("");
            confirm(false);
            change("");
          }}
        >
          <option value="">{tr("noneFeminine")}</option>
          {board.frames
            .filter((f) => f.id !== target.id)
            .map((f) => (
              <option key={f.id} value={f.id}>
                {title(f)}
              </option>
            ))}
        </select>
      </label>
      {source &&
        (matches ? (
          <>
            <label>
              {studioText("referenceOpacity", opacity)}
              <input
                type="range"
                min={0}
                max={100}
                value={opacity}
                onChange={(e) => fade(Number(e.target.value))}
              />
            </label>
            <Delta
              key={id}
              a={target}
              b={source}
              select={(r) => {
                adjust(r);
                change(studioText("renderingDifference") + source.version);
              }}
            />
          </>
        ) : (
          <p>{studioText("differentStateThemeSizeEnvironment")}</p>
        ))}
      {source && (
        <details className="detail-card">
          <summary>{studioText("viewReferenceComments")}</summary>
          <Picture png={source.png} alt={studioText("originalCapture")} />
          {board.pins
            .filter((p) => p.frame === source.id)
            .map((p) => (
              <article key={p.id}>
                <p>
                  {p.note} · ({p.area.x}, {p.area.y})
                </p>
                {target.asset === source.asset && (
                  <button
                    className="b2 soft press"
                    onClick={() => {
                      copy(p.id);
                      change(p.note);
                      adjust({
                        x: (p.area.x * target.width) / source.width,
                        y: (p.area.y * target.height) / source.height,
                        width: (p.area.width * target.width) / source.width,
                        height: (p.area.height * target.height) / source.height,
                      });
                    }}
                  >
                    {studioText("suggestAreaTarget")}
                  </button>
                )}
              </article>
            ))}
        </details>
      )}
      <details className="detail-card" open={!!problems.length}>
        <summary>
          {target.text
            ? studioCount(
                "overlapsHorizontalOverflowPx",
                problems.length,
                problems.length,
                target.overflow,
              )
            : studioText("textGeometryUnavailable")}
        </summary>
        <small>{studioText("visibleTextLinesIntersectMore")}</small>
        {problems.slice(0, 80).map((pair, i) => (
          <button
            key={i}
            className="detail-link"
            onClick={() => {
              adjust(pair.area);
              change(studioText("overlap", pair.first, pair.second));
            }}
          >
            {studioText("annotate", pair.first, pair.second)}
          </button>
        ))}
        {problems.length > 80 && <small>{studioText("first80PairsShown")}</small>}
      </details>
      <p>{studioText("drawAreaTargetEnterCoordinates")}</p>
      <Zone
        target={target}
        source={matches ? source : undefined}
        opacity={opacity / 100}
        area={area}
        edit={adjust}
      />
      <div className="view-filters">
        {(Object.keys(labels) as Array<keyof Rect>).map((k) => (
          <label key={k}>
            {labels[k]}
            <input
              type="number"
              value={area[k]}
              min={k === "x" || k === "y" ? 0 : 1}
              onChange={(e) => adjust({ ...area, [k]: Number(e.target.value) })}
            />
          </label>
        ))}
      </div>
      <label>
        {studioText("comment")}
        <textarea maxLength={2000} value={text} onChange={(e) => change(e.target.value)} />
      </label>
      {prior && (
        <>
          <p>{studioText("approximatePositionOriginalCommentStays")}</p>
          <label className="check-line">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => confirm(e.target.checked)}
            />
            {studioText("iConfirmNewLocation")}
          </label>
          <button
            className="b2 soft press"
            onClick={() => {
              copy("");
              change("");
              confirm(false);
            }}
          >
            {studioText("cancelMoving")}
          </button>
        </>
      )}
      <button
        className="b2 ink press"
        disabled={!text.trim() || busy || (!!prior && !confirmed)}
        onClick={savePin}
      >
        {studioText("pinTarget")}
      </button>
      {error && <p role="alert">{error}</p>}
      <h3>{studioText("commentsCapture")}</h3>
      {board.pins
        .filter((p) => p.frame === target.id)
        .map((p) => (
          <article key={p.id} className="detail-card">
            <label className="check-line">
              <input
                type="checkbox"
                checked={chosen.has(p.id)}
                onChange={(e) => {
                  const next = new Set(chosen);
                  if (e.target.checked) next.add(p.id);
                  else next.delete(p.id);
                  pick(next);
                  review("");
                  setMessage("");
                }}
              />
              {p.note}
            </label>
            <button className="detail-link" onClick={() => adjust(p.area)}>
              {p.prior ? studioText("areaConfirmed") : studioText("viewArea")} · ({p.area.x},{" "}
              {p.area.y}) {p.area.width} × {p.area.height}
            </button>
          </article>
        ))}
      {selected && (
        <button className="b2 soft press" onClick={() => review(selected)}>
          {studioText("reviewComments", chosen.size)}
        </button>
      )}
      {preview && preview === selected && (
        <article className="detail-card">
          <p>{studioText("onlyTextWillSentAgent")}</p>
          <pre>{preview}</pre>
          <button
            className="b2 ink press"
            onClick={() => {
              if (
                !valid() ||
                !connection.send({ type: "thread.send", threadId: target.threadId, text: preview })
              ) {
                setError(studioText("connectionUnavailable"));
                return;
              }
              pick(new Set());
              review("");
              setMessage(studioText("sendingRequestedCheckThreadAnswer"));
            }}
          >
            {studioText("sendThread")}
          </button>
        </article>
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}
