# Rejouer les 94 scénarios de l’audit

Ce guide couvre les tickets 423 à 516, ouverts à partir de MoonAgentic 0.1.43. La [signature des mises à jour Windows](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/362) reste un chantier séparé.

Pour une première passe dans l’application, commencer par le brouillon partagé de [#423](#423), la reprise d’un transfert de [#435](#435), le retour Git de [#446](#446), les décisions de [#486](#486), la recherche de [#492](#492), la sauvegarde du bureau de [#506](#506) et la lecture vocale de [#515](#515).

## Préparer une comparaison

- Relever la révision avec `git rev-parse HEAD`, la plateforme, la version du navigateur, la largeur en pixels CSS ainsi que les options de langue et de lecture.
- Utiliser des profils et dépôts de test jetables. Pour les parcours à deux fenêtres, ouvrir deux onglets du même profil lorsque le stockage doit être partagé. Pour deux appareils, utiliser des profils séparés et jumeler le second. Garder les données, jetons et journaux privés hors des captures et de Git.
- Pour chaque essai, relever le résultat observé, le nombre de répétitions et le premier écart. Comparer les temps sur le même poste, avec les mêmes données et sans autres tests de charge en parallèle. Distinguer le temps de rendu, le temps réseau et le temps de décision humaine.
- Les liens de chaque scénario mènent aux tests associés. Certaines étapes demandent un contrôle manuel complémentaire, notamment sur le matériel et avec des utilisateurs.

## Exécuter les contrôles

Depuis la racine du dépôt avec Node.js 24, Git et la version de pnpm indiquée dans `package.json`, installer les dépendances puis construire le client avant les parcours navigateur.

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm e2e --maxWorkers=2
```

Pour une vérification ciblée, donner à Vitest le chemin du fichier lié. Pour un parcours navigateur, utiliser `pnpm e2e` sur le fichier correspondant. Les deux exemples suivants portent sur le carnet de projet.

```bash
pnpm exec vitest run apps/web/src/reading/notes.test.ts
pnpm e2e e2e/reading.e2e.ts -t "bookmark|notebook|private excerpt"
```

### Séries étendues

Ces commandes Bash activent les répétitions des scénarios les plus longs. Exécuter chaque série séparément. Les variables valent pour la commande qui suit.

```bash
MOON_RESTORE_SWEEP=1 MOON_VARIANTS_SWEEP=1 pnpm exec vitest run apps/server/test/git.test.ts
MOON_INTERRUPT_SWEEP=1 pnpm exec vitest run apps/server/test/coordinator.test.ts
MOON_CHECK_SEND_SWEEP=1 MOON_FORM_SWEEP=1 pnpm e2e e2e/preparation.e2e.ts
MOON_REPORT_SWEEP=1 MOON_RELAY_SWEEP=1 pnpm e2e e2e/reading.e2e.ts
```

Le test de reprise du bureau utilise une fenêtre Electron et un profil temporaire. Sur Windows et macOS, après `pnpm build`, reprendre les commandes du [workflow des installeurs](../.github/workflows/desktop.yml).

```bash
pnpm --filter @moonagentic/desktop compile
pnpm --dir apps/desktop exec node scripts/electron.ts --verify-recovery
```

Les bancs de [performance](../bench/performance/README.md) et de [comparaison des agents](../bench/agents/README.md) ont leurs propres corpus et témoins. Le second permet un essai local sur des traces synthétiques sans appel facturé.

### Vérifications qui nécessitent du matériel ou des personnes

- **Bureau.** Contrôler une vraie suspension, une reprise réseau et un redémarrage. Vérifier les notifications dans le centre système, y compris avec une plage silencieuse ou un refus. Le test automatique injecte des événements et peut intercepter les appels à l’OS.
- **Téléphone et accessibilité.** Refaire les parcours tactiles sur de vrais appareils, avec le clavier à l’écran, les lecteurs d’écran et les voix locales de la plateforme. Vérifier aussi la taille réelle, le contraste et le confort de lecture avec des volontaires.
- **Agents et services.** Les tests de démonstration vérifient les échanges et les règles de contrôle. Pour mesurer la qualité des réponses, la dictée réelle, les coûts et le temps gagné, utiliser un protocole consenti avec données de test, budget et critères annoncés.

## Parcours par ticket

Chaque fiche propose une manipulation. Le texte en retrait décrit le résultat attendu. Les liens sous chaque fiche pointent vers les tests ou le protocole de mesure.

## Brouillons, projets et premières actions

<a name="423"></a>

### [#423 · Brouillons](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/423) — Préserver le texte récent quand un autre onglet envoie une ancienne version

Ouvrir un brouillon avec un lien de PR dans deux onglets. Modifier dans A, envoyer depuis B puis recharger.

> Le texte récent et le lien sont récupérables avec date et origine. Un envoi sans divergence vide le champ.

[Navigateur · `draft-conflict`](../e2e/draft-conflict.e2e.ts)

<a name="424"></a>

### [#424 · Projets](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/424) — Accélérer le tri et le filtrage sur les grands espaces de travail

Épingler un projet, déplacer, archiver et rouvrir des fils, puis effacer le filtre sur une liste de 6 000 fils.

> Ordre et compteurs restent identiques au recomptage intégral. Mesurer séparément la mise à jour et les deux rappels d’affichage.

[Web · `project-list`](../apps/web/src/project-list.test.ts)

<a name="425"></a>

### [#425 · Projets](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/425) — Filtrer les réponses attendues, les erreurs et les PR prêtes

Filtrer les projets par attente humaine, erreur et PR prête. Ouvrir un résultat de la dernière page.

> Le motif et le fil concordent. Les archives, robots et reprises automatiques sont exclus. Aucune réponse ne part.

[Navigateur · `project-focus`](../e2e/project-focus.e2e.ts)

<a name="426"></a>

### [#426 · Recherche](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/426) — Afficher un extrait autour d’un ancien résultat dans les longs fils

Sauter au début d’un fil de 3 000 échanges, étendre un intervalle, recevoir un message puis exporter.

> La position reste stable, la fin est accessible et les 6 000 éléments figurent dans l’export.

[Navigateur · `archive-window`](../e2e/archive-window.e2e.ts)

<a name="427"></a>

### [#427 · Envoi](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/427) — Vérifier le destinataire et le contexte transmis à l’agent

Comparer deux panneaux avec images et liens de PR. Modifier l’agent avant confirmation de l’aperçu.

> L’ancien aperçu doit être revu. Fil, pièces et texte réellement reçus concordent avec la dernière vérification.

[Navigateur · `preparation`](../e2e/preparation.e2e.ts)

<a name="428"></a>

### [#428 · Planner](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/428) — Corriger la navigation au clavier et la sélection des jours

À 320 px, traverser une semaine dans les deux sens au clavier, puis changer de mois.

> Une seule date sélectionnée et accessible par Tab. Les flèches, Début et Fin déplacent le focus visible et la date annoncée.

[Navigateur · `planner`](../e2e/planner.e2e.ts)

<a name="429"></a>

### [#429 · Planner](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/429) — Aligner les récurrences affichées sur le fuseau de l’hôte

Comparer les cinq prochaines échéances entre hôte et écran dans deux fuseaux aux changements d’heure.

> Jours ouvrés, dates et heures correspondent à l’hôte. Les heures incertaines sont signalées.

[Web · `planner/analysis`](../apps/web/src/planner/analysis.test.ts) · [Serveur · `planner`](../apps/server/test/planner.test.ts)

<a name="430"></a>

### [#430 · Modèles](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/430) — Corriger les chevauchements sur téléphone et séparer le bouton Favori

Changer un favori au clavier puis au toucher. Comparer trois modèles et changer de rôle.

> La sélection reste inchangée. À 320 px les boutons restent séparés. Distinguer une information inconnue et une option absente.

[Navigateur · `model-comparison`](../e2e/model-comparison.e2e.ts) · [Navigateur · `composer`](../e2e/composer.e2e.ts)

<a name="431"></a>

### [#431 · Confidentialité](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/431) — Prévisualiser et masquer les données sensibles avant partage

Masquer des marqueurs fictifs sur une copie de partage et l’exporter après relecture.

> Les valeurs masquées sont absentes de la copie. Le texte d’origine est inchangé. Examiner aussi les faux positifs.

[Web · `sharing/mask`](../apps/web/src/sharing/mask.test.ts) · [Navigateur · `preparation`](../e2e/preparation.e2e.ts)

## Recherche, envois et planification

<a name="432"></a>

### [#432 · Tests navigateur](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/432) — Stabiliser la vérification du plan mobile et conserver les preuves d’échec

Suivre un plan mobile avec captures lentes. Dans une copie de test, retirer son indicateur puis relancer.

> L’état en cours est contrôlé avant la fin. L’absence de l’indicateur fait échouer le test et la première trace reste identifiable.

[Navigateur · `thread-flows`](../e2e/thread-flows.e2e.ts)

<a name="433"></a>

### [#433 · Recherche](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/433) — Enregistrer et partager des vues filtrées depuis Ctrl K

Enregistrer dans Ctrl K une vue par agent, branche et état. La partager, puis modifier un fil et rouvrir.

> La liste évolue avec les droits et l’état. Le partage ne contient ni texte libre ni chemin local.

[Web · `reading/views`](../apps/web/src/reading/views.test.ts) · [Navigateur · `reading`](../e2e/reading.e2e.ts)

<a name="434"></a>

### [#434 · Missions](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/434) — Transformer une consigne en formulaire réutilisable

Créer une mission à partir d’une consigne, omettre un champ requis, le compléter puis annuler ou insérer.

> Les erreurs sont localisées. La version, les paramètres et le livrable sont visibles. Seul un envoi explicite lance la mission.

[Navigateur · `preparation`](../e2e/preparation.e2e.ts)

<a name="435"></a>

### [#435 · Pièces jointes](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/435) — Reprendre un transfert interrompu sur mobile

Couper un transfert autorisé avant, pendant et après le dernier bloc. Rouvrir sur le même appareil.

> Taille locale et état sont visibles. Reprendre ou retirer reste explicite. Aucun doublon après un reçu perdu.

[Navigateur · `preparation`](../e2e/preparation.e2e.ts)

<a name="436"></a>

### [#436 · File de messages](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/436) — Prévisualiser l’ordre et la destination des consignes

Déplacer un message pendant une délégation, modifier sur un autre écran et retarder la confirmation.

> L’ordre, les tours regroupés et l’effet d’une interruption concordent avec le serveur. Le texte reste récupérable et le reçu attend la confirmation.

[Serveur · `coordinator`](../apps/server/test/coordinator.test.ts) · [Navigateur · `thread-flows`](../e2e/thread-flows.e2e.ts)

<a name="437"></a>

### [#437 · Planner](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/437) — Afficher les dépendances et la première tâche bloquante

Parcourir les dépendances en graphe puis au clavier dans la liste. Simuler un cycle et une attente humaine.

> Le même premier obstacle est désigné. La simulation ne modifie aucun lien et n’invente aucune heure de reprise.

[Web · `planner/analysis`](../apps/web/src/planner/analysis.test.ts) · [Navigateur · `planner`](../e2e/planner.e2e.ts)

<a name="438"></a>

### [#438 · Quotas](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/438) — Simuler les modèles de secours et le retour au modèle initial

Simuler par rôle un quota inconnu, une cascade de secours et un retour au premier modèle.

> Ordre, capacités perdues et conditions de retour suivent la politique réelle. Aucun modèle ne change pendant la simulation.

[Serveur · `quota-relief`](../apps/server/test/quota-relief.test.ts)

<a name="439"></a>

### [#439 · Planner](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/439) — Simuler la charge des agents avant de déplacer des tâches

Dans Horaires et dépendances, simuler un déplacement pendant qu’un autre projet attend une réponse. Confirmer sur le second écran.

> Un coordinateur occupé laisse les autres projets utiliser les places libres. La première proposition devient obsolète.

[Web · `planner/analysis`](../apps/web/src/planner/analysis.test.ts) · [Navigateur · `planner`](../e2e/planner.e2e.ts)

<a name="440"></a>

### [#440 · Agents](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/440) — Vérifier chaque réglage lors d’un changement de modèle

Changer de modèle entre deux tours et provoquer un refus du mode, de l’effort, des outils ou du contexte.

> Le récapitulatif s’arrête à la première divergence. L’auteur historique reste visible et l’envoi du contexte dépend du consentement.

[Serveur · `handoff`](../apps/server/test/handoff.test.ts) · [Navigateur · `thread-flows`](../e2e/thread-flows.e2e.ts)

<a name="441"></a>

### [#441 · Délégations](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/441) — Relier les tentatives, les interruptions et les rapports

Ouvrir « Origine du rapport » sur une ancienne tentative, un échec et un rapport sans clé fiable.

> Un clic retrouve la bonne tentative ou indique « Lien inconnu ». Une date identique ne suffit jamais à attribuer un rapport.

[Serveur · `mission-journal`](../apps/server/test/mission-journal.test.ts) · [Navigateur · `missions`](../e2e/missions.e2e.ts)

## Revue Git, pull requests et livraison

<a name="442"></a>

### [#442 · Revue de PR](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/442) — Confronter les avis indépendants et leurs preuves

Rassembler deux avis divergents sur la même révision. Associer une preuve puis changer la révision.

> Les modèles partagés sont indiqués. L’arbitrage porte sur la révision examinée et les points en désaccord restent rejouables.

[Serveur · `review-evidence`](../apps/server/test/review-evidence.test.ts) · [Navigateur · `pr-review`](../e2e/pr-review.e2e.ts)

<a name="443"></a>

### [#443 · Tableau des PR](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/443) — Proposer un ordre de fusion selon les dépendances

Déclarer `Dépend de #12` dans une description, puis créer une pile, un cycle et deux modifications du même chemin. Importer aussi des exemples dans un bloc de code.

> Les liens déclarés et les branches empilées ordonnent les PR. Un cycle suspend les suggestions. Les chemins communs restent des risques. Les exemples sont ignorés.

[Web · `delivery/planner`](../apps/web/src/delivery/planner.test.ts) · [Navigateur · `delivery`](../e2e/delivery.e2e.ts)

<a name="444"></a>

### [#444 · Pull requests](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/444) — Rattacher chaque contrôle au commit réellement testé

Dans Suivi GitHub, charger trois révisions puis terminer les deux lectures les plus anciennes. Essayer aussi une suite absente, ignorée ou relancée et changer de commit pendant la confirmation de fusion.

> Seuls les essais de la tête courante sont retenus. Les contrôles absents restent inconnus dans les notifications et le planificateur. Une confirmation périmée ne fusionne rien.

[Serveur · `pull-request`](../apps/server/test/pull-request.test.ts) · [Serveur · `planner`](../apps/server/test/planner.test.ts) · [Web · `pr-board`](../apps/web/src/pr-board.test.ts) · [Navigateur · `delivery`](../e2e/delivery.e2e.ts) · [Navigateur · `pull-request`](../e2e/pull-request.e2e.ts)

<a name="445"></a>

### [#445 · Revue de code](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/445) — Relier les blocs modifiés aux tests et à la couverture

Dans Modifications, ouvrir « Blocs, tests et couverture ». Importer un rapport JSON ou LCOV de 30 fichiers avec un mauvais SHA, puis le bon. Filtrer la couverture manquante.

> Seule la révision confirmée est acceptée. Cinq blocs apparaissent. Un échec, un test sans couverture, une ligne non couverte et une ligne couverte restent distincts.

[Web · `changes/blocks`](../apps/web/src/changes/blocks.test.ts) · [Serveur · `git`](../apps/server/test/git.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="446"></a>

### [#446 · Git](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/446) — Prévisualiser une restauration et protéger les modifications locales

Dans un dépôt jetable, prévisualiser le retour à un message. Renommer un fichier, modifier un binaire, préparer des modifications dans l’index puis changer les fins de ligne après l’aperçu. Restaurer une sélection puis sa copie.

> Un aperçu périmé bloque l’écriture. Les autres fichiers, les fichiers ignorés et l’index restent intacts. La récupération restitue les octets exacts et refuse les copies incomplètes.

[Serveur · `git`](../apps/server/test/git.test.ts) · [Serveur · `thread-work-kept`](../apps/server/test/thread-work-kept.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="447"></a>

### [#447 · Livraisons](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/447) — Suivre une version de la PR aux installateurs disponibles

Comparer les données de la PR de livraison, du tag et des fichiers avec une préversion, un mauvais commit, une date antérieure, une tentative relancée et un installateur absent.

> La vue énumère les manques. Seuls les installateurs macOS et Windows répertoriés et non vides apparaissent. La consultation ne publie rien.

[Web · `delivery/planner`](../apps/web/src/delivery/planner.test.ts) · [Navigateur · `delivery`](../e2e/delivery.e2e.ts)

## Atelier et configuration des projets

<a name="448"></a>

### [#448 · Artefacts](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/448) — Rattacher chaque annotation à une version et à une zone

Dans Atelier visuel, capturer deux versions de la même page, annoter 20 zones sur la première, puis choisir une nouvelle position et annuler. Confirmer une seule nouvelle position et transmettre une note.

> L’ancienne capture reste consultable avec sa taille et son empreinte. Seule la position confirmée change et seule la remarque choisie rejoint le fil.

[Web · `studio/board`](../apps/web/src/studio/board.test.ts) · [Navigateur · `studio`](../e2e/studio.e2e.ts)

<a name="449"></a>

### [#449 · Artefacts](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/449) — Comparer les rendus et repérer les collisions sur plusieurs écrans

Comparer les deux versions en clair et sombre, sur plusieurs largeurs. Superposer deux textes, masquer un parent et rogner un texte. Vérifier aussi les trois consignes adjacentes dans Tous les modèles sur cinq écrans avec deux polices.

> Seul le chevauchement visible est signalé, même sans débordement horizontal. Les trois consignes se lisent sans collision de 320 à 430 px. Les images importées sans DOM demandent un contrôle visuel.

[Web · `studio/board`](../apps/web/src/studio/board.test.ts) · [Navigateur · `composer`](../e2e/composer.e2e.ts) · [Navigateur · `studio`](../e2e/studio.e2e.ts)

<a name="450"></a>

### [#450 · Skills](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/450) — Vérifier les mises à jour sur des exemples isolés

Dans les réglages du projet, modifier une skill, joindre des exemples au brouillon et le rouvrir. Tester dix mises à jour dont trois sorties renommées. Essayer aussi 50 exemples, deux blocs et une balise de fin différente.

> Trois ruptures apparaissent avant acceptation. Les jeux illisibles sont signalés. La simulation locale n’appelle aucun outil et n’écrit rien. Le téléchargement des versions est une opération distincte. Un contrat ne prédit pas le comportement réel de la skill.

[Protocole · `skill-contract`](../packages/protocol/src/skill-contract.test.ts) · [Serveur · `skill-updates`](../apps/server/test/skill-updates.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="451"></a>

### [#451 · Projets](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/451) — Importer et exporter des profils de configuration réutilisables

Exporter un profil, prévisualiser son import dans trois dépôts et choisir un modèle local de substitution. Essayer une convention commentée, un bloc non fermé et une modification externe entre lecture et validation. Réappliquer deux fois.

> Aucun accès, contenu privé ou chemin local dans le JSON. Les références manquantes sont signalées. Aucun lancement de commande. Les consignes restent hors des blocs de code et le deuxième passage conserve le fichier et sa date.

[Serveur · `project-profile`](../apps/server/test/project-profile.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="452"></a>

### [#452 · Mémoire](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/452) — Rendre visibles l’origine, la portée et les contradictions des règles

Dans la mémoire du projet, préparer dix paires de consignes opposées. Examiner les sources, écarter une hypothèse, retirer une note puis une ligne du fichier après examen du changement.

> Les contradictions préparées sont proposées avec leur provenance, sans les imposer. Une règle retirée ne revient plus. Les exemples cités, les commentaires et les fins de ligne restantes sont préservés. Un changement externe bloque la confirmation.

[Web · `configuration/rules`](../apps/web/src/configuration/rules.test.ts) · [Serveur · `project-setup`](../apps/server/test/project-setup.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="453"></a>

### [#453 · Hermes](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/453) — Simuler les routines avant leur activation

Dans les routines d’un profil, simuler douze horaires sans réseau, inclure une boucle et un profil absent. Tester 2 h 30 à Paris les 29 mars et 25 octobre 2026. Changer la destination de la routine en attente de confirmation.

> Sept jours, doublons et transmissions fictives sont détaillés. La boucle est bornée. L’heure inexistante est refusée et les deux heures d’octobre se distinguent. Il faut relancer la simulation après modification. Aucun bot externe dans l’essai.

[Web · `bots/simulation`](../apps/web/src/bots/simulation.test.ts) · [Web · `bots/data`](../apps/web/src/bots/data.test.ts) · [Serveur · `bots`](../apps/server/test/bots.test.ts) · [Navigateur · `bots`](../e2e/bots.e2e.ts)

<a name="454"></a>

### [#454 · Connecteurs MCP](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/454) — Visualiser les outils accessibles par projet et par agent

Dans Connexions et MCP, consulter la matrice puis lancer une vérification explicite. Modifier les destinataires, prévisualiser, appliquer puis confirmer le retour à l’état précédent.

> Le dernier relevé est daté et la connexion actuelle reste inconnue. Les changements indiquent les gains et retraits. Les données privées restent hors des réponses. Les 240 cellules de 30 configurations sont comparées aux règles du serveur.

[Web · `mcp-matrix`](../apps/web/test/mcp-matrix.test.ts) · [Serveur · `mcp-scope`](../apps/server/test/mcp-scope.test.ts) · [Navigateur · `settings-pages`](../e2e/settings-pages.e2e.ts)

## Mobilité et bureau

<a name="455"></a>

### [#455 · Continuité](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/455) — Reprendre au même message ou document sur un autre appareil

Depuis les options de lecture, relayer la deuxième section de même titre vers l’autre écran, puis revenir. Essayer un fichier à la ligne 143, une ancienne révision d’artefact et un repère expiré ou verrouillé.

> Seule la cible exacte est ouverte. Une cible inaccessible donne un écran neutre. Le repère expire en dix minutes et ne transporte ni brouillon ni autorisation.

[Serveur · `reading`](../apps/server/test/reading.test.ts) · [Navigateur · `reading`](../e2e/reading.e2e.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="456"></a>

### [#456 · Notifications](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/456) — Regrouper les alertes par décision encore en attente

Activer le masquage, programmer une plage silencieuse puis rejouer 50 décisions, 30 doublons et 20 résolutions. Retarder la confirmation du masquage et tester une alerte dans chaque onglet. Activer aussi le masquage pendant que le second onglet attend l’autorisation d’afficher une alerte, puis pendant la consultation des autres onglets. Interrompre la connexion pendant une autre alerte, puis verrouiller ou résoudre à distance.

> 30 décisions actives dont l’échec en tête et 20 entrées sans action dans l’historique. Les alertes restent masquées pendant la confirmation. Après reconnexion, vérifier les droits et le titre à jour. Une demande résolue ne doit plus déclencher d’alerte.

[Web · `decisions`](../apps/web/src/decisions.test.ts) · [Web · `local-notices`](../apps/web/src/local-notices.test.ts) · [Web · `connection`](../apps/web/src/connection.test.ts) · [Serveur · `push`](../apps/server/test/push.test.ts) · [Navigateur · `notifications-access`](../e2e/notifications-access.e2e.ts)

<a name="457"></a>

### [#457 · Mobile](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/457) — Réduire les transferts de données dans les fils riches en médias

Comparer le même fil avec six images dans quatre sessions neuves. Activer le mode économe dans un second onglet. Ouvrir un seul aperçu et recevoir une demande pendant la lecture.

> Compteurs séparés pour messages et médias. Aucun transfert d’image avant action en mode économe ou manuel. Avec le seuil de 1 Mio, seules les deux petites images se chargent. Contrôler le délai de la demande à partir de la mesure de référence.

[Web · `transfers`](../apps/web/src/transfers.test.ts) · [Navigateur · `media-transfers`](../e2e/media-transfers.e2e.ts) · [Navigateur · `long-threads`](../e2e/long-threads.e2e.ts)

<a name="458"></a>

### [#458 · Mobile](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/458) — Préciser la portée d’une autorisation avant de répondre

Sur 320 px, lire la portée de dix demandes proches dans trois projets et revenir sans choisir. Résoudre depuis un autre appareil pendant un appui souris, tactile ou clavier. Répondre puis recharger.

> La carte indique projet, agent, effet et durée connue ou inconnue. La réponse périmée ne part pas. Le choix reste lisible dans le fil. L’accusé confirme la transmission. Faire identifier la portée par des utilisateurs pour mesurer le seuil de 9 sur 10.

[Web · `decision`](../apps/web/src/decision.test.ts) · [Serveur · `hub`](../apps/server/test/hub.test.ts) · [Navigateur · `permission-scope`](../e2e/permission-scope.e2e.ts) · [Navigateur · `phone`](../e2e/phone.e2e.ts)

<a name="459"></a>

### [#459 · Bureau](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/459) — Guider le diagnostic du premier démarrage

Ouvrir Premiers pas (accueil sans projet, ou Réglages › Général) et sélectionner Vérifier la configuration. Tester dossier absent, cible fichier, agent absent ou inconnu, puis une session sans consentement et avec échec ou connexion requise. Changer de projet et relancer un seul contrôle.

> Quatre états séparés et une action par problème. Le diagnostic peut se copier sans chemin, identifiant ni message d’erreur brut. Aucune installation. Seule la session confirmée lance le programme.

[Serveur · `first-run`](../apps/server/test/first-run.test.ts) · [Bureau · `desktop`](../apps/desktop/test/desktop.test.ts) · [Navigateur · `getting-started`](../e2e/getting-started.e2e.ts)

<a name="460"></a>

### [#460 · Bureau](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/460) — Afficher les décisions en attente depuis la barre système

Fermer la fenêtre sans quitter le bureau pendant 30 minutes. Faire alterner vingt demandes et résolutions. Ouvrir la décision depuis l’icône, puis verrouiller et essayer un ancien menu.

> Compteurs et prochaine échéance restent à jour sans fenêtre. La sélection ouvre la demande actuelle. Le verrouillage masque les compteurs et interdit les anciens raccourcis. Comparer délai et mémoire avec une session témoin.

[Bureau · `desktop-activity`](../apps/desktop/test/desktop-activity.test.ts)

<a name="461"></a>

### [#461 · Bureau](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/461) — Restaurer le contexte de travail après une mise en veille

Suspendre le bureau avec une sélection de diff et une autorisation en cours. Modifier ou supprimer le fichier ailleurs. Répéter trente cycles par plateforme et contrôler les trames de reconnexion.

> Nouvelle authentification à chaque réveil, bilan des changements, restauration des cibles valides et explication des autres. Aucune opération antérieure réémise.

[Electron · `desktop-wake`](../apps/desktop/test/desktop-wake.mjs) · [Web · `desktop-resume`](../apps/web/src/desktop-resume.test.ts) · [Web · `connection`](../apps/web/src/connection.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="462"></a>

### [#462 · Bureau](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/462) — Choisir le créneau de mise à jour et préparer la reprise

Avant le redémarrage, essayer un premier message non envoyé, puis une image seule. Sur la carte Windows, changer les brouillons depuis un autre onglet et les missions avant confirmation. Réserver puis annuler un créneau. Simuler quinze tentatives dont espace insuffisant, changement de version et reprise sur une ancienne version.

> Le bilan suit les travaux, brouillons et opérations à confirmer. Il signale les éléments qui seraient perdus sans en afficher le contenu. Un changement des missions annule la confirmation d’arrêt. Aucun lancement hors créneau. Après reprise, la version est contrôlée et la cause d’un échec s’affiche.

[Serveur · `app-update`](../apps/server/test/app-update.test.ts) · [Web · `app-update`](../apps/web/src/app-update.test.ts) · [Web · `drafts`](../apps/web/src/drafts.test.ts) · [Navigateur · `app-update`](../e2e/app-update.e2e.ts)

## Accès, sauvegardes et accessibilité

<a name="463"></a>

### [#463 · Permissions](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/463) — Expliquer les accès effectifs avant d’appliquer un profil

Ouvrir Ajouter puis Comparer les accès. Essayer trois profils sur deux projets, quatre rôles ou modes et cinq opérations. Remplacer entre la lecture et la validation une demande par une autre de même nom.

> Le comparatif sépare autorisation automatique, confirmation et incertitude avec la règle associée. La lecture ne modifie aucun droit. Le serveur refuse le comparatif périmé sans répondre à la nouvelle demande.

[Serveur · `hub`](../apps/server/test/hub.test.ts) · [Navigateur · `long-threads`](../e2e/long-threads.e2e.ts)

<a name="464"></a>

### [#464 · Appareils jumelés](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/464) — Vérifier les accès et suivre les révocations

Jumeler cinq appareils dont un hors ligne, programmer une échéance, puis révoquer. Couper la connexion HTTP après notification. Renouveler l’accès dans un autre onglet et jumeler un nouvel appareil pendant une confirmation groupée.

> La liste distingue demande, retrait et reçu limité au jeton et aux brouillons. Aucun reçu hors ligne ou après effacement incomplet. Aucun ancien envoi ne repart avec la nouvelle session. Seuls les appareils de la liste confirmée sont visés.

[Serveur · `devices`](../apps/server/test/devices.test.ts) · [Serveur · `http`](../apps/server/test/http.test.ts) · [Web · `connection`](../apps/web/src/connection.test.ts) · [Navigateur · `notifications-access`](../e2e/notifications-access.e2e.ts)

<a name="465"></a>

### [#465 · Sauvegardes](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/465) — Vérifier une archive et simuler sa restauration sur un nouveau poste

Créer les trois éditions de sauvegarde avec 100 fils chacune. Modifier fichiers et index même en recalculant le CRC du ZIP. Essayer un ancien export Markdown. Faire la simulation, annuler en cours d’écriture puis rouvrir une copie avec sa phrase.

> Chaque modification est signalée. L’ancien format reste en lecture seule. Les versions ajoutent groupes puis thème. L’import crée un profil de lecture chiffré séparé, sans remplacer la base ni reprendre des sessions. Conserver l’empreinte globale à part.

[Web · `backup/archive`](../apps/web/src/backup/archive.test.ts) · [Navigateur · `preparation`](../e2e/preparation.e2e.ts)

<a name="466"></a>

### [#466 · Activité](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/466) — Suspendre les travaux d’un projet et reprendre les tâches choisies

Suspendre une sélection, perdre le reçu puis reprendre une routine depuis un autre écran.

> L’état reste inconnu tant que la confirmation manque. La reprise sur l’autre écran retire la confirmation périmée. Les processus externes restent signalés.

[Serveur · `control-activity`](../apps/server/test/control-activity.test.ts) · [Serveur · `coordinator`](../apps/server/test/coordinator.test.ts) · [Navigateur · `missions`](../e2e/missions.e2e.ts)

<a name="467"></a>

### [#467 · Accessibilité](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/467) — Adapter la taille du texte, le contraste et la densité de l’interface

Essayer contraste, espacement, taille et mouvements dans Apparence. Annuler puis appliquer, recharger et rétablir. Repasser les quatorze écrans à 320 px CSS et au zoom natif 200 %.

> L’aperçu modifie uniquement la carte. Les titres, actions et étiquettes restent accessibles. Les listes, les tableaux larges, les blocs de code et le diff peuvent défiler dans leur zone dédiée.

[Web · `access/reading`](../apps/web/src/access/reading.test.ts) · [Navigateur · `settings-pages`](../e2e/settings-pages.e2e.ts) · [Navigateur · `accessibility`](../e2e/accessibility.e2e.ts)

<a name="468"></a>

### [#468 · Accessibilité](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/468) — Assurer la navigation sans souris et rendre les raccourcis configurables

Depuis l’accueil, un fil, un projet puis un bot, ouvrir les réglages pendant la rédaction et revenir avec Échap. Essayer aussi Suivant et Précédent dans le navigateur. Personnaliser un raccourci et créer volontairement un conflit. Effectuer les dix missions au clavier seul. Les rejouer avec chacun des deux lecteurs d’écran et écouter les confirmations, notamment lors du rétablissement de l’affichage.

> Le texte et les photos sont conservés. Une dictée en cours s’arrête. Le conflit empêche l’enregistrement. Le focus reste dans le bon panneau et revient après fermeture. Vérifier une annonce par enregistrement et rétablissement, puis écouter les autres libellés avec l’aide technique utilisée.

[Web · `access/keys`](../apps/web/src/access/keys.test.ts) · [Navigateur · `accessibility`](../e2e/accessibility.e2e.ts) · [Navigateur · `keyboard`](../e2e/keyboard.e2e.ts) · [Navigateur · `layout-windows`](../e2e/layout-windows.e2e.ts) · [Navigateur · `bots`](../e2e/bots.e2e.ts) · [Navigateur · `thread-flows`](../e2e/thread-flows.e2e.ts)

## Mesures, diagnostics et procédures

<a name="469"></a>

### [#469 · Revue de code](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/469) — Regrouper les changements par intention et par symbole

Sur cinq modifications transversales, ouvrir une intention, ses tests et sa ligne dans le diff brut. Changer un groupe et marquer le bloc comme lu.

> Le symbole suggéré est révisable, les chemins et lignes d’origine restent accessibles. Les essais mesurent les changements de vue nécessaires pour relier chaque modification à son test.

[Web · `changes/blocks`](../apps/web/src/changes/blocks.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="470"></a>

### [#470 · Performance](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/470) — Suivre des seuils de régression par parcours utilisateur

Suivre le protocole de performance sur un poste stable. Comparer les cinq parcours puis lancer la calibration avec un supplément de 30 % sur trois d’entre eux, en alternance avec vingt séries témoins.

> Comparer les temps par phase, médianes, 95ᵉ centiles, tâches longues et volumes. Les trois ralentissements de chaque parcours doivent être détectés, avec au plus une alerte sur vingt témoins. Refaire la mesure avant de conclure sur une anomalie isolée.

[Web · `performance`](../apps/web/test/performance.test.ts) · [Banc · `performance`](../bench/performance/README.md)

<a name="471"></a>

### [#471 · Diagnostic](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/471) — Suivre une action de la saisie à son affichage sur un autre appareil

Activer le diagnostic sur deux appareils avec consentement. Envoyer un message puis tester hors ligne, réouverture, nouvelle tentative, appareil sans reçu, attente d’autorisation, arrêt et erreurs. Relire l’extrait exporté.

> La chronologie distingue action absente, mesure manquante, attente et affichage confirmé. Aucun contenu de message ni argument complet dans l’extrait. Faire chronométrer la localisation par des personnes sur dix incidents distincts.

[Serveur · `journeys`](../apps/server/test/journeys.test.ts) · [Web · `journeys`](../apps/web/test/journeys.test.ts) · [Navigateur · `journeys`](../e2e/journeys.e2e.ts)

<a name="472"></a>

### [#472 · Suivi des corrections](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/472) — Relier une issue à sa reproduction, ses tests et sa livraison

Associer une issue close à une PR, renseigner la reproduction et deux journaux datés. Réutiliser un lien, antidater le succès puis corriger et modifier la synthèse.

> Les étapes non établies restent explicites. Le succès doit correspondre au changement daté. Le contenu des journaux doit être vérifié par la personne qui les fournit. Aucune clôture automatique.

[Web · `delivery/planner`](../apps/web/src/delivery/planner.test.ts) · [Navigateur · `delivery`](../e2e/delivery.e2e.ts)

<a name="473"></a>

### [#473 · Dictée](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/473) — Relire les termes techniques avec un lexique du projet

Comparer 30 phrases françaises et mixtes avec et sans lexique. Accepter un chemin comme référence, refuser une correction, dicter /lock puis quitter la conversation avec un bot pendant l’écoute.

> Les suggestions attendent une action. Les deux écritures d’un accent correspondent. La relecture est éditable. Le micro s’arrête à la sortie et la fin de la reconnaissance n’envoie rien. La reconnaissance du navigateur est simulée.

[Web · `preparation/missions`](../apps/web/src/preparation/missions.test.ts) · [Web · `dictation`](../apps/web/src/dictation.test.ts) · [Navigateur · `preparation`](../e2e/preparation.e2e.ts) · [Navigateur · `bots`](../e2e/bots.e2e.ts)

<a name="474"></a>

### [#474 · Planner](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/474) — Réutiliser une procédure avec étapes de validation

Dans le Planner, enregistrer une procédure de sept étapes puis la recréer dans trois projets. Changer de cible après saisie, choisir une heure inexistante et verrouiller le projet à distance pendant l’aperçu.

> 21 identifiants distincts, liens locaux à chaque livraison, accès sur demande et pauses aux étapes 3 et 7. Aucun paramètre de l’ancien projet. L’heure inexistante est refusée et le verrouillage retire l’aperçu.

[Web · `planner/procedure`](../apps/web/src/planner/procedure.test.ts) · [Serveur · `planner`](../apps/server/test/planner.test.ts) · [Navigateur · `procedures`](../e2e/procedures.e2e.ts) · [Navigateur · `planner`](../e2e/planner.e2e.ts)

## Partage, premières utilisations et préférences

<a name="475"></a>

### [#475 · Partage](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/475) — Exporter un dossier de démonstration autonome et consultable hors ligne

Créer un dossier hors ligne avec dix captures, cocher une seule pièce et décompresser dans un répertoire vide. Ouvrir le fichier HTML hors connexion et recalculer les empreintes du manifeste.

> Dix rendus inertes et la pièce choisie sont présents, sans source active ou requête distante. Contrôler aussi les images et les pièces choisies à la main avant partage, leurs pixels et leurs octets ne sont pas expurgés.

[Web · `studio/package`](../apps/web/src/studio/package.test.ts) · [Navigateur · `studio`](../e2e/studio.e2e.ts)

<a name="476"></a>

### [#476 · Vidéo](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/476) — Transmettre à l’agent un scénario avec repères temporels

Sélectionner début, geste et résultat d’une vidéo locale. Revenir au geste, masquer une zone et tenter de modifier la deuxième image pendant la sélection. Annuler puis transférer après vérification.

> Les quatre coins restent visibles. Chaque zone est appliquée ou abandonnée explicitement. Les PNG reçus correspondent octet par octet à l’aperçu, sans son ni vidéo. Le saut temporel est contrôlé à 250 ms près.

[Web · `video-frames`](../apps/web/src/video-frames.test.ts) · [Navigateur · `preparation`](../e2e/preparation.e2e.ts)

<a name="477"></a>

### [#477 · Maquettes](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/477) — Comparer plusieurs variantes à l’aveugle

Ouvrir Avis à l’aveugle, sélectionner quatre variantes et définir trois critères. Remplir cinq bulletins dont une abstention, puis rouvrir l’atelier.

> Les bulletins utilisent des alias. L’historique conserve les versions, les critères, la taille et la décision. Les désaccords et abstentions restent consultables. Une évaluation avec de vrais utilisateurs reste à faire.

[Web · `studio/board`](../apps/web/src/studio/board.test.ts) · [Navigateur · `studio`](../e2e/studio.e2e.ts)

<a name="478"></a>

### [#478 · Mobile](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/478) — Conserver une sélection de comptes rendus pour la lecture hors ligne

Garder cinq réponses de démonstration pendant quinze minutes. Ouvrir la liseuse hors ligne en mode avion, essayer une autre phrase, consulter chaque copie, les effacer puis recommencer en laissant expirer le lot pendant la lecture.

> Seuls les cinq choix s’ouvrent avec la bonne phrase. Date de copie et échéance sont visibles. Disparition du contenu dès effacement ou expiration. Aucun envoi à la reconnexion. Contrôler aussi les quotas et l’éviction sur iOS réel.

[Web · `reading/offline`](../apps/web/src/reading/offline.test.ts) · [Navigateur · `reading`](../e2e/reading.e2e.ts)

<a name="479"></a>

### [#479 · Bureau](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/479) — Ouvrir une sélection de texte ou de fichiers dans un brouillon

Depuis le système, partager vingt sélections de texte ou de fichiers entre cinq projets. Modifier le brouillon, changer de fil et d’agent, annuler un essai sur deux. Tester un chemin externe et un fichier remplacé pendant l’aperçu.

> La destination est explicite et vérifiée à la confirmation. Aucune lecture continue du presse-papiers, aucun envoi à l’agent. Vérifier le geste de partage du système sur chaque poste cible.

[Bureau · `native-draft`](../apps/desktop/test/native-draft.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="480"></a>

### [#480 · Accueil](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/480) — Apprendre à utiliser un agent dans un projet de démonstration jetable

Depuis Premiers pas, envoyer la consigne dans la démo, refuser une publication, lire le diff et répondre. Rejouer chaque étape, effacer le projet et le recréer. Observer le réseau et les fichiers existants.

> Toutes les réponses portent la mention de simulation. Le brouillon et les choix disparaissent. Aucun message d’agent ni accès à un dépôt personnel. Mesurer séparément la réussite en cinq minutes auprès de dix novices.

[Navigateur · `getting-started`](../e2e/getting-started.e2e.ts)

<a name="481"></a>

### [#481 · Interface](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/481) — Centraliser les traductions, les pluriels et les formats régionaux

Basculer entre français et anglais puis changer de région indépendamment. Traverser quatorze écrans, aussi avec les chaînes allongées de 40 %. Vérifier une commande, un modèle, une date et un message original.

> Le choix persiste sans rechargement. Pluriels, formats et intitulés accessibles suivent le réglage. Les exemples de code, noms choisis et textes des personnes restent intacts. Revoir séparément les réponses fournies par les agents.

[Web · `i18n/locale`](../apps/web/src/i18n/locale.test.ts) · [Navigateur · `accessibility`](../e2e/accessibility.e2e.ts) · [Navigateur · `getting-started`](../e2e/getting-started.e2e.ts) · [Navigateur · `permission-scope`](../e2e/permission-scope.e2e.ts)

<a name="482"></a>

### [#482 · Agents](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/482) — Comparer la qualité et le coût sur des missions de référence

Exécuter le banc de référence sur quinze missions, trois répétitions, deux variantes anonymisées. Rejouer les mêmes données puis changer le point de départ d’une variante.

> Comparer uniquement les cas appariés par mission et rôle. Lire les échecs, la dispersion, les interventions et les coûts inconnus. Le jeu de démonstration ne classe aucun agent réel. Demander accord et budget avant tout essai payant.

[Web · `agent-bench/replay`](../apps/web/src/agent-bench/replay.test.ts) · [Navigateur · `agent-bench`](../e2e/agent-bench.e2e.ts) · [Banc · `agents`](../bench/agents/README.md)

## Saisie et sélection des changements

<a name="483"></a>

### [#483 · Éditeur](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/483) — Préserver les mots après le curseur à l’insertion d’un fichier ou d’un skill

Devant « sans publier. », insérer un fichier puis un skill via le menu et par saisie directe au clavier et au tactile. Essayer aussi une sélection, une ancienne mention, une virgule et un chemin commençant par un point. Annuler puis rétablir.

> Obtenir exactement `Relis @src/app.ts sans publier.` ou `Relis $audit sans publier.`. Le curseur arrive devant « sans ». Aucun mot ni signe absorbé. Une mention existante se remplace entièrement.

[Web · `commands`](../apps/web/src/commands.test.ts) · [Web · `composer-text`](../apps/web/src/composer-text.test.ts) · [Navigateur · `composer-text`](../e2e/composer-text.e2e.ts)

<a name="484"></a>

### [#484 · Éditeur](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/484) — Empêcher Entrée d’envoyer la consigne pendant la recherche du fichier

Retarder puis refuser la recherche de fichier. Taper `Lis @app`, puis Entrée. Relancer, attendre la liste et appuyer sur Entrée. Refaire avec Maj+Entrée puis Échap et Entrée.

> Aucune création ni transmission de fil pendant l’attente. Le brouillon survit à l’erreur. Entrée choisit le fichier, Maj+Entrée conserve le saut de ligne et l’envoi brut après Échap est volontaire.

[Navigateur · `composer-text`](../e2e/composer-text.e2e.ts)

<a name="485"></a>

### [#485 · Revue Git](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/485) — Garder les nouveaux chemins hors du commit après une sélection manuelle

Décocher tout puis choisir `alpha.md`. Créer un nouveau fichier, changer d’onglet puis de projet et revenir. Renommer ou enlever un chemin, revenir au nom initial puis tout sélectionner. Relire le récapitulatif.

> Le lot reste limité aux chemins choisis. Le renommage explicitement coché emporte les deux noms nécessaires à Git. Le fichier disparu puis recréé reste exclu. Les contenus peuvent évoluer d’ici au commit. Les tests interceptent la demande avant publication.

[Web · `desktop-resume`](../apps/web/src/desktop-resume.test.ts) · [Web · `diff`](../apps/web/src/diff.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="486"></a>

### [#486 · Décisions](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/486) — Retrouver la réponse en cours après un changement de demande

Lancer `/choix` dans deux fils. Alterner A → B → A → B, cocher des options distinctes, écrire deux textes, replier puis rouvrir et changer l’orientation. Répondre depuis l’autre écran et remplacer un formulaire.

> Les textes et les choix restent propres à chaque demande, uniquement en mémoire. Aucun envoi en tournant les pages. Une demande résolue ou révisée perd son ancien brouillon et l’autre reste intacte.

[Web · `decision`](../apps/web/src/decision.test.ts) · [Navigateur · `thread-flows`](../e2e/thread-flows.e2e.ts) · [Navigateur · `permission-scope`](../e2e/permission-scope.e2e.ts)

<a name="487"></a>

### [#487 · Commandes](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/487) — Conserver les dollars littéraux dans les arguments des commandes de projet

Dans une commande de projet avec `$ARGUMENTS`, essayer doubles dollars, esperluette, apostrophe, accent grave, `$1`, `$HOME`, japonais et plusieurs lignes. Dupliquer le paramètre.

> Le message contient littéralement chaque argument aux deux emplacements. L’exemple avec un paramètre donne exactement `Lis $$ et $& ici.`.

[Web · `composer-text`](../apps/web/src/composer-text.test.ts) · [Navigateur · `composer-text`](../e2e/composer-text.e2e.ts)

<a name="488"></a>

### [#488 · Éditeur](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/488) — Proposer fichiers et skills après une espace insécable ou idéographique

Tester `@`, `$` et `/` entre les mêmes séparateurs. Utiliser une espace ordinaire, espace insécable, espace fine insécable, espace idéographique, tabulation puis saut de ligne.

> Les choix respectent le texte et les séparateurs à gauche et à droite. Aucun menu au milieu d’une adresse électronique, d’un chemin relatif ou d’un montant accolé à un mot.

[Web · `composer-text`](../apps/web/src/composer-text.test.ts) · [Navigateur · `composer-text`](../e2e/composer-text.e2e.ts)

<a name="489"></a>

### [#489 · Revue Git](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/489) — Garder les remarques accessibles quand le dernier changement disparaît

Commenter une ligne, rétablir le dernier fichier modifié puis recharger. Retirer la remarque détachée, recharger et réintroduire le changement.

> L’état vide laisse voir le texte et l’action de retrait. Après suppression, la remarque ne revient ni au rechargement ni quand le fichier retrouve sa ligne. Ouvrir un autre espace pour vérifier l’isolation.

[Web · `review-drafts`](../apps/web/src/review-drafts.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="490"></a>

### [#490 · Revue Git](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/490) — Préserver la bonne remarque quand plusieurs lignes sont identiques

Commenter deux lignes identiques. Inverser les remarques, déplacer ou retirer une ligne et tronquer le diff à 2 000 lignes. Refaire en LF et CRLF sur six exemples.

> Sur les 72 variantes, seules les 24 correspondances exactes reçoivent la bonne remarque. Les 48 situations ambiguës ou tronquées restent visibles comme remarques à relire.

[Web · `diff`](../apps/web/src/diff.test.ts)

<a name="491"></a>

### [#491 · Revue Git](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/491) — Transmettre à l’agent le code exact des lignes commentées

Commenter du TypeScript, du SQL ou du Markdown avec plusieurs accents graves. Essayer aussi une ligne indentée, des tabulations et les deux fins de ligne. Ouvrir « Relire » et comparer au message remis à l’agent de démo.

> Le chemin, la ligne, le code et la consigne sont distincts. L’aperçu seul ne transmet rien. Les six extraits, l’indentation et les délimiteurs restent intacts dans le message complet.

[Web · `diff`](../apps/web/src/diff.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

## Résultats de recherche et fidélité des réponses

<a name="492"></a>

### [#492 · Recherche](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/492) — Faire apparaître le titre exact dans les premiers résultats de Ctrl K

Créer deux fils « Orion » dans des projets distincts, un fil archivé et seize titres partiels plus récents. Ouvrir Ctrl K à 320, 390, 768 et 1 366 px. Taper Orion et valider.

> Les deux titres exacts arrivent avant les partiels. La récence les départage et leur projet apparaît. Entrée ouvre le premier. Un titre archivé reste identifiable et la recherche vide retrouve les huit fils récents actifs.

[Web · `recherche-export`](../apps/web/src/recherche-export.test.ts) · [Navigateur · `search`](../e2e/search.e2e.ts)

<a name="493"></a>

### [#493 · Recherche](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/493) — Retrouver les titres avec emoji ou accents Unicode équivalents

Chercher les mêmes titres en ajoutant ou retirant une décomposition d’accent. Essayer un caractère du déséret, deux emoji distincts et une sous-séquence. Comparer les temps sur 1 000 puis 10 000 fils.

> Même classement après normalisation. Un demi-caractère UTF‑16 ne suffit jamais à produire un résultat. Distinguer le temps de filtrage local du délai réseau.

[Web · `recherche-export`](../apps/web/src/recherche-export.test.ts) · [Navigateur · `search`](../e2e/search.e2e.ts)

<a name="494"></a>

### [#494 · Recherche](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/494) — Signaler les requêtes trop longues dans Ctrl K et les conversations de bot

Dans Ctrl K et la recherche du bot, saisir 200 puis 201 lettres, puis 100, 101 et 201 emoji, avec espaces en bordure. Provoquer une erreur puis relancer.

> Le seuil est de 200 points de code après retrait des espaces de bord. Au-delà, le message de limite apparaît sans requête réseau. Une valeur valide et une relance ramènent les bons résultats.

[Web · `recherche-export`](../apps/web/src/recherche-export.test.ts) · [Navigateur · `search`](../e2e/search.e2e.ts) · [Navigateur · `bots`](../e2e/bots.e2e.ts)

<a name="495"></a>

### [#495 · Bots](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/495) — Empêcher Entrée d’ouvrir le résultat de la recherche précédente

Alterner Jupiter puis Saturne trois fois sur quatre largeurs. Valider immédiatement puis après réception. Inverser les réponses, tester Échap, la composition au clavier et un changement de bot.

> Aucun saut avant la réponse appropriée. Entrée ouvre le message de Saturne après réception. Une réponse de l’ancienne conversation reste sans effet dans la nouvelle. Essayer aussi une véritable méthode de saisie multilingue.

[Navigateur · `search`](../e2e/search.e2e.ts) · [Navigateur · `bots`](../e2e/bots.e2e.ts)

<a name="496"></a>

### [#496 · Réponses](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/496) — Distinguer les tâches terminées des tâches à faire dans les listes Markdown

Recevoir une liste par fragments avec `[x]`, `[X]`, `[ ]`, une sous-liste, une puce ordinaire, un exemple échappé et un champ HTML. Lire la liste au clavier avec Orca puis la copier.

> Les états « Terminée » et « À faire » sont annoncés avec chaque tâche. Aucun contrôle modifiable ni lien parasite. La copie garde les marqueurs. Tester aussi le passage au texte anglais en cours de lecture.

[Web · `answer-blocks`](../apps/web/src/answer-blocks.test.ts) · [Navigateur · `answer-fidelity`](../e2e/answer-fidelity.e2e.ts)

<a name="497"></a>

### [#497 · Réponses](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/497) — Ne pas réécrire les exemples de liens entre fils dans le code

Comparer la copie d’un lien de fil dans le code en ligne, un bloc Markdown, une liste et un tableau. Essayer aussi le texte échappé puis les liens réels par clic, Entrée et Espace.

> La copie donne `[Voir](fil:abc-123)` dans les quatre cas, sans dièse ajouté. Seuls les vrais liens changent de fil. Aucun champ HTML n’est réactivé.

[Web · `answer-blocks`](../apps/web/src/answer-blocks.test.ts) · [Navigateur · `answer-fidelity`](../e2e/answer-fidelity.e2e.ts)

<a name="498"></a>

### [#498 · Réponses](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/498) — Conserver le lien vers un second fichier portant le même nom qu’une image

Créer quatre images de couleurs différentes avec le même nom. Utiliser deux dossiers, un dossier avec espace et la racine. Ouvrir l’image et chaque lien. Essayer aussi une image distante, un doublon exact et un chemin absolu.

> Les quatre couleurs sont distinctes dans la visionneuse. Seul un doublon certain est masqué. L’image distante reste bloquée sans cacher le lien local. Le lien dans une phrase reste accessible.

[Web · `local-files`](../apps/web/src/local-files.test.ts) · [Navigateur · `answer-fidelity`](../e2e/answer-fidelity.e2e.ts) · [Navigateur · `generated-image`](../e2e/generated-image.e2e.ts)

<a name="499"></a>

### [#499 · Mobile](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/499) — Empêcher les chiffres de chevaucher les colonnes voisines dans les tableaux

Afficher les deux tableaux de l’essai sur 320, 390, 600, 768 et 1366 px, à 100 % et 150 % de taille de texte puis à 200 % de zoom navigateur. Contrôler chaque cellule et sa voisine, puis copier le nombre long.

> Aucun texte superposé ni largeur excessive de page. La copie contient exactement `123456789012345`. La valeur « 123,4 ms » conserve son intitulé et son unité. Un tableau large peut défiler horizontalement sur ordinateur.

[Web · `md-table`](../apps/web/src/md-table.test.ts) · [Navigateur · `answer-fidelity`](../e2e/answer-fidelity.e2e.ts)

## Exports portables et notifications

<a name="500"></a>

### [#500 · Exports](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/500) — Distinguer les messages directs des consignes automatiques ou planifiées

Exporter la même conversation en Markdown et en ZIP avec un message direct, les huit origines du protocole et une consigne d’équipe. Ajouter un bot nommé puis un bot supprimé.

> Seul le message direct porte « Toi ». Chaque origine est identifiable, y compris les anciennes relances d’objectif. L’ordre, le texte et les espaces sont préservés. Ajouter momentanément une origine au type fait échouer la compilation sans libellé.

[Web · `transcript-export`](../apps/web/src/transcript-export.test.ts) · [Web · `export`](../apps/web/src/export.test.ts) · [Web · `recherche-export`](../apps/web/src/recherche-export.test.ts)

<a name="501"></a>

### [#501 · Exports](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/501) — Réserver la coche de succès aux outils réellement terminés

Exporter en Markdown et en ZIP quatre opérations en attente, en cours, terminée et en échec. Faire avancer les deux premières puis exporter à nouveau.

> Dans le texte brut, « En attente », « En cours », « Terminé » et « Échec » sont distincts. Seule la réussite a une coche. L’ancien exemplaire conserve les états du premier export.

[Web · `transcript-export`](../apps/web/src/transcript-export.test.ts) · [Web · `recherche-export`](../apps/web/src/recherche-export.test.ts)

<a name="502"></a>

### [#502 · Archives](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/502) — Faire correspondre chaque chemin de fils.json au bon fichier Unicode du ZIP

Exporter les 19 fils du corpus initial et les cas additionnels avec titres identiques, accents composés et décomposés, accents de casse différente, lettre finale grecque et emoji au seuil de 60 caractères. Extraire sur Mac et lire par les deux écritures.

> Chaque entrée de `fils.json` mène à son fichier et à son identifiant, sans collision ni paire UTF-16 coupée. Sur un volume Mac, les deux écritures Unicode d’un nom pointent vers le même contenu.

[Web · `portable-archive`](../apps/web/test/portable-archive.test.ts) · [Navigateur · `portable-archive`](../e2e/portable-archive.e2e.ts) · [Web · `data-export`](../apps/web/src/data-export.test.ts)

<a name="503"></a>

### [#503 · Exports](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/503) — Éviter les noms de périphériques Windows dans les téléchargements et le ZIP

Télécharger les 13 fichiers Markdown et l’archive. Inspecter le nom proposé puis extraire avec l’Explorateur Windows. Répéter pour un nom déjà suffixé, un chiffre en exposant et une espace avant le point.

> Les noms de périphériques sont écartés même avant une extension. `COM11` reste intact. Tous les chemins du manifeste sont distincts et les fichiers extraits sont identiques octet par octet aux entrées correspondantes.

[Web · `portable-archive`](../apps/web/test/portable-archive.test.ts) · [Navigateur · `portable-archive`](../e2e/portable-archive.e2e.ts) · [Web · `recherche-export`](../apps/web/src/recherche-export.test.ts)

<a name="504"></a>

### [#504 · Bureau](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/504) — Rouvrir le fil demandé par une notification après un échec de chargement

Démarrer le bureau masqué. Cliquer sur un avis, interrompre le chargement, puis reprendre. Cliquer sur un second avant l’arrivée du script, fermer la fenêtre jusqu’à hibernation, rouvrir, puis changer manuellement de fil.

> Le dernier fil demandé l’emporte sur le premier, même après un incident. Une navigation volontaire ultérieure est conservée. Inclure un essai après une vraie suspension du poste.

[Electron · `desktop-wake`](../apps/desktop/test/desktop-wake.mjs) · [Bureau · `window-policy`](../apps/desktop/test/window-policy.test.ts)

<a name="505"></a>

### [#505 · Notifications](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/505) — Indiquer quand le bureau ne peut pas afficher la notification de test

Dans les réglages de notification sur ordinateur, solliciter cinq essais sans support, puis un refus asynchrone, une nouvelle tentative et une demande sans accusé.

> Un refus ou une absence de support produit une explication. Une demande sans retour est signalée comme non confirmée. Une acceptation invite à vérifier le centre de notifications. Aucun résultat ne garantit la lecture par le destinataire.

[Electron · `desktop-wake`](../apps/desktop/test/desktop-wake.mjs) · [Bureau · `notices`](../apps/desktop/test/notices.test.ts)

<a name="506"></a>

### [#506 · Bureau](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/506) — Signaler quand un réglage ne sera conservé que pendant la session

Dans un profil isolé, empêcher l’écriture de settings.json, changer l’anti-veille, réessayer avant puis après restauration des droits et relancer. Simuler aussi une interruption pendant l’écriture ou un dossier au lieu du fichier.

> La valeur s’applique à la session. Le bureau et les réglages l’indiquent jusqu’au succès. La dernière version valide résiste à l’interruption. Le redémarrage retrouve le dernier choix enregistré.

[Bureau · `notification-settings`](../apps/desktop/test/notification-settings.test.ts) · [Bureau · `ipc-guards`](../apps/desktop/test/ipc-guards.test.ts) · [Serveur · `app-update`](../apps/server/test/app-update.test.ts) · [Navigateur · `app-update`](../e2e/app-update.e2e.ts)

<a name="507"></a>

### [#507 · Bureau](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/507) — Préserver la sourdine des projets au-delà de la 500ᵉ entrée

Mettre 499, 500, 501 puis 600 projets en sourdine, sauf le témoin 502. Retirer et remettre le 501. Vérifier la liste dans le menu, le pont et le fichier relu. Produire des demandes pour les projets 1, 500, 501 et 502, fenêtre masquée, après hibernation puis au redémarrage.

> Pour la liste de 501, seul le 502 doit notifier. L’activation d’une exclusion supplémentaire au-delà de 4 096 est refusée avant l’écriture. Une lecture incomplète ne remplace jamais la liste précédente.

[Navigateur · `project-menu`](../e2e/project-menu.e2e.ts) · [Navigateur · `notifications-access`](../e2e/notifications-access.e2e.ts) · [Serveur · `push`](../apps/server/test/push.test.ts) · [Web · `push`](../apps/web/src/push.test.ts) · [Bureau · `notification-settings`](../apps/desktop/test/notification-settings.test.ts)

## Variantes, missions et lecture

<a name="508"></a>

### [#508 · Discussions](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/508) — Essayer deux approches depuis un ancien message en conservant le fil initial

Depuis la troisième consigne d’un fil, créer deux variantes. Ne cocher qu’un message de contexte. Recharger, envoyer chaque brouillon volontairement, accepter une modification et refuser l’autre. Comparer les résultats, revenir à la source puis supprimer une variante.

> Les permissions reviennent au mode supervisé. Le brouillon ne part pas seul. Chaque variante dispose d’un dossier distinct. La suite du fil, les binaires, l’index et le travail local sont préservés. Un point manquant est signalé.

[Serveur · `git`](../apps/server/test/git.test.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="509"></a>

### [#509 · Missions](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/509) — Conserver les critères de réussite du demandeur quand l’agent modifie son plan

Relier un critère à une réponse ou à un livrable. Le valider, faire réécrire le plan puis remplacer ce livrable.

> Auteur et critères sont conservés. Seules les preuves modifiées sont à revoir. Les versions antérieures disponibles restent consultables.

[Serveur · `mission-criteria`](../apps/server/test/mission-criteria.test.ts) · [Navigateur · `missions`](../e2e/missions.e2e.ts)

<a name="510"></a>

### [#510 · Missions](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/510) — Repérer deux agents qui prévoient de modifier les mêmes fichiers

Comparer deux missions sur le même fichier, dans des dossiers voisins ou sur deux branches isolées. Modifier les chemins depuis deux écrans.

> Les noms normalisés concordent et les résultats partiels sont signalés. Les propositions concurrentes restent séparées. Git ne change pas.

[Serveur · `mission-files`](../apps/server/test/mission-files.test.ts) · [Web · `missions/risk`](../apps/web/src/missions/risk.test.ts) · [Navigateur · `missions`](../e2e/missions.e2e.ts)

<a name="511"></a>

### [#511 · Utilisation](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/511) — Suivre un budget commun à une mission et à ses délégations

Fixer un budget avec délégations imbriquées. Ajouter des coûts en EUR et USD et un relevé sans prix. Modifier le plafond ailleurs.

> Chaque tour compte une fois. Les coûts inconnus restent explicites. Les alertes à 80 % et 100 % laissent le travail en cours.

[Serveur · `mission-budget`](../apps/server/test/mission-budget.test.ts) · [Navigateur · `missions`](../e2e/missions.e2e.ts)

<a name="512"></a>

### [#512 · Coordinateur](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/512) — Choisir une seule fois la prochaine mission à démarrer

Saturer deux places, choisir C avant A et B puis libérer les deux places. Refaire avec annulation ou archivage de C.

> C passe devant une seule fois. L’ordre normal reprend ensuite, sans doublon ni dépassement de capacité.

[Serveur · `coordinator`](../apps/server/test/coordinator.test.ts) · [Navigateur · `missions`](../e2e/missions.e2e.ts)

<a name="513"></a>

### [#513 · Discussions](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/513) — Retrouver les réponses importantes dans un carnet de projet

Ajouter 30 repères dans 10 fils. Chronométrer la recherche de cinq extraits ici puis dans Ctrl+K. Modifier une note depuis un autre onglet après avoir demandé son retrait. Restaurer le fil d’origine puis verrouiller le projet.

> Le carnet ne supprime pas la nouvelle version sans une nouvelle confirmation. Une révision différente, une source absente ou une vérification impossible sont distinguées. Les citations masquées au verrouillage et les notes privées ne partent pas vers l’agent.

[Web · `reading/notes`](../apps/web/src/reading/notes.test.ts) · [Navigateur · `reading`](../e2e/reading.e2e.ts) · [Navigateur · `git-review`](../e2e/git-review.e2e.ts)

<a name="514"></a>

### [#514 · Réponses](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/514) — Naviguer par section dans un long rapport de l’agent

Sur dix rapports tronqués, ouvrir le sommaire immédiatement, visiter trois sections dont deux homonymes, au clavier puis au toucher. Recevoir du texte pendant la navigation et revenir à la lecture.

> Le focus rejoint le bon titre, jamais un exemple dans le code. Au retour, le message reprend sa position visible à moins de 3 px près. Les réponses courtes ne changent pas.

[Web · `reading/report`](../apps/web/src/reading/report.test.ts) · [Navigateur · `reading`](../e2e/reading.e2e.ts)

<a name="515"></a>

### [#515 · Accessibilité](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/515) — Écouter une réponse sur l’appareil avec pause et reprise par paragraphe

Sans voix locale puis avec une voix locale, essayer dix réponses avec liste, tableau et code. Au clavier et avec un lecteur d’écran, mettre en pause, sauter un paragraphe, changer vitesse et voix, reprendre, verrouiller le projet ailleurs. Refaire avec des volontaires sur téléphone physique.

> Aucune lecture au chargement ou à distance. Le code est ignoré par défaut. La voix et la vitesse respectent le paragraphe sélectionné. Une interruption, un verrouillage ou un échec ne peuvent pas lancer la suite via un événement tardif.

[Web · `reading/report`](../apps/web/src/reading/report.test.ts) · [Navigateur · `reading`](../e2e/reading.e2e.ts)

<a name="516"></a>

### [#516 · Bureau](https://github.com/Moon-ItachiDEV/MoonAgentic/issues/516) — Limiter l’anti-veille aux périodes de travail ou à l’alimentation secteur

Activer le mode de travail sur secteur, lancer deux missions, débrancher puis rebrancher. Terminer l’une, puis l’autre. Désactiver, redémarrer et rétablir le réglage de départ.

> Une seule demande anti-veille, libérée sur batterie, à la fin du dernier travail ou à l’arrêt. Aucune modification du réglage par le système. Sur portable, comparer autonomie et reprise dans les conditions décrites dans le README.

[Bureau · `keep-awake`](../apps/desktop/test/keep-awake.test.ts) · [Bureau · `desktop-activity`](../apps/desktop/test/desktop-activity.test.ts) · [Electron · `desktop-wake`](../apps/desktop/test/desktop-wake.mjs)
