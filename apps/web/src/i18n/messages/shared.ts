import { english } from "../locale.ts";
import { formatMessage } from "../text.ts";

/**
 * The sentences written by the code the app shares with its server (`packages/protocol`), which
 * always speaks French. The left side is that sentence, `{n}` standing for what it carries.
 */
export const messages = {
  waitsForYou: ["Attend ta réponse", "Waiting for your answer"],
  threadFailed: ["Fil en échec", "Thread failed"],
  threadFinished: ["Fil terminé", "Thread done"],
  prReady: ["PR #{1} prête à fusionner", "PR #{1} ready to merge"],
  openToRead: ["Ouvre l’application pour consulter l’alerte.", "Open the app to read the alert."],
  gone: ["La tâche à attendre n'est plus en cours.", "The task to wait for is no longer active."],
  repeated: [
    "Une tâche ne peut pas attendre une tâche répétée.",
    "A task can’t wait for a repeated task.",
  ],
  circle: [
    "Deux tâches ne peuvent pas s'attendre l'une l'autre.",
    "Two tasks can’t wait for each other.",
  ],
  missingLink: [
    "Un maillon de la chaîne n’est plus disponible.",
    "A link in the chain is no longer available.",
  ],
  tooManyExamples: [
    "Les exemples dépassent 32 000 caractères une fois enregistrés.",
    "The examples exceed 32,000 characters once saved.",
  ],
  invalidExamples: [
    "Attendu de 1 à 50 exemples JSON, avec version, input, mock (outil, retour) et expected. Utilise des valeurs simples et fictives, sans adresse, commande ni secret.",
    "Expected 1 to 50 JSON examples, with version, input, mock (outil, retour) and expected. Use simple, fictitious values, with no address, command or secret.",
  ],
  brokenExamples: [
    "Corrige les balises moonagentic-examples en double ou incomplètes dans le brouillon.",
    "Fix the duplicate or incomplete moonagentic-examples tags in the draft.",
  ],
  noContract: ["Aucun contrat interprétable", "No readable contract"],
  missingTool: ["Outil simulé manquant · {1}", "Missing simulated tool · {1}"],
  missingInputs: ["Entrées manquantes · {1}", "Missing inputs · {1}"],
  missingValue: [
    "Valeur simulée absente ou complexe · {1}",
    "Simulated value missing or complex · {1}",
  ],
  inherited: ["Réglage hérité", "Inherited setting"],
  keptLocal: ["{1} · valeur locale conservée", "{1} · local value kept"],
  chooseHere: ["{1} · agent ou modèle à renseigner ici", "{1} · agent or model to choose here"],
  checkByHand: ["{1} · vérifier AGENTS.md manuellement", "{1} · check AGENTS.md by hand"],
} as const satisfies Record<string, readonly [string, string]>;

/** Finds a French sentence among pairs of messages, and says it in English with what it carries. */
export function sayer(
  pairs: Record<string, readonly [string, string]>,
  field: (carried: string) => string = (carried) => carried,
): (text: string) => string {
  const patterns = Object.values(pairs).map(([fr, en]) => {
    const parts = fr.split(/\{\d+\}/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return [new RegExp(`^${parts.join("(.*)")}$`, "s"), en] as const;
  });
  return (text) => {
    for (const [pattern, en] of patterns) {
      const found = pattern.exec(text);
      if (found) return formatMessage(en, found.slice(1).map(field));
    }
    return text;
  };
}

const shared = sayer(messages);
/** A sentence of the shared code in the language of the interface; any other text as it is. */
export const said = (text: string): string => (english() ? shared(text) : text);
