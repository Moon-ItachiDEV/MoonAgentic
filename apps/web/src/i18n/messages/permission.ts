import { translator } from "../text.ts";

export const messages = {
  forwarded: [
    "Réponse transmise à l’agent. L’exécution reste à vérifier.",
    "Response forwarded to the agent. Check the result to confirm execution.",
  ],
  later: ["Plus tard", "Later"],
  changed: [
    "Cette demande a changé ou a déjà reçu une réponse.",
    "This request changed or has already been answered.",
  ],
  projectMissing: ["Projet indisponible", "Project unavailable"],
  unknownAgent: ["Agent inconnu", "Unknown agent"],
  of: ["{1} sur {2}", "{1} of {2}"],
  reopen: ["Rouvrir la demande : {1}", "Reopen request · {1}"],
  overToYou: ["À toi", "Your turn"],
  progress: ["{1}question {2} sur {3}", "{1}question {2} of {3}"],
  recommended: ["Recommandé", "Recommended"],
  request: ["Demande d'un agent : {1}", "Agent request · {1}"],
  openThread: ["Ouvrir ce fil", "Open this thread"],
  previous: ["Demande précédente", "Previous request"],
  next: ["Demande suivante", "Next request"],
  scope: ["Portée des choix", "Scope of each choice"],
  receipt: [
    "Une réponse règle cette demande. Seul le résultat de l’action confirme son exécution.",
    "Only the result of the action confirms that it ran.",
  ],
  back: ["Retour sans répondre", "Back without answering"],
  preview: ["Pas d'aperçu", "No preview"],
  select: ["Choisir", "Choose"],
  yourAnswer: ["Ta réponse", "Your answer"],
  explain: ["Refuser, et dire quoi faire à la place…", "Decline and explain what to do instead…"],
  typeAnswer: ["Écris ta réponse…", "Type your answer…"],
  other: ["Autre chose…", "Something else…"],
  multiple: ["Plusieurs choix", "Multiple choices"],
  confirm: ["Valider", "Confirm"],
  justOnce: ["Autorisé cette fois seulement", "Allowed once only"],
  always: [
    "Autorisé sans redemander pour ce genre d'action",
    "Allowed for this kind of action without asking again",
  ],
  denied: [
    "L'agent ne le fait pas et continue autrement",
    "The agent skips the action and continues another way",
  ],
  deniedAlways: ["Refusé à chaque fois, sans redemander", "Always denied without asking again"],
  threadDuration: [
    "Ce fil uniquement · autoriser cette action et les actions similaires jusqu’à la fin du fil ou au redémarrage de l’hôte.",
    "This thread only · Allow this action and similar ones until the thread ends or the host restarts.",
  ],
  onceDuration: [
    "Une seule fois · l’action demandée peut démarrer. Aucune règle créée.",
    "Once only · The requested action can start. No rule is created.",
  ],
  refuseDuration: [
    "Une seule fois · l’action demandée est refusée. Les prochaines demandes restent possibles.",
    "Once only · The requested action is denied. Future requests remain possible.",
  ],
  alwaysDuration: [
    "Autorisation durable de l’agent · les prochaines actions similaires peuvent passer sans confirmation. Durée exacte inconnue.",
    "Persistent agent permission · Similar actions may proceed without confirmation. Exact duration unknown.",
  ],
  alwaysRefuseDuration: [
    "Refus durable de l’agent · de futures actions similaires peuvent être bloquées sans nouvelle demande. Durée exacte inconnue.",
    "Persistent agent denial · Similar actions may be blocked without asking. Exact duration unknown.",
  ],
  allowOnce: ["Autoriser cette fois", "Allow once"],
  allowAlways: ["Toujours autoriser", "Always allow"],
  refuseAlways: ["Toujours refuser", "Always decline"],
  allowThread: ["Autoriser pour ce fil", "Allow for this thread"],
} as const satisfies Record<string, readonly [string, string]>;
export const permissionText = translator(messages);
