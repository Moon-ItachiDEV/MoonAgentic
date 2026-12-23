import { english } from "../locale.ts";
import { sayer } from "./shared.ts";

/**
 * The labels the server writes itself, always in French: the subscription limits, the schedule of
 * a routine, and how to install an agent. The left side is what it sends.
 */
export const messages = {
  fiveHours: ["Session de 5 h", "5-hour session"],
  weekAllModels: ["Semaine, tous modèles", "Week, all models"],
  weekOf: ["Semaine, {1}", "Week, {1}"],
  week: ["Semaine", "Week"],
  shortWeek: ["semaine", "week"],
  shortWeekOf: ["semaine {1}", "{1} week"],
  windowOfDays: ["Fenêtre de {1} j", "{1}-day window"],
  windowOf: ["Fenêtre de {1}", "{1} window"],
  shortDays: ["{1} j", "{1} d"],
  extraCredits: ["Crédits en plus", "Extra credits"],
  credits: ["Crédits", "Credits"],
  creditsOff: ["Désactivés", "Off"],
  creditsOn: ["Activés", "On"],
  creditsUsed: ["{1} % utilisés", "{1}% used"],
  unlimited: ["Illimités", "Unlimited"],
  commandMissing: [
    "Commande introuvable sur cette machine : {1}",
    "Command not found on this computer: {1}",
  ],
  allow: ["Autoriser", "Allow"],
  allowThread: ["Autoriser pour ce fil", "Allow for this thread"],
  refuse: ["Refuser", "Decline"],
  otherCircuit: [
    "Les revues, sous-tâches et discussions archivées suivent un autre circuit.",
    "Reviews, subtasks and archived conversations follow another path.",
  ],
  noMainModel: [
    "Aucun modèle principal défini pour ce rôle.",
    "No main model is set for this role.",
  ],
  alreadyTried: ["Déjà essayé", "Already tried"],
  agentMissing: ["Agent non installé", "Agent not installed"],
  modelUnfit: [
    "Modèle indisponible ou incompatible avec les contraintes du fil",
    "Model unavailable or incompatible with the thread’s constraints",
  ],
  quotaSpent: ["Quota épuisé", "Quota used up"],
  noPlanMode: ["Mode plan indisponible", "Plan mode unavailable"],
  settingsToConfirm: ["Réglages à confirmer en session", "Settings to confirm in the session"],
  effortUnconfirmed: ["Effort {1} non confirmé", "Effort {1} not confirmed"],
  modeUnconfirmed: ["Mode {1} non confirmé", "Mode {1} not confirmed"],
  commandsMissing: ["Commandes non annoncées · {1}", "Commands not declared · {1}"],
  freshSession: [
    "Nouvelle session, outils et contexte à vérifier",
    "New session, tools and context to check",
  ],
  installAntigravity: [
    "Installe Antigravity CLI (commande agy), puis lance « agy » une fois pour te connecter.",
    "Install Antigravity CLI (agy command), then run “agy” once to sign in.",
  ],
  installCursor: [
    "Installe Cursor CLI (commande agent), puis lance « agent login » une fois.",
    "Install Cursor CLI (agent command), then run “agent login” once.",
  ],
  installHermes: [
    "Installe Hermes Agent avec son extension ACP, puis lance « hermes model » une fois.",
    "Install Hermes Agent with its ACP extension, then run “hermes model” once.",
  ],
} as const satisfies Record<string, readonly [string, string]>;

/** The lines of the activity page, kept by `activity-log.ts` of the server. */
export const activity = {
  threadOpened: ["Fil ouvert", "Thread opened"],
  threadResolved: ["Fil résolu", "Thread resolved"],
  threadReopened: ["Fil rouvert", "Thread reopened"],
  turnDone: ["Tour terminé", "Turn completed"],
  turnFailed: ["Tour en échec", "Turn failed"],
  turnStopped: ["Tour arrêté", "Turn stopped"],
  allowed: ["Autorisé", "Allowed"],
  refused: ["Refusé", "Declined"],
  prOpened: ["PR #{1} ouverte", "PR #{1} opened"],
  pullRequestOpened: ["Pull request ouverte", "Pull request opened"],
  prMerged: ["PR #{1} fusionnée", "PR #{1} merged"],
  prClosed: ["PR #{1} fermée sans fusion", "PR #{1} closed without merging"],
  signedIn: ["Connecté à GitHub : {1}", "Signed in to GitHub: {1}"],
  signedOut: ["Déconnecté de GitHub", "Signed out of GitHub"],
  connectionLost: ["Connexion GitHub perdue", "GitHub connection lost"],
  updated: ["Mise à jour vers v{1}", "Update to v{1}"],
  previousVersion: ["Version précédente : v{1}", "Previous version: v{1}"],
  devicePaired: ["Appareil associé : {1}", "Device paired: {1}"],
  deviceRemoved: ["Appareil retiré : {1}", "Device removed: {1}"],
} as const satisfies Record<string, readonly [string, string]>;

/** A routine's schedule, as `scheduleWords()` of the server says it. */
export const schedules = {
  hourly: ["Toutes les heures", "Every hour"],
  hourlyAt: ["Toutes les heures, à la minute {1}", "Every hour, at minute {1}"],
  hours: ["Toutes les {1} heures", "Every {1} hours"],
  eachMinute: ["Toutes les minutes", "Every minute"],
  minutes: ["Toutes les {1} minutes", "Every {1} minutes"],
  daily: ["Tous les jours", "Every day"],
  days: ["Tous les {1} jours", "Every {1} days"],
  dailyAt: ["Tous les jours à {1}", "Every day at {1}"],
  workdays: ["Les jours ouvrés à {1}", "Weekdays at {1}"],
  weekend: ["Le week-end à {1}", "Weekends at {1}"],
  weekly: ["Chaque {1} à {2}", "Every {1} at {2}"],
  monthly: ["Le {1} de chaque mois à {2}", "On day {1} of each month at {2}"],
  someDays: ["Le {1} à {2}", "On {1} at {2}"],
  once: ["Une fois, le {1} à {2}", "Once, on {1} at {2}"],
} as const satisfies Record<string, readonly [string, string]>;

const dates: Record<string, string> = {
  lundi: "Monday",
  mardi: "Tuesday",
  mercredi: "Wednesday",
  jeudi: "Thursday",
  vendredi: "Friday",
  samedi: "Saturday",
  dimanche: "Sunday",
  janvier: "January",
  février: "February",
  mars: "March",
  avril: "April",
  mai: "May",
  juin: "June",
  juillet: "July",
  août: "August",
  septembre: "September",
  octobre: "October",
  novembre: "November",
  décembre: "December",
};

const label = sayer(messages);
const line = sayer(activity);
const schedule = sayer(schedules, (field) => field.replace(/\p{L}+/gu, (w) => dates[w] ?? w));

/** A label of the server in the language of the interface; any other text as it is. */
export const serverText = (text: string) => (english() ? label(text) : text);
export const activityText = (text: string) => (english() ? line(text) : text);
export const scheduleText = (text: string) => (english() ? schedule(text) : text);
