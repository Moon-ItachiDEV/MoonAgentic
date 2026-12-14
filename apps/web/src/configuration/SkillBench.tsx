import { useState } from "react";
import {
  formatExamples,
  MAX_EXAMPLE_TEXT,
  readContract,
  skillExamples,
  readExamples,
  replaySkill,
  withExamples,
  type SkillTrial,
} from "@moonagentic/protocol/skill-contract";
import { Sheet } from "../v2/Sheet.tsx";

const demo = {
  version: 1,
  input: { nombre: 2 },
  mock: { outil: "double", retour: 4 },
  expected: { resultat: 4 },
};
const contract = { inputs: ["nombre"], tool: "double", outputs: { resultat: "mock.retour" } };

export function DraftBench(props: {
  installed: string;
  draft: string;
  setDraft: (markdown: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="b2 soft press" type="button" onClick={() => setOpen(true)}>
        Tester la skill hors ligne
      </button>
      {open && (
        <SkillBench
          onClose={() => setOpen(false)}
          trial={{
            installed: readContract(props.installed),
            candidate: readContract(props.draft),
            ...skillExamples(props.installed),
          }}
          draftExamples={skillExamples(props.draft)}
          versions="Enregistrée → brouillon"
          onAttach={(raw) => {
            props.setDraft(withExamples(props.draft, readExamples(raw)));
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

export function SkillBench(props: {
  trial: SkillTrial;
  versions: string;
  draftExamples?: ReturnType<typeof skillExamples>;
  onClose: () => void;
  onAttach?: (raw: string) => void;
  onApply?: () => void;
  busy?: boolean;
  error?: string;
}) {
  const { trial } = props;
  // An installed set remains the reference. Only a local editor may also
  // recover examples just attached to its own draft, never a remote update.
  const installed = trial.examples && formatExamples(trial.examples);
  const draft = props.draftExamples?.examples && formatExamples(props.draftExamples.examples);
  const [raw, setRaw] = useState(installed ?? (trial.invalidExamples ? "" : (draft ?? "")));
  const [accept, setAccept] = useState(false);
  const [report, setReport] = useState<ReturnType<typeof replaySkill>>();
  const [issue, setIssue] = useState("");
  const setExamples = (text: string) => {
    setRaw(text);
    setAccept(false);
    setIssue("");
    setReport(undefined);
  };
  function run() {
    try {
      setReport(replaySkill(trial, readExamples(raw)));
      setIssue("");
    } catch (e) {
      setIssue((e as Error).message);
      setReport(undefined);
    }
    setAccept(false);
  }
  const warning =
    !report || report.some((row) => row.before.status !== "pass" || row.after.status !== "pass");
  const status = (s: string) => (s === "pass" ? "Conforme" : s === "fail" ? "Écart" : "Inconnu");
  return (
    <Sheet open tall onClose={props.onClose} title="Banc d’essai de la skill" sub={props.versions}>
      <div className="detail-page">
        <p>
          Simulation locale des entrées et sorties déclarées. Aucun modèle, outil ou script lancé.
          Cet essai ne garantit ni le comportement réel ni l’innocuité des fichiers.
        </p>
        {(
          [
            ["Avant", trial.installed],
            ["Après", trial.candidate],
          ] as const
        ).map(([label, c]) => (
          <section className="detail-card" key={label}>
            <h4>{label}</h4>
            {c ? (
              <pre>{JSON.stringify(c, null, 2)}</pre>
            ) : (
              <p>Contrat absent ou ambigu · compatibilité inconnue</p>
            )}
          </section>
        ))}
        <details>
          <summary>Déclarer un contrat et des exemples</summary>
          <p>
            Dans SKILL.md, les champs de sortie peuvent référencer input.nom, mock.retour ou
            mock.retour.nom. La phrase isolée « Répondre avec la clé resultat. » reprend aussi le
            retour simulé.
          </p>
          <pre>{"~~~moonagentic-contract\n" + JSON.stringify(contract, null, 2) + "\n~~~"}</pre>
          <p>
            Les exemples viennent du bloc moonagentic-examples installé ou du fichier exemple.json
            installé lors d’une mise à jour. La proposition ne peut pas remplacer les attentes du
            test.
          </p>
        </details>
        {trial.invalidExamples && (
          <p role="alert">Exemples installés illisibles ou sensibles. Vérifie-les manuellement.</p>
        )}
        {props.draftExamples?.invalidExamples && (
          <p role="alert">
            Les exemples du brouillon sont illisibles. Vérifie le bloc moonagentic-examples.
          </p>
        )}
        {draft && draft !== installed && (
          <p>
            {raw === draft
              ? "Exemples du brouillon local."
              : "Le brouillon contient d’autres exemples."}
          </p>
        )}
        <label>
          Exemples JSON · données fictives uniquement
          <textarea
            rows={7}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            maxLength={MAX_EXAMPLE_TEXT}
            value={raw}
            onChange={(e) => setExamples(e.target.value)}
          />
        </label>
        <div className="detail-actions">
          {installed && installed !== raw && (
            <button type="button" className="b2 soft press" onClick={() => setExamples(installed)}>
              Reprendre les exemples installés
            </button>
          )}
          {draft && draft !== installed && draft !== raw && (
            <button type="button" className="b2 soft press" onClick={() => setExamples(draft)}>
              Charger les exemples du brouillon
            </button>
          )}
          {!raw && (
            <button
              type="button"
              className="b2 soft press"
              onClick={() => setExamples(JSON.stringify([demo], null, 2))}
            >
              Charger un exemple fictif
            </button>
          )}
          <button type="button" className="b2 ink press" disabled={!raw.trim()} onClick={run}>
            Simuler sans envoi
          </button>
        </div>
        {issue && <p role="alert">{issue}</p>}
        {report && (
          <>
            <h3 role="status">
              {report.filter((x) => x.breaking).length} rupture(s) sur {report.length} ·{" "}
              {report.filter((x) => x.after.status === "pass").length} conforme(s) après
            </h3>
            {report.map(({ example, before, after, breaking }, i) => (
              <article className="detail-card" key={i}>
                <h4>
                  Essai {i + 1} · v{example.version} · {example.mock.outil}
                  {breaking ? " · Incompatible" : ""}
                </h4>
                <p>
                  Entrées · {JSON.stringify(example.input)}
                  <br />
                  Retour fictif · {JSON.stringify(example.mock.retour)}
                  <br />
                  Attendu · {JSON.stringify(example.expected)}
                </p>
                <p>
                  Avant · {status(before.status)} · {before.detail}
                </p>
                <p>
                  Après · {status(after.status)} · {after.detail}
                </p>
              </article>
            ))}
            {props.onAttach && (
              <button
                type="button"
                className="b2 soft press"
                onClick={() => {
                  try {
                    props.onAttach?.(raw);
                  } catch (e) {
                    setIssue((e as Error).message);
                  }
                }}
              >
                Joindre les exemples au brouillon
              </button>
            )}
          </>
        )}
        {props.onApply && (
          <>
            <p>
              L’installation récupère de nouveau le dépôt et remplace les fichiers de la skill pour
              les agents concernés.
            </p>
            {warning && (
              <label className="check-line">
                <input
                  type="checkbox"
                  checked={accept}
                  onChange={(e) => setAccept(e.target.checked)}
                />
                J’accepte d’installer malgré les écarts ou l’absence de preuve.
              </label>
            )}
            {props.error && <p role="alert">{props.error}</p>}
            <button
              type="button"
              className="b2 ink press"
              disabled={props.busy || (!!raw.trim() && !report) || (warning && !accept)}
              onClick={props.onApply}
            >
              Installer cette révision
            </button>
          </>
        )}
        <button
          type="button"
          className="b2 soft press"
          disabled={props.busy}
          onClick={props.onClose}
        >
          Retour
        </button>
      </div>
    </Sheet>
  );
}
