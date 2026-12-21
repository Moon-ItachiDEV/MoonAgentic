import { translator } from "../text.ts";

export const messages = {
  title: ["Vérifier la passation", "Review handoff"],
  agent: ["Agent", "Agent"],
  model: ["Modèle", "Model"],
  mode: ["Mode plan", "Plan mode"],
  effort: ["Effort", "Effort"],
  done: ["Terminé", "Done"],
  defaultModel: ["Modèle par défaut", "Default model"],
  noCommands: ["Commandes non annoncées", "Commands not announced"],
  noReceipt: [
    "Aucune confirmation. Vérifie le fil avant de réessayer.",
    "No confirmation received. Check the thread before trying again.",
  ],
  planOn: ["Mode plan actif → maintien obligatoire.", "Plan mode active → must remain enabled."],
  planOff: ["Mode plan inactif → inactif.", "Plan mode inactive → inactive."],
  planUnverified: [
    " Prise en charge à vérifier. En cas de refus, la passation s’arrête.",
    " Support must be verified. If refused, the handoff stops.",
  ],
  effortLine: ["Effort {1} → {2}.", "Effort {1} → {2}."],
  effortUnknown: ["non indiqué", "not specified"],
  effortDefault: ["valeur de l’agent", "agent default"],
  effortDropped: [
    " L’ancien niveau ne figure pas dans les choix connus. Il ne sera pas imposé.",
    " The previous level is not among the known options. It will not be forced.",
  ],
  toolsLine: [
    "Outils déclarés · {1} → {2}. Les outils internes du fournisseur peuvent varier.",
    "Declared tools · {1} → {2}. Provider built-in tools may vary.",
  ],
  mcpLine: [
    "Connexions MCP du projet · {1}. Accès du fil conservé · {2}.",
    "Project MCP connections · {1}. Thread access kept · {2}.",
  ],
  none: ["aucune", "none"],
  crossAgent: [
    "La nouvelle session peut accéder au dossier du fil. Au prochain message, l’agent pourra recevoir l’historique récent ou les échanges depuis son dernier passage, les références aux pièces jointes et la mémoire applicable.",
    "The new session can access the thread folder. On the next message, the agent may receive recent history or exchanges since its last turn, attachment references, and applicable memory.",
  ],
  sameAgent: [
    "Même agent. Le contexte de la discussion reste accessible au modèle choisi, qui peut utiliser un autre fournisseur.",
    "Same agent. The conversation context stays accessible to the chosen model, which may use another provider.",
  ],
  noMessageSent: [
    " Aucun message n’est envoyé par cette vérification.",
    " No message is sent by this check.",
  ],
  changedAfter: ["Le fil a changé depuis la vérification", "The thread changed since the check"],
  toCheck: ["À vérifier · {1}", "Needs review · {1}"],
  liveSession: ["Session observée", "Observed session"],
  savedValues: [
    "Valeurs enregistrées, session non confirmée",
    "Saved values, session not confirmed",
  ],
  planStateOn: ["Mode plan actif", "Plan mode active"],
  planStateOff: ["Mode plan inactif", "Plan mode inactive"],
  noSettings: ["Aucun réglage annoncé", "No settings reported"],
  alreadyChanged: [
    "Le fil a déjà changé. Vérifie les valeurs avant tout envoi.",
    "The thread already changed. Check the values before sending.",
  ],
  noChangeSaved: ["Aucun changement enregistré.", "No changes saved."],
  checking: ["Vérification de la session et des réglages…", "Checking session and settings…"],
  blocked: [
    "Attends la fin du travail et des messages en attente.",
    "Wait for current work and queued messages to finish.",
  ],
  unavailable: ["Cet agent est indisponible.", "This agent is unavailable."],
  consent: [
    "J’autorise la transmission de cet historique à {1}.",
    "I allow sharing this history with {1}.",
  ],
  cancel: ["Annuler", "Cancel"],
  retry: ["Reprendre la vérification", "Retry check"],
  apply: ["Appliquer et vérifier", "Apply and verify"],
  back: ["Revenir au fil", "Back to thread"],
} as const satisfies Record<string, readonly [string, string]>;

export const handoffText = translator(messages);
