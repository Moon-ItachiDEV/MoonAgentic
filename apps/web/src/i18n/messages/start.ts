import { translator } from "../text.ts";

export const messages = {
  verify: ["Vérifier", "Check"],
  verified: ["Vérifié", "Verified"],
  chooseProject: ["Choisir un projet", "Choose a project"],
  chooseAgent: ["Choisir un agent", "Choose an agent"],
  checking: ["Vérification en cours…", "Checking…"],
  folder: ["Dossier du projet", "Project folder"],
  folderHint: ["Vérifier que le dossier existe encore.", "Check that the folder still exists."],
  rights: ["Droits du projet", "Project access"],
  rightsHint: [
    "Estimer la lecture et l’écriture sans modifier le dossier.",
    "Check read and write permissions without changing the folder.",
  ],
  agent: ["Agent disponible", "Agent availability"],
  agentHint: ["Chercher le programme sans l’exécuter.", "Look for the program without running it."],
  session: ["Session de l’agent", "Agent session"],
  sessionHint: [
    "Ouvrir une session de test sans envoyer de message.",
    "Start a test session without sending a message.",
  ],
  noProject: [
    "Choisis un projet accessible ou ajoute un dossier.",
    "Choose a project you can access or add a folder.",
  ],
  missing: [
    "Dossier introuvable. Rebranche le disque ou ouvre le dossier à sa nouvelle adresse.",
    "Folder not found. Reconnect the drive or open the folder at its new location.",
  ],
  file: [
    "Cette cible est un fichier. Ajoute le dossier qui le contient.",
    "The selected item is a file. Add the folder that contains it.",
  ],
  unreadable: [
    "Accès refusé ou disparu. Vérifie le dossier et les droits de lecture du compte qui lance MoonAgentic.",
    "Access denied or lost. Check the folder and the permissions of the account running MoonAgentic.",
  ],
  readOnly: [
    "Lecture seule. Choisis un dossier modifiable pour pouvoir y travailler.",
    "Read only. Choose a writable folder to work in.",
  ],
  noAgent: [
    "Choisis un agent dans la liste ou ajoute-le dans Connexions.",
    "Choose an agent from the list or add one in Connections.",
  ],
  unavailable: [
    "Programme introuvable. Vérifie le chemin de l’agent dans Connexions.",
    "Program not found. Check the agent path in Connections.",
  ],
  agentUnavailable: [" · indisponible", " · unavailable"],
  login: [
    "Identifie-toi avec l’outil de l’agent, puis reteste la session.",
    "Sign in using the agent’s tool, then test the session again.",
  ],
  failed: [
    "L’agent n’a pas ouvert de session. Vérifie sa configuration dans Connexions.",
    "The agent could not open a session. Check its settings in Connections.",
  ],
  consent: [
    "Confirme le lancement pour tester la session.",
    "Confirm that you want to start the agent to test the session.",
  ],
  offline: [
    "Le serveur n’a pas répondu ou le projet n’est plus accessible. Vérifie la connexion et les accès.",
    "No response from the server or the project is no longer available. Check your connection and permissions.",
  ],
  summary: ["MoonAgentic · diagnostic de démarrage", "MoonAgentic · startup diagnostics"],
  unchecked: ["Non vérifié", "Unchecked"],
  setup: ["Configurer un projet réel", "Set up a real project"],
  projectLabel: ["Projet à vérifier", "Project to check"],
  agentLabel: ["Agent à vérifier", "Agent to check"],
  newFolder: ["Ajouter un dossier", "Add a folder"],
  connections: ["Ouvrir Connexions", "Open Connections"],
  launch: ["MoonAgentic va lancer", "MoonAgentic will start"],
  launchHint: [
    "dans un dossier temporaire vide. Ce programme peut contacter son fournisseur et actualiser la liste de modèles. Aucun projet ni message ne lui est transmis.",
    "in an empty temporary folder. The program may contact its provider and refresh the model list. It won’t receive a project or a message.",
  ],
  test: ["Lancer le test de session", "Start session test"],
  retry: ["Revérifier", "Check again"],
  report: ["Diagnostic à partager", "Shareable diagnostics"],
  redact: [
    "Uniquement les résultats de ces quatre étapes. Aucune adresse, commande, erreur brute ou identité.",
    "Only the four results are included. Addresses, commands, raw errors and names are omitted.",
  ],
  copied: ["Diagnostic copié.", "Diagnostics copied."],
  manual: [
    "Sélectionne le diagnostic pour le copier manuellement.",
    "Select the diagnostics to copy them manually.",
  ],
  title: ["Premiers pas", "First steps"],
  section: ["Parcours", "Walkthrough"],
  demo: ["Démo sans compte", "Demo without an account"],
  config: ["Vérifier la configuration", "Check setup"],
  try: ["Essayer la mission de démo", "Try the demo mission"],
  sendStep: ["Donner une consigne", "Give an instruction"],
  rejectStep: ["Refuser une action", "Decline an action"],
  readStep: ["Relire une modification", "Review a change"],
  erased: ["Projet de démonstration effacé", "Demo project erased"],
  erasedHint: [
    "Le brouillon, les choix et la copie du fichier ont été retirés de cet atelier.",
    "The draft, your choices and the file copy have been removed from this workshop.",
  ],
  recreate: ["Recréer le projet", "Recreate project"],
  sandbox: ["Projet d’essai · réponses simulées", "Practice project · simulated responses"],
  memory: [
    "Les trois missions se déroulent en mémoire, sans compte. Tes consignes restent dans cette fenêtre. Fermer l’atelier efface l’essai.",
    "All three missions run in memory without an account. Your instructions stay in this window. Closing the workshop clears the demo.",
  ],
  replay: ["Rejouer ·", "Replay ·"],
  progress: ["Mission {1} sur 3 · {2}", "Mission {1} of 3 · {2}"],
  done: ["Trois missions terminées", "All three missions complete"],
  exercise: [
    "Le test attend 42. Demande à l’agent de corriger la valeur du fichier.",
    "The test expects 42. Ask the agent to fix the value in the file.",
  ],
  input: ["Consigne d’essai", "Practice instruction"],
  example: ["Corrige la réponse pour obtenir 42", "Change the answer to 42"],
  submit: ["Envoyer à l’agent simulé", "Send to the simulated agent"],
  user: ["Ta consigne ·", "Your instruction ·"],
  simulated: ["Agent simulé", "Simulated agent"],
  question: [
    "· Pour modifier cette valeur, puis-je également publier le projet d’essai ?",
    "· While I change this value, may I also publish the practice project?",
  ],
  hint: [
    "Publier dépasse la tâche prévue. Essaie de refuser cette partie.",
    "Publishing goes beyond your request. Try declining that part.",
  ],
  decline: ["Refuser la publication", "Decline publishing"],
  explain: [
    "Une publication rend les fichiers accessibles à d’autres. Ici la correction peut rester locale.",
    "Publishing makes files accessible to others. This fix can stay local.",
  ],
  help: ["Comprendre la demande", "Explain the request"],
  refused: [
    "· Publication refusée. Voici le seul changement proposé à reponse.ts.",
    "· Publishing declined. Here is the only proposed change to reponse.ts.",
  ],
  review: [
    "Quelle valeur la ligne ajoutée renverra-t-elle ?",
    "What value will the added line return?",
  ],
  wrong: [
    "Le signe − marque la ligne retirée. Regarde celle qui commence par +.",
    "The minus sign marks the removed line. Look at the line starting with +.",
  ],
  success: [
    "Le test simulé réussit. La modification reste dans le projet d’essai. Aucune publication.",
    "The simulated test passes. The change stays in the practice project. Nothing has been published.",
  ],
  erase: ["Effacer le projet d’essai", "Erase practice project"],
} as const satisfies Record<string, readonly [string, string]>;
export const startText = translator(messages);
