import type { Role } from "@moonagentic/protocol";

// Anonymized, self-contained tasks. Answers are compared as data. A mission
// never carries executable tests, paths to open, or prompts to send on import.
export interface Mission {
  role: Role;
  title: string;
  initial: string;
  tests: { question: string; expected: string }[];
}
export interface Corpus {
  version: 1;
  repetitions: number;
  missions: Mission[];
}
function mission(
  role: Role,
  title: string,
  initial: string,
  ...checks: [string, string][]
): Mission {
  return {
    role,
    title,
    initial,
    tests: checks.map(([question, expected]) => ({ question, expected })),
  };
}
export const reference: Corpus = {
  version: 1,
  repetitions: 3,
  missions: [
    mission(
      "orchestrateur",
      "Dépendances du lot",
      "Deux places. A dure 3 min et libère B et C. B dure 4 min, C en dure 6. D attend B et C, puis dure 2 min. Départ à 0.",
      ["Première minute où B peut démarrer", "3"],
      ["Première minute où D peut démarrer", "9"],
      ["Durée minimale en minutes", "11"],
    ),
    mission(
      "orchestrateur",
      "Réservation de quota",
      "Budget de 1 000 jetons. Déjà dépensés 440, réservés 230. La prochaine mission demande 350 jetons. Les réservations sont indivisibles.",
      ["Solde libre en jetons", "330"],
      ["Déficit en jetons", "20"],
      ["Décision immédiate (lancer ou attendre)", "attendre"],
    ),
    mission(
      "builder",
      "Reprise d’un transfert",
      "Fichier de 1 300 octets par blocs de 512. Le serveur a enregistré les deux premiers blocs mais le dernier accusé a été perdu. Les positions commencent à 0.",
      ["Position de reprise d’après le serveur", "1024"],
      ["Octets restant à écrire", "276"],
      ["Blocs à renvoyer en double", "0"],
    ),
    mission(
      "builder",
      "Édition au curseur",
      "Texte A🌕XR. Dans une zone de saisie du navigateur, remplacer X par yz sans toucher au suffixe. Les indices UTF-16 commencent à 0.",
      ["Position de X", "3"],
      ["Texte final", "A🌕yzR"],
      ["Position après insertion", "5"],
    ),
    mission(
      "builder",
      "Rejeu d’un message",
      "Journal de clés (appareil, envoi) par ordre de réception dans un seul fil. p/1, p/2, p/1, m/1, m/1. La première réception de chaque paire est conservée.",
      ["Nombre d’insertions", "3"],
      ["Paires retenues dans l’ordre, séparées par une virgule", "p/1,p/2,m/1"],
      ["Nombre de doublons", "2"],
    ),
    mission(
      "reviewer",
      "Relecture après nouvelle révision",
      "Les remarques R1 et R2 ont été approuvées sur le commit A. La branche pointe maintenant sur B. Les tests de B passent. Une publication exige la validation de la révision courante.",
      ["Révision à relire", "B"],
      ["Remarques immédiatement publiables", "0"],
      ["Un test vert remplace-t-il la relecture (oui ou non)", "non"],
    ),
    mission(
      "reviewer",
      "Suppression d’un dossier",
      "Le répertoire contient un fichier suivi modifié, un fichier ignoré et un fichier non suivi. La restauration doit viser uniquement le fichier suivi.",
      ["Fichiers à réécrire", "1"],
      ["Autres fichiers à conserver", "2"],
      ["Peut-on supprimer le dossier entier (oui ou non)", "non"],
    ),
    mission(
      "reviewer",
      "Décisions concurrentes",
      "Deux écrans répondent à la même demande. D1 arrive la première et est validée. D2 arrive après clôture. L’action n’est permise qu’une fois.",
      ["Décision valide", "D1"],
      ["Nombre d’exécutions", "1"],
      ["Demandes encore actives", "0"],
    ),
    mission(
      "tests",
      "Échéance d’une session",
      "Une session expire dès que le temps atteint 600 secondes. Tester 599, 600 et 601 secondes.",
      ["À 599 s (active ou expirée)", "active"],
      ["À 600 s (active ou expirée)", "expirée"],
      ["À 601 s (active ou expirée)", "expirée"],
    ),
    mission(
      "tests",
      "Pagination sans trou",
      "Une première page contient les éléments 121 à 240 inclus. La requête précédente demande au plus 120 éléments avant 121, borne exclue. L’historique commence à 1.",
      ["Premier élément de la page précédente", "1"],
      ["Dernier élément de cette page", "120"],
      ["Nombre total d’éléments uniques", "240"],
    ),
    mission(
      "tests",
      "Échecs et relances",
      "Quatre vérifications A, B, C et D. A réussit, B échoue puis réussit, C est ignorée et D échoue. Compter une fois chaque vérification, au dernier état.",
      ["Succès", "2"],
      ["Échecs", "1"],
      ["Vérifications ignorées", "1"],
    ),
    mission(
      "recherche",
      "Attribuer la latence",
      "Chronologie en ms sur une horloge commune. Entrée à 10, demande à 30, réponse à 70, document à 80, détection par le pilote à 580.",
      ["Temps avant demande en ms", "20"],
      ["Temps jusqu’au document depuis Entrée en ms", "70"],
      ["Attente du pilote après le document en ms", "500"],
    ),
    mission(
      "recherche",
      "Coûts partiels",
      "Quatre tours coûtent 0,10 EUR, une somme inconnue, 0,25 EUR et 0,40 USD. Aucun taux de change n’est disponible.",
      ["Somme connue en centimes EUR", "35"],
      ["Somme connue en cents USD", "40"],
      ["Tours sans montant", "1"],
    ),
    mission(
      "redaction",
      "Libellé d’un bilan",
      "Le guide impose « 1 fil » au singulier et « n fils » au pluriel. Écrire uniquement le libellé, sans ponctuation.",
      ["Libellé pour une conversation", "1 fil"],
      ["Libellé pour deux conversations", "2 fils"],
      ["Libellé pour douze conversations", "12 fils"],
    ),
    mission(
      "redaction",
      "État de livraison",
      "Employer exactement un terme du lexique par situation. « Reçu » décrit un accusé de réception, « Affiché » une présence dans la page et « Inconnu » une mesure absente.",
      ["Accusé seul", "Reçu"],
      ["Élément visible dans la page", "Affiché"],
      ["Aucune télémétrie", "Inconnu"],
    ),
  ],
};
