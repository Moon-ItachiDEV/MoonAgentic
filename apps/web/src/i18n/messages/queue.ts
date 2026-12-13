import { translator } from "../text.ts";

export const messages = {
  file: ["En file · {1}", "Queued · {1}"],
  paused: ["En attente · {1}", "On hold · {1}"],
  error: ["En attente · {1} · tour échoué", "On hold · {1} · turn failed"],
  suspended: ["Mission suspendue · {1}", "Mission paused · {1}"],
  accepted: [
    "Demande de départ acceptée. La réponse de l’agent reste à venir.",
    "Send request accepted. The agent has yet to reply.",
  ],
  removed: ["Retrait confirmé", "Removal confirmed"],
  confirmed: ["Nouvel ordre confirmé par le serveur", "New order confirmed by the server"],
  coordinator: [" du coordinateur", " from the coordinator"],
  hermes: [" venu de Discord", " from Discord"],
  bot: [" du bot", " from a bot"],
  editing: ["Message {1} en file", "Queued message {1}"],
  recover: ["Texte à récupérer", "Text to recover"],
  conflict: [
    "La file ou la destination a changé. Texte actuel de la consigne",
    "The queue or recipient changed. Current message",
  ],
  review: ["Réexaminer avec mon texte", "Review with my text"],
  left: [
    "Cette consigne a quitté la file. Copie ton texte avant de fermer.",
    "This message left the queue. Copy your text before closing.",
  ],
  position: ["Position prévue", "Planned position"],
  preview: ["Ordre après confirmation", "Order after confirmation"],
  withdraw: ["Retrait après confirmation", "Removal after confirmation"],
  save: ["Enregistrer", "Save"],
  list: ["Messages en file", "Queued messages"],
  turn: ["Tour prévu {1}", "Expected turn {1}"],
  change: ["Modifier ce message", "Edit this message"],
  name: ["Modifier le message {1}{2} · {3}", "Edit message {1}{2} · {3}"],
  resume: ["En pause. Envoie pour reprendre.", "Paused. Send to resume."],
  assistant: [
    "Attend la délégation. Envoyer maintenant l’interrompt.",
    "Waits for the helper. Send now stops the helper.",
  ],
  active: [
    "Attend la fin du tour. Envoyer maintenant l’interrompt.",
    "Waits for the turn to finish. Send now interrupts it.",
  ],
  together: [
    "Part avec la première consigne, même en cas d’interruption.",
    "Goes with the first message, even if interrupted.",
  ],
  later: ["Attend son tour, même en cas d’interruption.", "Waits its turn even if interrupted."],
  blocked: [
    "Reprends la mission dans le suivi avant tout envoi.",
    "Resume in mission tracking before sending.",
  ],
  removeLabel: ["Retirer le message {1} de la file", "Remove message {1} from the queue"],
  remove: ["Retirer de la file", "Remove from queue"],
  now: ["Envoyer maintenant", "Send now"],
  start: ["Envoie ce message à l’agent", "Send this message to the agent"],
  interrupt: ["Arrête l’agent et envoie ce message", "Stop the agent and send this message"],
} as const;
export const q = translator(messages);
