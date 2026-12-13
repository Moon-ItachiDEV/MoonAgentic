import { useState, useRef } from "react";
import type { AgentInfo, FirstRunResult, Project } from "@moonagentic/protocol";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { Workshop } from "./Workshop.tsx";

const checks = [
  ["folder", "Dossier du projet", "Vérifier que le dossier existe encore."],
  ["access", "Droits du projet", "Estimer la lecture et l’écriture sans modifier le dossier."],
  ["agent", "Agent disponible", "Chercher le programme sans l’exécuter."],
  ["session", "Session de l’agent", "Ouvrir une session de test sans envoyer de message."],
] as const;
type Step = (typeof checks)[number][0];
const explanations: Record<FirstRunResult | "offline", string> = {
  ok: "Vérifié",
  "no-project": "Choisis un projet accessible ou ajoute un dossier.",
  missing: "Dossier introuvable. Rebranche le disque ou ouvre le dossier à sa nouvelle adresse.",
  "not-directory": "Cette cible est un fichier. Ajoute le dossier qui le contient.",
  unreadable:
    "Accès refusé ou disparu. Vérifie le dossier et les droits de lecture du compte qui lance MoonAgentic.",
  "read-only": "Lecture seule. Choisis un dossier modifiable pour pouvoir y travailler.",
  "no-agent": "Choisis un agent dans la liste ou ajoute-le dans Connexions.",
  unavailable: "Programme introuvable. Vérifie le chemin de l’agent dans Connexions.",
  "sign-in": "Identifie-toi avec l’outil de l’agent, puis reteste la session.",
  "session-failed": "L’agent n’a pas ouvert de session. Vérifie sa configuration dans Connexions.",
  consent: "Confirme le lancement pour tester la session.",
  offline:
    "Le serveur n’a pas répondu ou le projet n’est plus accessible. Vérifie la connexion et les accès.",
};
type Results = Partial<Record<Step, FirstRunResult | "offline">>;
export function safeSummary(results: Results) {
  return [
    "MoonAgentic · diagnostic de démarrage",
    ...checks.map(([id, label]) => {
      const code = results[id];
      return (
        label +
        " · " +
        (code && Object.hasOwn(explanations, code) ? explanations[code] : "Non vérifié")
      );
    }),
  ].join("\n");
}
interface Props {
  projects: Project[];
  agents: AgentInfo[];
  onClose: () => void;
  onAgents: () => void;
  onNewProject: () => void;
}

