<p align="center">
  <img src="./apps/web/public/icon.svg" width="84" height="84" alt="Logo MoonAgentic" />
</p>

<h1 align="center">MoonAgentic</h1>

<p align="center">
  <strong>Le poste de pilotage local et open-source pour tes agents de code — du bureau au téléphone, 24h/24.</strong>
</p>

<p align="center">
  <a href="#démarrage-rapide"><strong>Démarrer</strong></a> ·
  <a href="#fonctionnalités">Fonctionnalités</a> ·
  <a href="#agents-pris-en-charge">Agents</a> ·
  <a href="#accès-distant-et-fonctionnement-24h24">Mobile &amp; 24h/24</a> ·
  <a href="#sécurité-et-confidentialité">Sécurité</a> ·
  <a href="#architecture-et-contribution">Architecture</a> ·
  <a href="./LICENSE">Licence MIT</a>
</p>

---

**MoonAgentic** réunit les agents de code déjà installés sur ta machine dans une seule interface rapide, pensée pour le bureau, l'iPad et le téléphone. Tu lances un fil isolé sur une branche git ou tu confies un projet entier à son coordinateur, puis tu suis l'avancement, relis les diffs, valides les demandes et fusionnes tes pull requests depuis n'importe quel appareil.

**Zéro cloud imposé, zéro abonnement intermédiaire :** MoonAgentic ne revend aucun jeton et ne voit jamais tes identifiants d'agent. Tout tourne localement sur Node.js et SQLite avec tes propres outils — **Claude Code**, **Codex**, **Antigravity**, **Cursor**, **Hermes** ou n'importe quel agent compatible **ACP**.

```mermaid
flowchart LR
  subgraph Devices["Tes écrans"]
    Desk["App bureau (Windows / Mac)"]
    Mobile["PWA Téléphone & iPad\nWeb Push · Widgets iPhone"]
  end

  subgraph Local["Ta machine (~/.moonagentic)"]
    Server["Serveur MoonAgentic\nNode.js · SQLite · Superviseur"]
    MCP["MCP · Mémoire · Artefacts\nGitHub · /lock"]
    Agents["Agents ACP locaux\nClaude Code · Codex · Antigravity\nCursor · Hermes · Custom"]
    Git["Worktrees & branches git isolés"]
  end

  Desk <-->|"HTTP / WebSocket (loopback)"| Server
  Mobile <-->|"HTTPS via Tailscale (ou LAN)\nAppairage par appareil"| Server
  Server <--> MCP
  Server <--> Agents
  Agents <--> Git
```

---

## Démarrage rapide

### Option 1 — App de bureau (Windows 11, macOS Apple Silicon)

L'app de bureau embarque le serveur et l'interface dans une fenêtre dédiée, avec une icône près de l'horloge (ou dans la barre de menus sur Mac). Aucune installation de Node.js ni de pnpm n'est requise.

1. Télécharge l'installeur dans les [Releases GitHub](https://github.com/Moon-ItachiDEV/MoonAgentic/releases) :
   - **Windows 11** : `MoonAgentic-<version>-windows-x64.exe`
   - **Mac Apple Silicon** : `MoonAgentic-<version>-mac-arm64.dmg`
2. Au premier lancement _(app pas encore signée par un certificat payant)_ :
   - **Windows** : SmartScreen → **Informations complémentaires** → **Exécuter quand même**.
   - **macOS** : clic droit sur l'app → **Ouvrir** (si macOS indique que l'app est endommagée : `xattr -cr /Applications/MoonAgentic.app`).
3. Fermer la fenêtre laisse le serveur et tes agents tourner en arrière-plan ; l'interface hiberne automatiquement au bout de 2 minutes en barre des tâches pour retomber à une consommation minimale de RAM et de CPU.

> Les **mises à jour** sont vérifiées et installées directement depuis l'app (déclenchables depuis ton ordinateur ou ton téléphone, en attendant la fin des fils actifs si tu le souhaites).

