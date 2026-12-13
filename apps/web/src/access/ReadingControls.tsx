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
    announce(
      persisted
        ? undo
          ? "Affichage précédent rétabli."
          : "Affichage enregistré sur cet appareil."
        : "Stockage indisponible. Ce choix vaut pour cette fenêtre.",
    );
  };
  return (
    <PrefSection
      title="Confort de lecture"
      text="Ajuste l’interface de cet appareil. La carte montre le résultat avant application."
    >
      <PrefRow title="Taille du texte">
        <select
          className="display-choice"
          aria-label="Taille du texte"
          value={next.scale}
          onChange={(e) => change({ scale: Number(e.target.value) as Display["scale"] })}
        >
          {scales.map((size) => (
            <option key={size} value={size}>
              {size} %
            </option>
          ))}
        </select>
      </PrefRow>
      <PrefRow title="Espacement">
        <select
          className="display-choice"
          aria-label="Espacement"
          value={next.density}
          onChange={(e) => change({ density: e.target.value as Display["density"] })}
        >
          <option value="compact">Compact</option>
          <option value="normal">Standard</option>
          <option value="roomy">Aéré</option>
        </select>
      </PrefRow>
      <PrefRow title="Contraste renforcé">
        <input
          className="display-option"
          type="checkbox"
          aria-label="Contraste renforcé"
          checked={next.contrast}
          onChange={(e) => change({ contrast: e.target.checked })}
        />
      </PrefRow>
      <PrefRow
        title="Réduire les animations"
        text="Le choix de ton système reste prioritaire s’il réduit déjà les animations."
      >
        <input
          className="display-option"
          type="checkbox"
          aria-label="Réduire les animations"
          checked={next.motion === "reduce"}
          onChange={(e) => change({ motion: e.target.checked ? "reduce" : "system" })}
        />
      </PrefRow>
      <div
        className="reading-demo"
        {...displayData(next)}
        role="group"
        aria-label="Aperçu de l’affichage"
      >
        <div className="detail-card">
          <strong>Aperçu · {next.scale} %</strong>
          <p>
            Ton agent a terminé la vérification des fichiers du projet. Tu peux reprendre la
            discussion.
          </p>
          <button className="b2 soft press" onClick={() => edit(undefined)}>
            Annuler l’aperçu
          </button>
        </div>
      </div>
      <div className="display-actions detail-actions">
        <button className="b2 soft press" onClick={() => edit(defaults)}>
          Valeurs par défaut
        </button>
        {previous && (
          <button className="b2 soft press" onClick={() => save(previous, true)}>
            Rétablir l’affichage précédent
          </button>
        )}
        <button className="b2 ink press" disabled={!draft} onClick={() => save(next)}>
          Appliquer l’affichage
        </button>
      </div>
      {message && (
        <div className="display-status" role="status">
          {message}
        </div>
      )}
    </PrefSection>
  );
}
