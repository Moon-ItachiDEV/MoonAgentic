import { translator } from "../text.ts";

export const messages = {
  of: ["{1} sur {2}", "{1} of {2}"],
  storageUnavailableTemplateNotSaved: [
    "Stockage indisponible. Le modèle n’a pas été enregistré.",
    "Storage unavailable. The template was not saved.",
  ],
  templateSavedDevice: [
    "Modèle {1} enregistré sur cet appareil.",
    "Template {1} saved on this device.",
  ],
  chooseStartFuture: ["Choisis un départ à venir.", "Choose a start in the future."],
  creationRefused: ["Création refusée.", "Creation refused."],
  procedurePreview: ["Aperçu de la procédure", "Procedure preview"],
  projectUnavailable: ["Projet indisponible", "Project unavailable"],
  accessConfirmationApprovePausedStep: [
    "Accès avec confirmation. Pour valider une étape en pause, reprends-la depuis son menu. Elle attendra aussi la fin de sa dépendance.",
    "Access with confirmation. To approve a paused step, resume it from its menu. It will also wait for its dependency to finish.",
  ],
  step: ["Étape {1} · {2} {3}", "Step {1} · {2} {3}"],
  start: ["Au départ", "At the start"],
  after: ["Après {1}", "After {1}"],
  manualPause: ["· Pause manuelle", "· Manual pause"],
  coordinatorsChoice: ["Choix du coordinateur", "Coordinator’s choice"],
  createTasks: ["Créer les {1} tâches", "Create the {1} tasks"],
  checkStartAgentsProjectBefore: [
    "Vérifie le départ, les agents et le projet avant de créer le plan.",
    "Check the start, the agents and the project before creating the plan.",
  ],
  templateDevice: ["Modèle sur cet appareil", "Template on this device"],
  location: ["Emplacement", "Location"],
  template: ["Modèle {1} · {2}", "Template {1} · {2}"],
  steps: ["{1} étapes", "{1} steps"],
  free: ["Libre", "Free"],
  onlyPresetTitlesLinksPauses: [
    "Seuls les intitulés prédéfinis, les liens et les pauses sont conservés. Les paramètres et les agents sont propres à ce lancement.",
    "Only the preset titles, links and pauses are kept. Settings and agents belong to this launch.",
  ],
  standardRelease: ["Livraison type", "Standard release"],
  launchSettings: ["Paramètres du lancement", "Launch settings"],
  destinationProject: ["Projet destinataire", "Destination project"],
  chooseProject: ["Choisir un projet", "Choose a project"],
  changingProjectClearsLaunchSettings: [
    "Un changement de projet efface les paramètres du lancement.",
    "Changing the project clears the launch settings.",
  ],
  openProjectChooseCoordinatorUse: [
    "Ouvre un projet et choisis son coordinateur pour utiliser une procédure.",
    "Open a project and choose its coordinator to use a procedure.",
  ],
  startDevice: ["Départ sur cet appareil", "Start on this device"],
  sharedGoal: ["Objectif commun", "Shared goal"],
  evidenceProvideEachStepOptional: [
    "Preuve à fournir à chaque étape (facultatif)",
    "Evidence to provide at each step (optional)",
  ],
  step2: ["Étape {1}", "Step {1}"],
  trigger: ["Déclenchement", "Trigger"],
  afterStep: ["Après l’étape {1}", "After step {1}"],
  agentCharge: ["Agent responsable", "Agent in charge"],
  pauseBeforeStep: ["Pause avant l’étape {1}", "Pause before step {1}"],
  addStep: ["Ajouter une étape", "Add a step"],
  removeLastOne: ["Retirer la dernière", "Remove the last one"],
  template2: ["{1} le modèle {2}", "{1} template {2}"],
  replace: ["Remplacer", "Replace"],
  save: ["Enregistrer", "Save"],
  openPreviewChooseProjectStart: [
    "Pour ouvrir l’aperçu, choisis un projet, un départ à venir et un objectif.",
    "To open the preview, choose a project, a start in the future and a goal.",
  ],
  previewProcedure: ["Prévisualiser la procédure", "Preview the procedure"],
  requestedEvidence: ["Preuve demandée · {1}", "Requested evidence · {1}"],
  actionScope: [
    "Définir le périmètre et les critères de réussite",
    "Define the scope and the success criteria",
  ],
  actionRisks: [
    "Vérifier les prérequis et lister les risques",
    "Check the prerequisites and list the risks",
  ],
  actionChanges: ["Préparer les changements dans le projet", "Prepare the changes in the project"],
  actionTests: [
    "Exécuter les tests et joindre leurs résultats",
    "Run the tests and attach their results",
  ],
  actionReview: [
    "Relire les changements et signaler les blocages",
    "Review the changes and report what blocks",
  ],
  actionNotes: [
    "Préparer les notes de livraison et le retour arrière",
    "Prepare the release notes and the rollback",
  ],
  actionDecision: [
    "Vérifier les preuves et proposer une décision de livraison",
    "Check the evidence and propose a release decision",
  ],
  actionSpeed: ["Comparer les performances avant et après", "Compare performance before and after"],
  actionDocs: ["Mettre à jour la documentation", "Update the documentation"],
  actionMobile: [
    "Contrôler l’accessibilité et le parcours mobile",
    "Check accessibility and the mobile flow",
  ],
} as const;
export const proceduresText = translator(messages);
