import { translator } from "../text.ts";

export const messages = {
  intro: [
    "Exemples pour {1}. Seule la demande réelle détermine l’accès. Les changements de profil s’appliquent aussi aux demandes en attente.",
    "Examples for {1}. The host checks each actual request. A profile change applies to pending requests as well.",
  ],
  summary: ["Comparer les accès avant de choisir", "Compare access before choosing"],
  agent: ["l’agent", "the agent"],
  before: ["Estimation avant création du fil", "Estimate before thread creation"],
  basic: [
    "Les lectures simples sont généralement automatiques. Avec Demande d’abord, les autres actions attendent ta réponse.",
    "Simple reads are usually automatic. Ask first waits for your response to other actions.",
  ],
  automaticEdits: [
    "Éditions auto ajoute les modifications dont tous les chemins restent dans le dossier du fil. Les commandes font l’objet d’un contrôle distinct.",
    "Auto edits also permits changes when all paths stay in the thread folder. Commands have a separate check.",
  ],
  full: [
    "Accès complet permet aussi des commandes et des modifications hors projet. Le rôle, le mode plan et les règles de l’outil peuvent encore limiter l’action.",
    "Full access also allows commands and changes outside the project. The role, plan mode and tool rules may still limit the action.",
  ],
  profile: ["Profil à comparer", "Profile to compare"],
  failed: [
    "La comparaison avec l’hôte est indisponible. Les droits restent incertains.",
    "The host could not check access. Permissions remain uncertain.",
  ],
  checking: ["Vérification sur l’hôte…", "Checking with the host…"],
  changed: [
    "Les accès ont changé. Rouvre la comparaison.",
    "Access changed. Reopen the comparison.",
  ],
  plan: ["Mode plan", "Plan mode"],
  read: ["Lire README.md", "Read README.md"],
  edit: ["Modifier README.md", "Edit README.md"],
  outside: ["Modifier un fichier hors projet", "Edit a file outside the project"],
  history: ["Consulter le journal Git", "View Git history"],
  tests: ["Exécuter les tests du projet", "Run the project tests"],
  pending: ["En attente · {1}", "Pending · {1}"],
  connector: ["Outils des connecteurs", "Connector tools"],
  rule_read: [
    "Lecture simple, sous réserve du rôle.",
    "Simple read, subject to role restrictions.",
  ],
  rule_edit: [
    "Écriture dans le dossier du fil. Les éditions automatiques vérifient les chemins réels.",
    "Write in the thread folder. Auto edits checks the resolved paths.",
  ],
  rule_outside: [
    "Le profil Éditions auto se limite au dossier de travail.",
    "Auto edits is limited to the working folder.",
  ],
  rule_history: [
    "Commande de lecture reconnue, limitée pour le coordinateur.",
    "Recognized read command with restrictions for the coordinator.",
  ],
  rule_tests: [
    "Une commande peut écrire et ne relève pas des éditions automatiques.",
    "A command can write files and falls outside Auto edits.",
  ],
  rule_pending: [
    "La modification du profil réévalue immédiatement cette demande.",
    "A profile change immediately rechecks this request.",
  ],
  rule_connector: [
    "Le serveur et l’agent contrôlent chaque appel. Un outil disponible peut encore demander une autorisation.",
    "The server and the agent check each call. An available tool may still require approval.",
  ],
  rule_plan: [
    "En mode plan, seules les lectures compatibles avec le rôle passent directement.",
    "In plan mode, only reads allowed by the role pass directly.",
  ],
  rule_role: [
    "Le rôle de cette mission limite les opérations automatiques.",
    "The mission role limits automatic actions.",
  ],
  rule_granted: [
    "Un accord pour ce fil couvre déjà cet exemple.",
    "An existing grant for this thread covers this example.",
  ],
  ask: ["Confirmation", "Approval required"],
  automatic: ["Sans confirmation", "Without approval"],
  unknown: ["Incertain", "Uncertain"],
  same: ["Inchangé", "Unchanged"],
  apply: ["Appliquer {1}", "Apply {1}"],
} as const;
export const accessText = translator(messages);
