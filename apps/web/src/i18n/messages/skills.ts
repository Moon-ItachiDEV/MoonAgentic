import { chooser, translator } from "../text.ts";

export const messages = {
  others: ["Autres", "Others"],
  foundPc: ["Trouvée sur le PC", "Found on the PC"],
  command: ["Commande", "Command"],
  createdApp: ["Créée dans l'app", "Created in the app"],
  agents: ["{1} agents", "{1} agents"],
  source: ["Source", "Source"],
  installed: ["Installée", "Installed"],
  comparing: ["Comparaison…", "Comparing…"],
  compareUpdateGithub: ["Comparer la mise à jour sur GitHub", "Compare the update on GitHub"],
  removeSkill: ["Retirer cette skill", "Remove this skill"],
  anthropicsSkillsSkillsShLink: [
    "anthropics/skills · lien skills.sh",
    "anthropics/skills · skills.sh link",
  ],
  readingRepository: ["Lecture du dépôt", "Reading the repository"],
  in: ["Dans {1}", "In {1}"],
  installing: ["Installation…", "Installing…"],
  install: ["Installer", "Install"],
  lookSkills: ["Chercher les skills", "Look for skills"],
  seeWhatWillRun: ["Voir ce qui va tourner", "See what will run"],
  willNotRun: ["Ne sera pas lancée", "Will not be run"],
  knownInstaller: ["Installateur connu", "Known installer"],
  thirdPartyScript: ["Script tiers", "Third-party script"],
  notKnownInstallerWillRun: [
    "Ce n'est pas un installateur connu : elle tournera avec tous les droits de cet ordinateur.",
    "This is not a known installer: it will run with full rights on this computer.",
  ],
  iKnowWhereCommandComes: [
    "Je sais d'où vient cette commande",
    "I know where this command comes from",
  ],
  run: ["Lancer", "Run"],
  answerScript: ["Réponse au script", "Answer to the script"],
  defaultChoice: ["Choix par défaut", "Default choice"],
  nothingChanged: ["Rien de modifié", "Nothing changed"],
  skillsAdded: ["Skills ajoutées", "Skills added"],
  new: ["Nouvelle", "New"],
  changedBeforeStopping: ["Modifié avant l'arrêt", "Changed before stopping"],
  otherChanges: ["Autres changements", "Other changes"],
  stopped: ["Arrêtée.", "Stopped."],
  exitCode: ["Code de sortie {1}", "Exit code {1}"],
  done: ["Terminé", "Done"],
  github: ["Depuis GitHub", "From GitHub"],
  command2: ["Par commande", "By command"],
  runCommand: ["Lancer la commande ?", "Run the command?"],
  stopped2: ["Arrêtée", "Stopped"],
  installing2: ["Installation", "Installing"],
  installSkill: ["Installer une skill", "Install a skill"],
  githubSkillsSh: ["Depuis GitHub ou skills.sh", "From GitHub or skills.sh"],
  use: ["Par usage", "By use"],
  place: ["Par endroit", "By place"],
  date: ["Par date", "By date"],
  sort: ["Ranger : {1}", "Sort: {1}"],
  sortSkills: ["Ranger les skills", "Sort skills"],
  installationStopped: ["Installation arrêtée", "Installation stopped"],
  installationFailed: ["Installation en échec", "Installation failed"],
  installationFinished: ["Installation terminée", "Installation finished"],
  startup: ["Démarrage", "Startup"],
  noSkillAdded: ["Aucune skill ajoutée", "No skill added"],
} as const;
export const skillsText = translator(messages);

/** Singular, then plural, in each language. */
export const plurals = {
  installSkills: [
    ["Installer {1} skill", "Installer {1} skills"],
    ["Install {1} skill", "Install {1} skills"],
  ],
  installed2: [
    ["{1} installée", "{1} installées"],
    ["{1} installed", "{1} installed"],
  ],
} as const;
export const skillsCount = chooser(plurals);
