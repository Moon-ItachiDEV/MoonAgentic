import { tr } from "../i18n/text.ts";
import { ActionResult } from "./ActionResult.tsx";
import { useState, useSyncExternalStore } from "react";
import { PrefSection, PrefRow } from "../v2/Pref.tsx";
import {
  display,
  displayData,
  onDisplay,
  scales,
  setDisplay,
  defaults,
  type Display,
} from "./reading.ts";

export function ReadingControls() {
  const saved = useSyncExternalStore(onDisplay, display);
  const [draft, edit] = useState<Display>();
  const [previous, remember] = useState<Display>();
  const [message, announce] = useState("");
  const next = draft ?? saved;
  const change = (patch: Partial<Display>) => {
    edit({ ...next, ...patch });
    announce("");
  };
  const save = (value: Display, undo = false) => {
    remember(undo ? undefined : saved);
    const persisted = setDisplay(value);
    edit(undefined);
    announce(persisted ? (undo ? tr("restoredDisplay") : tr("savedDisplay")) : tr("windowOnly"));
  };
  return (
    <PrefSection title={tr("comfort")} text={tr("comfortPreview")}>
      <PrefRow title={tr("textSize")}>
        <select
          className="display-choice"
          aria-label={tr("textSize")}
          value={next.scale}
          onChange={(e) => change({ scale: Number(e.target.value) as Display["scale"] })}
        >
          {scales.map((size) => (
            <option key={size} value={size}>
              {tr("percent", size)}
            </option>
          ))}
        </select>
      </PrefRow>
      <PrefRow title={tr("spacing")}>
        <select
          className="display-choice"
          aria-label={tr("spacing")}
          value={next.density}
          onChange={(e) => change({ density: e.target.value as Display["density"] })}
        >
          <option value="compact">{tr("compact")}</option>
          <option value="normal">{tr("normal")}</option>
          <option value="roomy">{tr("roomy")}</option>
        </select>
      </PrefRow>
      <PrefRow title={tr("stronger")}>
        <input
          className="display-option"
          type="checkbox"
          aria-label={tr("stronger")}
          checked={next.contrast}
          onChange={(e) => change({ contrast: e.target.checked })}
        />
      </PrefRow>
      <PrefRow title={tr("reduceMotion")} text={tr("motionHint")}>
        <input
          className="display-option"
          type="checkbox"
          aria-label={tr("reduceMotion")}
          checked={next.motion === "reduce"}
          onChange={(e) => change({ motion: e.target.checked ? "reduce" : "system" })}
        />
      </PrefRow>
      <div
        className="reading-demo"
        {...displayData(next)}
        role="group"
        aria-label={tr("displayPreview")}
      >
        <div className="detail-card">
          <strong>
            {tr("preview")} {tr("percent", next.scale)}
          </strong>
          <p>{tr("sampleAnswer")}</p>
          <button className="b2 soft press" onClick={() => edit(undefined)}>
            {tr("cancelPreview")}
          </button>
        </div>
      </div>
      <div className="display-actions detail-actions">
        <button className="b2 soft press" onClick={() => edit(defaults)}>
          {tr("defaults")}
        </button>
        {/* Keep the former focus target in the accessibility tree. If it is
            removed as focus moves, Orca can treat the receipt as a replacement
            and suppress the actual focus announcement. */}
        <button
          className="b2 soft press"
          disabled={!previous}
          onClick={() => previous && save(previous, true)}
        >
          {tr("restoreDisplay")}
        </button>
        <button className="b2 ink press" disabled={!draft} onClick={() => save(next)}>
          {tr("applyDisplay")}
        </button>
      </div>
      <ActionResult message={message} />
    </PrefSection>
  );
}
