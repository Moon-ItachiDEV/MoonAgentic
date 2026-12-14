import { tr } from "../i18n/text.ts";
import { formatDuration } from "../images.ts";
import type { ImageDraft } from "../use-image-drafts.ts";
import { I } from "../v2/I.tsx";

/** The images and videos joined to the message being written, each with a way to take it off. */
export function ComposerImages(props: { drafts: ImageDraft[]; onRemove: (key: string) => void }) {
  if (!props.drafts.length) return null;
  return (
    <ul className="att" aria-label={tr("mediaAttached")}>
      {props.drafts.map((draft) => (
        <li
          key={draft.key}
          className={`th${draft.video ? " vid" : ""}${draft.image ? "" : " sending"}`}
        >
          {draft.preview ? (
            <img src={draft.preview} alt={draft.name} title={draft.name} />
          ) : draft.video ? (
            <span className="th-vbg" title={draft.name} aria-label={draft.name}>
              <I n="play" s={16} />
            </span>
          ) : null}
          {draft.video && draft.preview && draft.image && (
            <span className="th-vplay" aria-hidden>
              <I n="play" s={12} />
            </span>
          )}
          {draft.video && draft.duration !== undefined && (
            <span className="th-dur">{formatDuration(draft.duration)}</span>
          )}
          {!draft.image && (
            <span className="th-wait" role="status" aria-label={tr("uploading", draft.name)} />
          )}
          <button
            aria-label={tr("removeOne", draft.name)}
            title={tr("remove")}
            onClick={() => props.onRemove(draft.key)}
          >
            <I n="x" s={11} />
          </button>
        </li>
      ))}
    </ul>
  );
}
