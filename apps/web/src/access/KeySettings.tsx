import { ActionResult } from "./ActionResult.tsx";
import { useState } from "react";
import { PrefSection, PrefRow } from "../v2/Pref.tsx";
import {
  choices,
  commands,
  conflicts,
  formatKey,
  type Keymap,
  names,
  none,
  original,
  saveKeys,
  useKeymap,
} from "./keys.ts";

export function KeySettings() {
  const saved = useKeymap();
  const [draft, set] = useState<Keymap>();
  const [message, tell] = useState("");
  const next = draft ?? saved;
  const duplicates = conflicts(next);
  const edit = (map: Keymap) => {
    set(map);
    tell("");
  };
  return (
    <PrefSection
      title="Clavier et raccourcis"
      text="Sur cet appareil, les raccourcis personnalisés restent inactifs dans les champs de saisie et les panneaux ouverts."
    >
      <details className="key-map">
        <summary>Commandes par écran</summary>
        <p>
          Dans un panneau, utilise Tab et Maj + Tab pour passer d’une commande à l’autre. Échap
          revient au niveau précédent.
        </p>
        <p>
          Recherche et listes de modèles · flèches verticales pour choisir, Entrée pour ouvrir. Une
          étoile reste une commande distincte.
        </p>
        <p>
          Agenda · flèches pour changer de jour. Début et Fin rejoignent les limites de la semaine.
        </p>
        <p>
          Saisie · la recherche d’origine fonctionne aussi dans le compositeur. Les deux raccourcis
          d’origine de recherche et de verrouillage peuvent déjà servir au navigateur. Désactive-les
          ou réattribue-les en cas de conflit, notamment avec un lecteur d’écran.
        </p>
      </details>
      {names.map((name) => (
        <PrefRow key={name} title={commands[name]} className="shortcut-line">
          <select
            className="display-choice"
            aria-label={commands[name]}
            aria-invalid={duplicates.includes(name) || undefined}
            value={next[name]}
            onChange={(e) => edit({ ...next, [name]: e.target.value })}
          >
            <option value="">Aucun</option>
            {original[name] && <option value={original[name]}>{formatKey(original[name])}</option>}
            {choices.map((chord) => (
              <option value={chord} key={chord}>
                {formatKey(chord)}
                {names.some((n) => n !== name && next[n] === chord) ? " · utilisé" : ""}
              </option>
            ))}
          </select>
        </PrefRow>
      ))}
      {duplicates.length > 0 && (
        <div className="display-status" role="alert">
          Raccourci en conflit · {duplicates.map((name) => commands[name]).join(" / ")}. Chaque
          action doit avoir sa propre combinaison.
        </div>
      )}
      <div className="display-actions detail-actions">
        <button className="b2 soft press" onClick={() => edit(none)}>
          Tout désactiver
        </button>
        <button className="b2 soft press" onClick={() => edit(original)}>
          Raccourcis d’origine
        </button>
        <button
          className="b2 ink press"
          disabled={!draft || duplicates.length > 0}
          onClick={() => {
            const kept = saveKeys(next);
            set(undefined);
            tell(
              kept
                ? "Raccourcis enregistrés sur cet appareil."
                : "Stockage indisponible. Ce choix vaut pour cette fenêtre.",
            );
          }}
        >
          Enregistrer les raccourcis
        </button>
      </div>
      <ActionResult message={message} />
    </PrefSection>
  );
}
