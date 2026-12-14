import { translator } from "../text.ts";
import { english } from "../locale.ts";

export const messages = {
  blank: ["Dossier vide indépendant", "Separate empty folder"],
  checkpoint: ["Fichiers juste avant le message", "Files immediately before the message"],
  head: ["Dernier commit du projet", "Latest project commit"],
  noResult: ["Cette opération n’a pas abouti.", "This operation failed."],
  missing: ["Le message de départ a disparu.", "The original message is no longer available."],
  variant: ["Variante", "Variant"],
  prompt: ["Consigne précédente", "Previous prompt"],
  response: ["Réponse précédente", "Previous reply"],
  newPrompt: ["Nouvelle consigne", "New prompt"],
  unsaved: [
    "Ce brouillon reste seulement en mémoire. Garde cette fenêtre ouverte.",
    "This draft is only in memory. Keep this window open.",
  ],
  start: [
    "Un nouveau fil, en mode supervisé. Relis le brouillon avant de l’envoyer. Aucune session ni autorisation du fil d’origine n’est reprise.",
    "A new supervised thread. Review your draft before sending it. Sessions and permissions from the original thread are left behind.",
  ],
  name: ["Nom de la variante", "Variant name"],
  base: ["Point de départ", "Starting point"],
  moved: [
    "Les fichiers correspondent au déplacement du fil.",
    "Files will reflect the state when the thread was moved.",
  ],
  snapshot: [
    "La copie isolée reprendra le point de retour de ce message. Les changements ultérieurs restent dans le fil initial.",
    "The separate copy starts at this message’s checkpoint. Later changes stay in the original thread.",
  ],
  noFiles: ["Aucun fichier du projet ne sera copié.", "No project files will be copied."],
  noEdits: [
    "Les changements locaux non validés resteront en dehors de la nouvelle branche.",
    "The new branch will exclude uncommitted local changes.",
  ],
  noSnapshot: [
    "Aucun instantané des fichiers pour ce message. Les fichiers d’origine de ce tour ne peuvent pas être reconstitués.",
    "No file snapshot exists for this message. The original files for this turn cannot be restored.",
  ],
  edit: ["Consigne à retravailler", "Prompt to revise"],
  context: ["Contexte précédent ({1} sur {2})", "Previous context ({1} of {2})"],
  choose: [
    "Jusqu’aux 20 derniers messages de la plage chargée. Seuls les textes cochés rejoindront le brouillon.",
    "Up to 20 recent messages from the loaded range. Only selected text will go into the draft.",
  ],
  attachments: ["Pièces à reprendre", "Attachments to include"],
  host: [
    "Les pièces cochées seront préparées sur l’hôte à l’ouverture du brouillon.",
    "Selected files will be prepared on the host when you open the draft.",
  ],
  preview: ["Aperçu du brouillon · {1}", "Draft preview · {1}"],
  limit: [
    "Réduis le contexte avant de créer ce brouillon. Limite de {1}.",
    "Shorten the context before creating this draft. Limit of {1}.",
  ],
  preparing: ["Préparation…", "Preparing…"],
  create: ["Créer le brouillon isolé", "Create isolated draft"],
  local: ["Brouillon local", "Local draft"],
  empty: ["Aucune réponse récente.", "No recent reply."],
  unavailable: ["Résultat indisponible.", "Result unavailable."],
  loading: ["Lecture du résultat…", "Loading result…"],
  back: ["Revenir au message d’origine", "Return to the original message"],
  noSource: ["Point de départ indisponible", "Starting point unavailable"],
  compare: ["Comparer les variantes", "Compare variants"],
  detail: [
    "Dernières réponses ou brouillons locaux. Aucun contenu n’est envoyé pendant la comparaison.",
    "Latest replies or local drafts. No content is sent during comparison.",
  ],
  folder: ["Dossier indépendant", "Separate folder"],
  current: ["Fil ouvert", "Open thread"],
  confirm: ["Confirmer la suppression", "Confirm deletion"],
  remove: ["Supprimer cette variante", "Delete this variant"],
  warning: [
    "La suppression efface le fil et son dossier isolé, y compris les changements non validés.",
    "Deleting the thread also deletes its separate folder, including uncommitted changes.",
  ],
} as const satisfies Record<string, readonly [string, string]>;
export const variantText = translator(messages);
/** This wording becomes part of a user-editable draft. Never expand it for layout testing. */
export const draftLabel = (k: "variant" | "prompt" | "response" | "newPrompt") =>
  messages[k][english() ? 1 : 0];