### Option 2 — Depuis les sources

Prérequis : **Node.js ≥ 22.18** _(Node 24 recommandé)_, **pnpm 10+** et **git**. En option : **[Tailscale](https://tailscale.com/download)** pour l'accès chiffré en HTTPS depuis ton téléphone.

```bash
git clone https://github.com/Moon-ItachiDEV/MoonAgentic.git
cd MoonAgentic
pnpm install
pnpm build
pnpm start
```

Ouvre le lien affiché dans le terminal (`http://127.0.0.1:4747/#token=…`).

### Option 3 — Essayer gratuitement sans compte ni clé API

```bash
node apps/server/src/bin.ts --demo
```

Démarre MoonAgentic avec deux agents simulés hors-ligne pour tester toute l'interface (streaming, cartes de décision, coordinateurs, revues, diffs commentés, artefacts, MCP et passage de relais).

---

## Fonctionnalités

### Tous tes agents, leurs modèles et leurs quotas

- **Multi-agents natif.** Change d'agent ou de modèle en plein fil avec relais d'historique, épingle tes favoris, règle le mode ou l'effort de raisonnement par modèle.
- **Modes d'autorisation par fil.** Choisis entre **Supervisé** _(demande avant chaque action)_, **Éditions auto** _(édite les fichiers du fil, demande avant toute commande)_ ou **Accès complet**.
- **Cartes de décision animées.** Permissions et questions interactives (`ask_question`) au-dessus du composer : raccourcis clavier (`1`–`9`, flèches, `Entrée`), aperçus de choix, repli **« Plus tard »** et repli automatique quand le clavier mobile monte.
- **Surligneur dans les réponses.** Les agents peuvent mettre en relief un ou deux mots clés avec quatre niveaux visuels (`==à noter==`, `==+prêt==`, `==!à surveiller==`, `==!!critique==`).
- **Suivi des quotas & bascule automatique.** Lecture des fenêtres d'utilisation (Claude, Codex, Antigravity/Gemini) et bascule automatique sur tes modèles de secours configurés dès qu'une limite d'abonnement est atteinte.

### Coordinateurs par projet et file de travail

- **Page Projet dédiée (`/p/<id>`).** Tous les fils du projet regroupés par état réel (**En attente**, **En cours**, **Inactif**, **Résolu**), avec épinglage, compteurs non lus et sourdine par projet.
- **Coordinateur optionnel par projet.** Relié à MoonAgentic via un pont MCP `stdio` interne limité au loopback (jeton d'amorçage à usage unique, borné au projet). Il ouvre et route les fils selon le rôle/type de travail, gère une file persistée de fils simultanés, remonte les résultats sans se réveiller inutilement et s'affiche côte à côte avec n'importe quel fil.

### Git, GitHub intégré et revues multi-modèles (`/revue`)

- **Isolation par worktree.** Chaque fil peut travailler sur sa propre branche et son propre worktree git (**Branche à part**), avec checkpoints automatiques avant chaque tour (**Revenir ici**).
- **Panneau Code & Revue locale.** Onglets **Modifications** (diffs lisibles, commentaires ancrés par ligne de code, annulation d'un fichier, décochage automatique des fichiers sensibles `.env`, `*.pem`, `*.key`, `.npmrc`…) et **Fichiers** (arborescence du fil avec recherche et prévisualisation).
- **Synchronisation Git & GitHub intégré.** Connexion GitHub directe dans les réglages (OAuth Device Flow, jeton scellé par le coffre-fort de l'OS — sans dépendre de `gh`) : clonage de dépôts, état face à la branche de base, **Synchroniser** ou **Demander à l'agent** en cas de conflit, création, suivi CI/conflits, reprise et fusion de pull requests en un clic.
- **Revues parallèles (`/revue`).** Fait relire une pull request simultanément par plusieurs modèles (Anthropic, OpenAI, Google), synthétise les constats et te laisse choisir les remarques à publier ou corriger.

### Artefacts interactifs (`publish_artifact`)

- Les agents peuvent publier des **pages HTML/SVG interactives, images ou PDF** via l'outil `publish_artifact`, même dans une discussion hors projet ou sans dépôt git.
- Chaque publication est **versionnée**, servie dans une vue **sandboxée** (CSP strict, ressources locales figées par version) et consultable d'un geste sur ordinateur, iPad et téléphone.

### Bots et Hermes

- Intégration dédiée à **Hermes** _(y compris son pont Discord)_ et création de **bots personnalisés** dans MoonAgentic : profil Hermes isolé, personnalité (`SOUL.md`), modèle, mémoire propre, permissions d'outils, routines planifiées (cron Hermes) et délégation entre bots (`send_to_bot`).

### Mémoire partagée, MCP, Skills et Composer

- **Mémoire unifiée.** Depuis **Réglages → Mémoire**, consulte et gère la mémoire partagée MoonAgentic (globale et par projet), les notes _auto-memory_ de Claude Code, les mémoires Hermes ainsi que la liaison `AGENTS.md` / `CLAUDE.md`.
- **Serveurs MCP centralisés.** Déclare tes serveurs MCP (`stdio` ou HTTP) une seule fois dans **Réglages → Serveurs MCP**, choisis les projets et rôles autorisés, tout en gardant les secrets (en-têtes et variables d'environnement) strictement sur ton serveur local, hors de la base SQLite.
- **Composer complet.** Commandes `/` (`/revue`, `/lock`, `/log`, commandes projet `.moonagentic/commands/*.md`, commandes d'agent), mentions `@` de fichiers (respectant `.gitignore`), skills `$`, pièces jointes images, file d'attente de messages modifiables pendant qu'un agent tourne, dictée vocale (HTTPS / `localhost`), recherche rapide (`Ctrl K` / `⌘ K`), jauge de contexte, export Markdown et export complet en ZIP.

### Téléphone, Web Push et Widgets iPhone

- **PWA réactive.** Interface pensée pour iOS et Android, battement de cœur WebSocket et reprise instantanée au réveil de l'écran ou au changement de réseau.
- **Appairage multi-appareils.** Ajoute un téléphone ou une tablette via un **code à usage unique de 8 caractères** _(valide 5 min)_ ou un **QR code**. Chaque appareil reçoit son propre jeton révocable indépendamment — le jeton principal de l'ordinateur ne le quitte jamais.
- **Notifications Web Push.** Chiffrées de bout en bout (VAPID / RFC 8291, implémentées en `node:crypto` pur), livrées même quand l'app est fermée ou l'écran verrouillé, avec heures silencieuses, réglages par catégorie et résumé quotidien.
- **Sourdine par appareil.** Le menu du projet permet de couper ses notifications sur cet appareil, y compris en arrière-plan sur le bureau et avec Web Push. Jusqu’à 4 096 projets peuvent être en sourdine. À cette limite, réactive un projet avant d’en couper un autre.
- **Widgets iPhone.** Script Scriptable prêt à l'emploi (`apps/web/public/widget-iphone.js` → `/api/widget`) affichant tes quotas, tes fils actifs/en attente et l'activité Hermes en lecture seule, sans jamais exposer les projets verrouillés.

---

## Agents pris en charge

MoonAgentic pilote n'importe quel agent installé et déjà connecté sur ta machine :

| Agent           | Connexion initiale     | Intégration                              |
| --------------- | ---------------------- | ---------------------------------------- |
| **Claude Code** | `claude` puis `/login` | Adaptateur ACP inclus                    |
| **Codex**       | `codex login`          | Adaptateur ACP inclus                    |
| **Antigravity** | `agy`                  | ACP natif (`agy acp`)                    |
| **Cursor**      | `agent login`          | ACP natif (`cursor-agent` / `agent acp`) |
| **Hermes**      | `hermes model`         | ACP natif (`hermes acp`)                 |
| **Autre (ACP)** | Selon l'agent          | Ajouté dans **Réglages → Agents**        |

---

## Accès distant et fonctionnement 24h/24

### Téléphone et PC distant via Tailscale (recommandé)

[Tailscale](https://tailscale.com/download) te donne une adresse **HTTPS chiffrée** privée entre tes appareils sans ouvrir aucun port sur ta box — indispensable pour **Web Push** et la **dictée vocale**.

1. Installe Tailscale sur la machine qui fait tourner MoonAgentic _(PC principal ou mini-PC)_ et sur ton téléphone, avec le même compte.
2. Lance MoonAgentic normalement _(il écoute sur `127.0.0.1:4747`)_.
3. Publie le port sur ton tailnet privé une fois pour toutes :

   ```bash
   tailscale serve --bg 4747
   ```

   _(Sous Windows PowerShell si `tailscale` n'est pas dans le `PATH` : `& "C:\Program Files\Tailscale\tailscale.exe" serve --bg 4747`.)_

4. Ouvre **Réglages → Accès distant** sur l'ordinateur : scanne le QR code ou saisis le code d'appairage sur ton téléphone, puis ajoute la page à l'écran d'accueil.

> **N'utilise jamais `tailscale funnel`** : il exposerait ton serveur sur Internet public. L'écran **Accès distant** t'avertit automatiquement si un funnel est détecté.

### Réseau local uniquement (sans Tailscale)

```bash
node apps/server/src/bin.ts --host 0.0.0.0
```

Le trafic LAN n'est pas chiffré : réserve cette option à un réseau privé de confiance _(Web Push et dictée vocale ne sont pas disponibles en HTTP non chiffré)_.

### Options CLI et variables d'environnement

Utilisables via `pnpm start -- <options>` ou `node apps/server/src/bin.ts <options>` :

| Option CLI / Variable                      | Défaut           | Rôle                                                                                               |
| ------------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------- |
| `--port <n>` / `MOONAGENTIC_PORT`          | `4747`           | Port HTTP/WebSocket (`0` choisit un port libre ; également lu par Vite et l'app bureau).           |
| `--host <addr>`                            | `127.0.0.1`      | Interface d'écoute (`0.0.0.0` pour le LAN).                                                        |
| `--data-dir <chemin>` / `MOONAGENTIC_HOME` | `~/.moonagentic` | Dossier privé contenant la base SQLite, les jetons, worktrees, artefacts, journaux et sauvegardes. |
| `--demo`                                   | désactivé        | Active deux agents simulés hors-ligne pour tester gratuitement toute l'interface.                  |
| `--dev`                                    | désactivé        | Mode développement sans superviseur, agents de démo actifs, front servi par Vite (`5173`).         |
| `MOONAGENTIC_ALLOWED_HOSTS`                | vide             | Liste d'hôtes supplémentaires autorisés (séparés par virgules) pour un reverse proxy personnel.    |
| `MOONAGENTIC_TRAY_HIBERNATE_MS`            | `120000`         | Délai avant hibernation du renderer Electron fenêtre fermée (`0` pour désactiver).                 |
| `MOONAGENTIC_DEV_HOST`                     | `127.0.0.1`      | Hôte d'écoute du serveur Vite lancé par `pnpm dev`.                                                |
| `MOONAGENTIC_REDACT_STDOUT`                | auto             | Force (`1`) ou désactive (`0`) le masquage des jetons sur `stdout` du superviseur.                 |

### Fiabilité en continu et maîtrise de la RAM

- **Superviseur, journaux et sauvegardes.** Le superviseur relance automatiquement le serveur après crash _(backoff exponentiel)_, conserve 14 jours de journaux rotatifs jetons masqués dans `~/.moonagentic/logs/` et crée chaque jour une sauvegarde SQLite atomique dans `~/.moonagentic/backups/` _(7 jours gardés)_.
  - _Restaurer une sauvegarde :_ arrête MoonAgentic, remplace `~/.moonagentic/state.sqlite` par la copie choisie et supprime les fichiers `state.sqlite-wal` et `state.sqlite-shm` voisins.
- **Garde-fous mémoire et anti-blocage.** Veille automatique des agents inactifs, pool borné, plafond global de tours simultanés réglable dans **Réglages → Coordinateur**, réglages mémoire & diagnostic en direct (`/log`), arrêt forcé des agents figés, compactage SQLite progressif et détection automatique des mises à jour sans écran blanc.
- **Laisser tourner un mini-PC.** Le plus simple est l'**app de bureau** avec **Lancer avec Windows / Ouvrir à la connexion** et **Empêcher la mise en veille** activés. Sur un serveur Linux sans interface, un service utilisateur `systemd` avec `loginctl enable-linger` tourne sans session ouverte.

### Mise en veille du bureau

Dans le menu près de l’horloge, **Empêcher la mise en veille** sert d’interrupteur général. Décoche-le pour laisser la machine dormir sans perdre le mode choisi. Sous **Quand empêcher la veille**, sélectionne la période qui convient. Pour retrouver le comportement initial, sélectionne **Tant que l’application est ouverte** et rétablis la position initiale de l’interrupteur.

| Période                            | Quand le bureau demande de rester éveillé                                                                                        |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Tant que l’application est ouverte | Même fenêtre fermée, tant que MoonAgentic tourne.                                                                                |
| Pendant le travail                 | Au moins un fil est en cours d’exécution. Une demande qui attend ta réponse ou un travail planifié pour plus tard ne suffit pas. |
| Sur secteur uniquement             | La machine signale une alimentation secteur, même sans mission.                                                                  |
| Pendant le travail sur secteur     | Un fil est actif et le secteur est confirmé.                                                                                     |

Les deux modes liés au secteur laissent la veille possible quand la source d’alimentation est inconnue. Un changement de source conserve le mode choisi. Le menu indique la raison de l’état actuel lorsque la session est déverrouillée. Quitter MoonAgentic libère sa demande. La fermeture du capot, une batterie faible ou une politique système peuvent toujours provoquer une mise en veille.

Sur **Windows**, le bureau demande aussi de garder l’écran allumé pour couvrir la veille moderne. Cela peut peser sur l’autonomie. Pour une mise à jour en mode permanent, un relais Windows peut maintenir cette demande pendant quinze minutes, le temps de remplacer l’application. Sur **macOS**, le bureau demande d’empêcher la suspension de l’application et l’écran peut s’éteindre. Une exécution de développement sous Linux utilise la même demande Electron et dépend du gestionnaire d’énergie de la session.

---

## Sécurité et confidentialité

MoonAgentic est conçu pour **une seule personne, sur ses propres machines**. Toutes tes données restent dans `~/.moonagentic/` _(droits restreints à ton utilisateur)_ :

- `state.sqlite` — base SQLite (WAL) des projets, fils, appareils appairés, abonnements push et réglages
- `token` — jeton principal local _(ne quitte jamais la machine)_
- `worktrees/` — worktrees git isolés des fils actifs
- `attachments/` & `artifacts/` — images jointes et artefacts publiés versionnés
- `logs/` & `backups/` — journaux rotatifs (14 j) et sauvegardes SQLite quotidiennes (7 j)

### Protections intégrées

- **Verrouillage de projets (`/lock`).** Protège un ou plusieurs projets sensibles par un code PIN à 6 chiffres (haché, limité contre le brute-force) : tant qu'ils sont verrouillés, leurs fils, historiques, recherches, pièces jointes, artefacts, branches git, serveurs MCP dédiés et entrées de widgets disparaissent de tous les écrans, et les dossiers/dépôts git qui se chevauchent sont verrouillés ensemble.
- **Cloisonnement réseau & navigateur.** Écoute sur `127.0.0.1` par défaut, authentification obligatoire sur HTTP et WebSocket, jetons distincts et révocables par appareil appairé, protection anti-CSWSH/CORS et contrôle d'hôtes (`Host` / `Origin`).
- **Secrets isolés.** Jeton GitHub scellé par le coffre-fort du système, secrets des serveurs MCP stockés hors de la base SQLite et de ses sauvegardes, jamais renvoyés au navigateur, et variables sensibles filtrées avant lancement de chaque processus d'agent.
- **Défense contre les dépôts et contenus piégés.** Les lectures git neutralisent les directives dangereuses (`core.fsmonitor`, diff externe, `textconv`) et interdisent toute sortie de répertoire (liens symboliques compris). Les artefacts HTML sont servis en sandbox CSP strict ; les réponses Markdown sont nettoyées par DOMPurify ; les images jointes sont vérifiées par signature binaire _(SVG refusé)_.

### Ce qu'il faut garder en tête

- **Un agent agit avec tes droits système.** Il n'y a pas de conteneur/VM autour de l'agent : utilise le mode **Supervisé** sur un dépôt inconnu et ne branche que des serveurs MCP de confiance.
- **Un dépôt local contient du code exécutable.** Ses hooks git, filtres LFS et scripts s'exécutent dès qu'un agent y lance une commande ou un commit.
- **Modèle mono-utilisateur.** Quiconque détient le jeton d'un appareil appairé (ou un accès administrateur local à `~/.moonagentic`) peut piloter tes agents.

---

## Architecture et contribution

Les correctifs ciblés, issues et PR sont les bienvenus. Le dépôt est un monorepo **pnpm** en **4 paquets** + une suite E2E Playwright :

| Dossier             | Rôle                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `packages/protocol` | Types partagés et schémas de validation Zod (messages WS, snapshots, quotas, mémoire, rôles). |
| `apps/server`       | Serveur Node.js TypeScript natif (`node:http`, `node:sqlite`, `ws`, ACP, MCP, Web Push, Git). |
| `apps/web`          | Interface React 19 + Vite 8 (bureau, iPad et PWA mobile avec chargement à la demande).        |
| `apps/desktop`      | Coquille Electron (Windows / macOS) avec icône barre des tâches, hibernation et auto-update.  |
| `e2e`               | Tests navigateur Playwright contre l'app construite et le serveur réel avec agents de démo.   |

### Commandes utiles

```bash
pnpm dev                                  # serveur (--dev + démo) + Vite sur http://127.0.0.1:5173
pnpm test                                 # suite unitaire et d'intégration (Vitest)
pnpm lint                                 # Oxlint + Prettier
pnpm typecheck                            # vérification TypeScript sur les 4 paquets
pnpm build                                # build de production Vite (apps/web/dist)
pnpm e2e                                  # suite Playwright complète (après pnpm build)
pnpm perf                                 # cinq parcours instrumentés (après pnpm build)
pnpm agents:bench                         # comparaison locale sur traces synthétiques
pnpm --filter @moonagentic/desktop dev    # lancer l'app bureau Electron depuis le clone
```

Le [guide de validation de l’audit](docs/validation-audit.md) regroupe 94 scénarios, les résultats attendus et les liens vers les tests à rejouer. Il précise aussi les vérifications à faire sur un appareil physique.

Le [protocole de performance](bench/performance/README.md) détaille les comparaisons entre versions, les témoins et la simulation de latence. La [comparaison des agents](bench/agents/README.md) utilise des missions figées et des traces locales.

### Publier une version bureau

Incrémente `version` dans `apps/desktop/package.json`, puis pousse le tag `v<version>` (`git tag v0.1.33 && git push origin v0.1.33`). Le workflow GitHub Actions **Desktop** compile les installeurs Windows et macOS et les attache à la Release.

---

## Licence

[MIT](./LICENSE)
