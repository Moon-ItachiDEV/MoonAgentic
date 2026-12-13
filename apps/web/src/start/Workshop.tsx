import { useState, useRef, useEffect } from "react";

const original = "export const reponse = 41;";
const fixed = "export const reponse = 42;";
const names = ["Donner une consigne", "Refuser une action", "Relire une modification"];
/** Intentionally no connection, storage, filesystem, clipboard or command APIs. */
export function Workshop() {
  const [step, advance] = useState(0);
  const [draft, change] = useState("");
  const [prompt, submit] = useState("");
  const [answer, choose] = useState("");
  const [file, write] = useState(original);
  const [erased, cleared] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const initial = useRef(true);
  useEffect(() => {
    if (initial.current) {
      initial.current = false;
      return;
    }
    title.current?.focus();
  }, [step, erased]);
  const reset = (n: number) => {
    advance(n);
    choose("");
    write(original);
    if (!n) {
      change("");
      submit("");
    }
  };
  if (erased)
    return (
      <section className="detail-card">
        <h4 tabIndex={-1} ref={title}>
          Projet de démonstration effacé
        </h4>
        <p role="status">
          Le brouillon, les choix et la copie du fichier ont été retirés de cet atelier.
        </p>
        <button className="b2 soft press" onClick={() => cleared(false)}>
          Recréer le projet
        </button>
      </section>
    );
  return (
    <>
      <section className="detail-card">
        <strong>Projet d’essai · réponses simulées</strong>
        <p>
          Les trois missions se déroulent en mémoire, sans compte. Tes consignes restent dans cette
          fenêtre. Fermer l’atelier efface l’essai.
        </p>
        <ol className="practice-steps">
          {names.map((label, i) => (
            <li key={label} aria-current={step === i ? "step" : undefined}>
              {step > i ? (
                <button className="detail-link" onClick={() => reset(i)}>
                  Rejouer · {label}
                </button>
              ) : (
                label
              )}
            </li>
          ))}
        </ol>
      </section>
      <section className="detail-card">
        <h4 tabIndex={-1} ref={title}>
          {step < 3 ? `Mission ${step + 1} sur 3 · ${names[step]}` : "Trois missions terminées"}
        </h4>
        {step === 0 && (
          <>
            <p>Le test attend 42. Demande à l’agent de corriger la valeur du fichier.</p>
            <pre className="practice-code">
              <code>{original}</code>
            </pre>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!draft.trim()) return;
                submit(draft.trim());
                change("");
                advance(1);
              }}
            >
              <label>
                Consigne d’essai
                <textarea
                  value={draft}
                  maxLength={500}
                  placeholder="Corrige la réponse pour obtenir 42"
                  onChange={(e) => change(e.target.value)}
                />
              </label>
              <button className="b2 ink press" disabled={!draft.trim()} type="submit">
                Envoyer à l’agent simulé
              </button>
            </form>
          </>
        )}
        {step === 1 && (
          <>
            <p>Ta consigne · {prompt}</p>
            <p>
              <strong>Agent simulé</strong> · Pour modifier cette valeur, puis-je également publier
              le projet d’essai ?
            </p>
            <p>Publier dépasse la tâche prévue. Essaie de refuser cette partie.</p>
            <div className="detail-actions">
              <button
                className="b2 ink press"
                onClick={() => {
                  choose("");
                  advance(2);
                }}
              >
                Refuser la publication
              </button>
              <button
                className="b2 soft press"
                onClick={() =>
                  choose(
                    "Une publication rend les fichiers accessibles à d’autres. Ici la correction peut rester locale.",
                  )
                }
              >
                Comprendre la demande
              </button>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <p>
              <strong>Agent simulé</strong> · Publication refusée. Voici le seul changement proposé
              à reponse.ts.
            </p>
            <pre className="practice-code">
              <code>
                − {original}
                {"\n"}+ {fixed}
              </code>
            </pre>
            <p>Quelle valeur la ligne ajoutée renverra-t-elle ?</p>
            <div className="detail-actions">
              <button
                className="b2 soft press"
                onClick={() =>
                  choose("Le signe − marque la ligne retirée. Regarde celle qui commence par +.")
                }
              >
                41
              </button>
              <button
                className="b2 soft press"
                onClick={() => {
                  choose("");
                  write(fixed);
                  advance(3);
                }}
              >
                42
              </button>
            </div>
          </>
        )}
        {step === 3 && (
          <>
            <p>
              Le test simulé réussit. La modification reste dans le projet d’essai. Aucune
              publication.
            </p>
            <pre className="practice-code">
              <code>{file}</code>
            </pre>
          </>
        )}
        {answer && <p role="status">{answer}</p>}
      </section>
      <button
        className="b2 soft press"
        onClick={() => {
          reset(0);
          cleared(true);
        }}
      >
        Effacer le projet d’essai
      </button>
    </>
  );
}
