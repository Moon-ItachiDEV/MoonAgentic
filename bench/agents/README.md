# Comparer des agents sur des traces locales

Dans **Réglages → Agents → Comparer les agents**, choisis **Essayer avec 15 missions**. Le lecteur fonctionne en mémoire dans cet onglet. Le calcul des empreintes nécessite HTTPS ou localhost. Une fois le panneau chargé, le lecteur peut travailler hors connexion.

L’exemple contient deux variantes fictives et trois répétitions des mêmes 15 missions de coordination, construction, relecture, tests, recherche et rédaction. Chaque mission comporte trois questions à réponse vérifiable. Les échecs et montants sont construits pour tester les calculs. Aucun abonnement n’a été utilisé.

## Lire les résultats

1. Choisis un rôle. Les lettres des variantes sont tirées au sort à chaque ouverture. Les tests comparent les réponses avant toute présentation des noms, prix ou durées.
2. Lis les résultats bruts de chaque mission, les échecs, les corrections déclarées et la dispersion entre répétitions. Tu peux enregistrer un avis par rôle avant la révélation.
3. Révèle les identités pour examiner les réponses soumises, les durées, les jetons et les prix. Cette étape fige les avis. Le rapport téléchargeable conserve les lettres, les verdicts de chaque test et les mesures sans noms de variantes, contenus des missions ni réponses. Les coûts et durées peuvent aider à reconnaître un fournisseur. Vérifie le rapport avant tout partage.
4. Limite tes conclusions aux tâches documentées de ce rôle. Trois relectures d’une même tâche ne constituent pas trois tâches indépendantes. Le lecteur ne choisit ni ne remplace un agent.

Les compteurs de réussite utilisent toutes les tentatives, y compris les refus, délais dépassés, erreurs et résultats absents. Seules les valeurs numériques connues participent aux coûts, durées et corrections. Chaque groupe donne sa couverture. Les coûts sont additionnés par devise en millionièmes d’unité. Les médianes et 95ᵉ centiles utilisent une interpolation linéaire, l’écart absolu médian (MAD) est la médiane des distances à la médiane. Les missions ont le même nombre de répétitions. Le décompte des tests donne davantage de poids aux missions qui ont davantage de questions.

## Figer ses propres missions

Télécharge les missions et adapte le JSON hors de l’application, avec des données anonymisées. Retire les noms, chemins, clés, adresses et identifiants réels. Évite les indices permettant de reconnaître une variante. **Charger mes missions** calcule l’empreinte et exige cette référence pour les prochaines traces. Conserve une copie de cette empreinte avant la collecte.

```json
{
  "version": 1,
  "repetitions": 3,
  "missions": [
    {
      "role": "tests",
      "title": "Expiration",
      "initial": "La session expire à 10 secondes.",
      "tests": [
        { "question": "État à 9 s (actif ou expiré)", "expected": "actif" },
        { "question": "État à 10 s (actif ou expiré)", "expected": "expiré" }
      ]
    }
  ]
}
```

Le format accepte de 1 à 60 missions, de 1 à 16 tests, de 1 à 10 répétitions et de 2 à 6 variantes. Les rôles disponibles sont `orchestrateur`, `builder`, `reviewer`, `tests`, `recherche` et `redaction`. La taille d’un fichier importé est limitée à 4 Mio. Un état initial peut inclure le digest d’un dépôt anonymisé, les versions d’outils et les données de départ. Pour un travail sur du code, fais vérifier le résultat par les mêmes tests dans un environnement isolé et conserve les sorties normalisées de ces tests. Le lecteur compare des données, sans exécuter de scripts importés.

La grille vierge contient une entrée par mission et répétition pour chaque variante. Remplace les noms A et B par des alias distincts. Tu peux dupliquer une variante vierge pour en ajouter une autre. Conserve les empreintes des missions, le référentiel et l’ordre des questions. L’empreinte SHA-256 de chaque mission couvre la version, le rôle, l’intitulé, l’état initial et les tests avec leur corrigé. Celle du lot couvre les empreintes ordonnées et le nombre de répétitions. L’import rejette tout désaccord ou doublon. Une empreinte garantit la cohérence avec la référence choisie. Elle ne démontre ni l’origine des mesures ni le respect du protocole par l’opérateur.

| Champ d’une tentative                 | Valeur                                                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mission`, `repeat`                   | Numéros à partir de 1, présents une seule fois par paire et par variante                                                                                            |
| `digest`                              | Référence de la mission préremplie dans la grille                                                                                                                   |
| `outcome`                             | `answered`, `timeout`, `declined`, `error` ou `missing`                                                                                                             |
| `answers`                             | Une chaîne par test dans l’ordre en cas de réponse, tableau vide sinon. Le comparateur retire les espaces extérieurs, normalise en Unicode NFC et respecte la casse |
| `durationMs`, `corrections`, `tokens` | Entiers positifs ou nuls, `null` quand la mesure manque                                                                                                             |
| `expense`                             | Par exemple `{"micros":30000,"currency":"USD"}` pour 0,03 USD, ou `null` si le prix manque                                                                          |

Un silence ou une interruption doit figurer dans la grille. Ne supprime pas le résultat pour améliorer le score. La grille de nouvelles archives porte `source: "archive"`. Conserve `"synthetic"` pour les simulations.

## Budget et accord

Aucune commande de ce module ne lance d’agent ou de fournisseur. Le dossier facultatif **Préparer un essai externe** exige un budget total positif et un accord explicite. Changer de montant ou de devise réinitialise cet accord. Le dossier répartit le plafond entre deux variantes, arrondi vers le bas, et contient les consignes sans les corrigés. Un opérateur doit encore vérifier les contenus, obtenir l’autorisation d’exécuter et appliquer une limite effective chez le fournisseur. Si la dépense ne peut pas être bornée ou que la transmission n’est pas approuvée, reste en relecture d’archives.

## Ligne de commande

À la racine du dépôt, ces commandes créent un nouveau dossier sous `bench-results/`. Le rapport et la clé d’identités sont écrits séparément. Confie uniquement le rapport à la personne chargée de la première évaluation.

```bash
pnpm agents:bench
pnpm agents:bench --freeze missions.json
pnpm agents:bench --replay traces.json
pnpm agents:bench --replay traces.json EMPREINTE_SHA256_CONSERVEE
```

Sans argument, la commande fournit le référentiel, une grille vide, les 90 traces synthétiques, les résultats et la clé d’identités. Les données de démonstration sont reproductibles. L’affectation des lettres reste aléatoire. Le test de contrôle du dépôt attend 9 et 15 échecs, 43 596 jetons par variante et 0,90 USD déclarés pour 30 tentatives sur 45 de chaque côté. Le coût des 15 autres tentatives reste inconnu.