function Setup({ projects, agents, onAgents, onNewProject }: Props) {
  const [chosenProject, pickProject] = useState(projects.find((p) => !p.locked)?.id);
  const [chosenAgent, pickAgent] = useState(agents.find((a) => a.available)?.id ?? agents[0]?.id);
  const [results, set] = useState<Results>({});
  const [busy, working] = useState<Step>();
  const [confirm, approve] = useState(false);
  const [copied, mark] = useState("");
  const lock = useRef(false);
  const project = projects.find((p) => !p.locked && p.id === chosenProject);
  const agent = agents.find((a) => a.id === chosenAgent);
  const reset = (kind: "project" | "agent") => {
    mark("");
    approve(false);
    set((r) =>
      kind === "project"
        ? { agent: r.agent, session: r.session }
        : { folder: r.folder, access: r.access },
    );
  };
  const run = async (step: Step) => {
    if (lock.current) return;
    if (step === "session" && !confirm) {
      approve(true);
      return;
    }
    lock.current = true;
    working(step);
    mark("");
    approve(false);
    try {
      const { result } = await connection.ask({
        type: "first.check",
        step,
        requestId: newId(),
        ...(step === "folder" || step === "access"
          ? { projectId: project?.id }
          : { agentId: agent?.id }),
        ...(step === "session" ? { confirmSession: true } : {}),
      });
      set((r) => ({ ...r, [step]: result }));
    } catch {
      set((r) => ({ ...r, [step]: "offline" }));
    } finally {
      lock.current = false;
      working(undefined);
    }
  };
  const current: Results = {
    ...results,
    ...(project ? {} : { folder: "no-project", access: "no-project" }),
    ...(agent ? {} : { agent: "no-agent", session: "no-agent" }),
  };
  const summary = safeSummary(current);
  return (
    <>
      <section className="detail-card">
        <h4>Configurer un projet réel</h4>
        <label>
          Projet à vérifier
          <select
            disabled={!!busy}
            value={project?.id ?? ""}
            onChange={(e) => {
              pickProject(e.target.value);
              reset("project");
            }}
          >
            <option value="">Choisir un projet</option>
            {projects
              .filter((p) => !p.locked)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Agent à vérifier
          <select
            disabled={!!busy}
            value={agent?.id ?? ""}
            onChange={(e) => {
              pickAgent(e.target.value);
              reset("agent");
            }}
          >
            <option value="">Choisir un agent</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.available ? "" : " · indisponible"}
              </option>
            ))}
          </select>
        </label>
        <div className="detail-actions">
          <button className="b2 soft press" disabled={!!busy} onClick={onNewProject}>
            Ajouter un dossier
          </button>
          <button className="b2 soft press" disabled={!!busy} onClick={onAgents}>
            Ouvrir Connexions
          </button>
        </div>
      </section>
      {checks.map(([id, label, why]) => {
        const code = current[id];
        return (
          <section className="detail-card" key={id} aria-label={label}>
            <h4>{label}</h4>
            <small>{why}</small>
            <p role="status">
              {busy === id ? "Vérification en cours…" : code ? explanations[code] : "Non vérifié"}
            </p>
            {id === "session" && confirm ? (
              <div>
                <p>
                  MoonAgentic va lancer {agent?.name} dans un dossier temporaire vide. Ce programme
                  peut contacter son fournisseur et actualiser la liste de modèles. Aucun projet ni
                  message ne lui est transmis.
                </p>
                <div className="detail-actions">
                  <button className="b2 soft press" onClick={() => approve(false)}>
                    Annuler
                  </button>
                  <button
                    className="b2 ink press"
                    disabled={!agent || !!busy}
                    onClick={() => void run("session")}
                  >
                    Lancer le test de session
                  </button>
                </div>
              </div>
            ) : (
              <button
                className="b2 soft press"
                disabled={!!busy || (id === "folder" || id === "access" ? !project : !agent)}
                onClick={() => void run(id)}
              >
                {code ? "Revérifier" : "Vérifier"} · {label}
              </button>
            )}
          </section>
        );
      })}
      <section className="detail-card">
        <h4>Diagnostic à partager</h4>
        <small>
          Uniquement les résultats de ces quatre étapes. Aucune adresse, commande, erreur brute ou
          identité.
        </small>
        <pre className="practice-code">{summary}</pre>
        <button
          className="b2 soft press"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(summary);
              mark("Diagnostic copié.");
            } catch {
              mark("Sélectionne le diagnostic pour le copier manuellement.");
            }
          }}
        >
          Copier le diagnostic
        </button>
        <p role="status">{copied}</p>
      </section>
    </>
  );
}

export function GettingStarted(props: Props) {
  const [checking, show] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  return (
    <Sheet open tall onClose={props.onClose} title="Premiers pas">
      <div className="detail-page" ref={page}>
        <div className="detail-actions" role="group" aria-label="Parcours">
          <button
            className={checking ? "b2 soft press" : "b2 ink press"}
            aria-pressed={!checking}
            onClick={() => show(false)}
          >
            Démo sans compte
          </button>
          <button
            className={checking ? "b2 ink press" : "b2 soft press"}
            aria-pressed={checking}
            onClick={() => show(true)}
          >
            Vérifier la configuration
          </button>
        </div>
        <div hidden={checking}>
          <div className="practice-stack">
            <Workshop />
          </div>
        </div>
        <div hidden={!checking}>
          <div className="practice-stack">
            <Setup {...props} />
          </div>
        </div>
        {checking && (
          <button
            className="b2 ink press"
            onClick={() => {
              show(false);
              page.current?.scrollTo(0, 0);
            }}
          >
            Essayer la mission de démo
          </button>
        )}
      </div>
    </Sheet>
  );
}
