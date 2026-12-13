# Cinq parcours de performance

Sur un poste au repos, installer la version de Chromium de Playwright du dépôt puis lancer les commandes à la racine. Conserver la même machine, la même alimentation et la même version du navigateur entre deux mesures.

```bash
pnpm exec playwright install chromium
pnpm build
pnpm perf
```

Chaque lancement écrit `bench-results/<date>/series.json` avec toutes les valeurs brutes, les statistiques et les conditions, puis `synthese.md`. Aucune publication automatique. Avant de partager un extrait, vérifier les caractéristiques matérielles qu’il contient. Le serveur de démo, les deux profils de navigateur et les projets temporaires sont supprimés après chaque répétition. Ils ne nécessitent ni modèle en ligne ni compte.

## Corpus v1

Une base SQLite neuve contient 240 projets dont un fil indexé de 3 000 paires question-réponse. Deux contextes Chromium indépendants, en français et sans service worker, ouvrent ce fil à 1 366 × 900 et à 390 × 844. Le second est jumelé au premier. Le profil mobile reproduit une taille et des interactions tactiles. Les deux clients partagent l’horloge de la machine. Un téléphone physique peut avoir d’autres latences.

| Parcours          | Début                     | Fin observée dans la page                        |
| ----------------- | ------------------------- | ------------------------------------------------ |
| Suggestions       | Saisie de `/rev`          | Option de revue                                  |
| Recherche globale | Saisie du marqueur unique | Résultat dans la liste                           |
| Lecture distante  | Clic sur ce résultat      | Montage de la septième question                  |
| Relais            | Entrée après le saut      | Apparition du texte envoyé chez le client jumelé |
| Projets           | Filtrage de 240 projets   | Une seule carte, Vanille                         |

L’instrumentation est installée avant le chargement de la page, uniquement pendant la mesure. L’action démarre dans la phase de capture. Un observateur du document repère l’apparition du résultat. Deux rappels `requestAnimationFrame` donnent un indicateur distinct de progression du rendu, sans garantir ce qui a été physiquement affiché. Pour le relais la réception est identifiée par l’unique message synthétique attendu. Pour la recherche et la lecture, les réponses sont associées à la requête par identifiant.

Le temps avant la demande inclut l’éventuelle temporisation de saisie. Le temps entre écriture sur la socket et arrivée de la réponse regroupe serveur et transport. Le délai ajouté artificiellement avant l’écriture est isolé. Le temps de rendu côté page va de la réception à la mutation. Les deux intervalles de l’automate encadrent la mesure, y compris son attente après apparition du texte. Les très petits écarts inter-horloges peuvent affecter ces intervalles.

La durée des tâches longues contient toute la durée des tâches recoupant la fenêtre de mesure jusqu’à la deuxième image. Pour le relais les deux clients contribuent. Les volumes (éléments, messages montés, taille HTML en octets UTF-8) sont relevés après les deux rappels sur la cible. La taille HTML mesure le document, indépendamment de la taille des données transférées.

## Comparer deux versions

Conserver le premier `series.json`. Après le changement de version et une nouvelle construction, lancer par exemple

```bash
MOON_BENCH_BASE=/chemin/vers/series.json pnpm perf
```

Le rapport identifie la révision Git quand elle est disponible, le condensat des fichiers web compilés, le système, le matériel, Node et Chromium. Une comparaison exige les mêmes conditions enregistrées, les mêmes volumes et la même attente. Toute modification du jeu ou du protocole nécessite une nouvelle version du corpus dans `metrics.ts`.

Trois séries indépendantes comprennent chacune une répétition de chauffe écartée et 21 mesures par défaut. `MOON_BENCH_N` permet de choisir de 3 à 51 répétitions. Un petit effectif sert à vérifier le fonctionnement. Le 95ᵉ centile interpolé est alors très sensible à une seule valeur. Le rapport donne aussi la médiane, l’écart absolu médian (MAD), le minimum et le maximum par série.

Le seuil de chaque parcours est la médiane des trois médianes de référence, majorée du plus grand de 10 ms, 18 % ou 4,45 fois le MAD des médianes. Un dépassement isolé invite à refaire la mesure. Un dépassement répété sur la majorité des séries invite à examiner la phase concernée, les tâches longues et les volumes. Aucune mesure ne conditionne une livraison.

## Évaluer le détecteur

```bash
MOON_BENCH_CHECK=1 pnpm perf
```

En calibration, une attente fixe de 120 ms avant émission sur les trois parcours distants fournit un profil réseau reproductible. Elle vaut 0 hors calibration. `MOON_BENCH_HOLD` la règle explicitement dans les deux modes. La durée réelle est enregistrée. Après les trois références, le test mesure 20 séries témoins à charge identique et intercale une série ralentie après les témoins 3, 10 et 17. Il y ajoute avant le départ de chaque demande 30 % de la médiane initiale du parcours correspondant. Les deux parcours locaux restent inchangés.

Le rapport vérifie que les trois injections sont repérées sur chacun des trois parcours distants et qu’au plus un témoin sur vingt dépasse un seuil, tous parcours confondus. Si les conditions dérivent en cours de campagne, conserver les résultats et reproduire l’essai sur une machine stable. Avec les paramètres par défaut la calibration effectue 572 répétitions, chauffe incluse.
