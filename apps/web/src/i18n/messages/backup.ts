import { chooser, translator } from "../text.ts";

export const messages = {
  copiesDeviceCantShown: [
    "Impossible d’afficher les copies de cet appareil.",
    "The copies on this device can’t be shown.",
  ],
  operationCancelledOriginalsUntouched: [
    "Opération annulée. Les originaux sont intacts.",
    "Operation cancelled. The originals are untouched.",
  ],
  storageUnavailable: ["Stockage indisponible.", "Storage unavailable."],
  preparing: ["Préparation · {1} / {2}", "Preparing · {1} / {2}"],
  noThreadAvailable: ["Aucun fil disponible.", "No thread available."],
  threadNoLongerAvailable: ["Un fil n’est plus disponible.", "A thread is no longer available."],
  computingFingerprints: ["Calcul des empreintes…", "Computing the fingerprints…"],
  projectLockedThreadNoLonger: [
    "Un projet est verrouillé ou un fil n’est plus accessible.",
    "A project is locked or a thread is no longer accessible.",
  ],
  keepSha256FingerprintSeparately: [
    "Conserve cette empreinte SHA-256 séparément du ZIP pour vérifier sa provenance. ",
    "Keep this SHA-256 fingerprint separately from the ZIP to verify where it came from. ",
  ],
  chooseMoonagenticZip64Mib: [
    "Choisis un ZIP MoonAgentic de 64 Mio maximum.",
    "Choose a MoonAgentic ZIP of 64 MiB at most.",
  ],
  checking: ["Contrôle · {1} / {2}", "Checking · {1} / {2}"],
  checkingAgain: ["Nouvelle vérification…", "Checking again…"],
  referenceNoLongerAvailableCheck: [
    "Une référence n’est plus disponible. Vérifie la simulation.",
    "A reference is no longer available. Check the simulation.",
  ],
  encryptingProfile: ["Chiffrement du profil…", "Encrypting the profile…"],
  copyImportedIntoSeparateProfile: [
    "Copie importée dans un profil distinct. Aucun original remplacé.",
    "Copy imported into a separate profile. No original replaced.",
  ],
  reviewBackup: ["Relire la sauvegarde", "Review the backup"],
  localZipNotEncryptedFiles: [
    "ZIP local non chiffré. Fichiers numérotés et indices sensibles masqués automatiquement. Vérifie chaque copie. Les éléments sensibles détectés seront aussi masqués à la création.",
    "Local ZIP, not encrypted. Files are numbered and sensitive clues hidden automatically. Check each copy. Sensitive items that are detected will also be hidden when the ZIP is created.",
  ],
  createVerifiableZip: ["Créer le ZIP vérifiable", "Create the verifiable ZIP"],
  backups: ["Sauvegardes", "Backups"],
  cancelOperation: ["Annuler l’opération", "Cancel the operation"],
  createArchive: ["Créer une archive", "Create an archive"],
  accessibleThreadsCopiedMarkdownProject: [
    "Les fils accessibles sont copiés en Markdown. Les noms des projets, chemins de travail et identifiants sont exclus de l’index. Le texte peut contenir des informations privées.",
    "Accessible threads are copied as Markdown. Project names, working paths and identifiers are left out of the index. The text may contain private information.",
  ],
  backupContents: ["Contenu de la sauvegarde", "Backup contents"],
  v1ConversationsOnly: ["V1 · Discussions seules", "V1 · Conversations only"],
  v2ConversationsAnonymousProjectGroups: [
    "V2 · Discussions et groupes de projets anonymes",
    "V2 · Conversations and anonymous project groups",
  ],
  v3ConversationsGroupsTheme: [
    "V3 · Discussions, groupes et thème",
    "V3 · Conversations, groups and theme",
  ],
  prepareBackup: ["Préparer la sauvegarde", "Prepare the backup"],
  verifyRestore: ["Vérifier et restaurer", "Verify and restore"],
  chooseMoonagenticZipHasNot: [
    "Choisis un ZIP de MoonAgentic non recompressé. Limite de 64 Mio et 2 000 fils. Sans empreinte de référence, le contrôle interne seul ne garantit pas la provenance.",
    "Choose a MoonAgentic ZIP that has not been recompressed. Limit of 64 MiB and 2,000 threads. Without a reference fingerprint, the internal check alone does not guarantee where it came from.",
  ],
  zipVerify: ["ZIP à vérifier", "ZIP to verify"],
  referenceSha256FingerprintOptional: [
    "Empreinte SHA-256 de référence (facultative)",
    "Reference SHA-256 fingerprint (optional)",
  ],
  readingInventory: ["Lecture de l’inventaire…", "Reading the inventory…"],
  verifyOpenReadOnly: ["Vérifier et ouvrir en lecture seule", "Verify and open read-only"],
  readingProfilesDevice: ["Profils de lecture sur cet appareil", "Reading profiles on this device"],
  encryptedProfile: ["Profil chiffré", "Encrypted profile"],
  opening: ["Ouverture…", "Opening…"],
  readProfile: ["Lire le profil", "Read the profile"],
  deleteProfile: ["Supprimer le profil", "Delete the profile"],
  keepProfile: ["Garder le profil", "Keep the profile"],
  deleting: ["Suppression…", "Deleting…"],
  localProfileDeleted: ["Profil local supprimé.", "Local profile deleted."],
  confirmLocalDeletion: ["Confirmer la suppression locale", "Confirm local deletion"],
  closeProfile: ["Fermer le profil", "Close the profile"],
  cancelRestore: ["Annuler la restauration", "Cancel the restore"],
  formatSha256FingerprintsVerified: [
    "Format {1} · empreintes SHA-256 vérifiées",
    "Format {1} · SHA-256 fingerprints verified",
  ],
  oldExportCrcOnlyCan: [
    "Ancien export · CRC uniquement. Lecture possible, import désactivé.",
    "Old export · CRC only. It can be read, import is disabled.",
  ],
  agentSessionsAttachmentsPermissionsKeys: [
    "{1} {2} Les sessions d’agents, pièces jointes, droits et clés ne sont pas restaurés.",
    "{1} {2} Agent sessions, attachments, permissions and keys are not restored.",
  ],
  projectGroupsIncluded: ["Groupes de projets inclus.", "Project groups included."],
  noProjectReferences: ["Sans références de projets.", "No project references."],
  themeIncluded: ["Thème inclus.", "Theme included."],
  noSettings: ["Sans réglages.", "No settings."],
  zipFileFingerprint: ["Empreinte du fichier ZIP", "ZIP file fingerprint"],
  savedConversation: ["Discussion sauvegardée", "Saved conversation"],
  thread: ["Fil {1}{2}", "Thread {1}{2}"],
  group: [" · Groupe ", " · Group "],
  group2: ["Groupe {1}{2}", "Group {1}{2}"],
  projectUnavailable: ["projet indisponible", "project unavailable"],
  readOnlyContent: ["Contenu en lecture seule", "Read-only content"],
  readingPassphrase: ["Phrase de lecture{1}", "Reading passphrase{1}"],
  n12CharactersMinimum: [" · 12 caractères minimum", " · 12 characters minimum"],
  prepareNewProfile: ["Préparer un nouveau profil", "Prepare a new profile"],
  referencesLocalBookmarksTheyAdd: [
    "Les références sont des repères locaux. Elles n’ajoutent aucun fil aux projets et n’autorisent aucun accès. Tu peux conserver les groupes sans les relier.",
    "References are local bookmarks. They add no thread to your projects and grant no access. You can keep the groups without linking them.",
  ],
  groupLink: ["Groupe à relier", "Group to link"],
  linked: [" · relié", " · linked"],
  referenceComputer: ["Référence sur ce poste", "Reference on this computer"],
  applyThemeCopy: ["Appliquer le thème {1} à la copie", "Apply the {1} theme to the copy"],
  dark: ["sombre", "dark"],
  light: ["clair", "light"],
  system: ["système", "system"],
  simulateImport: ["Simuler l’import", "Simulate the import"],
  unlinkedGroupsDestinationConflictsUnavailable: [
    "Groupes sans lien · {1}. Conflits de destination · {2}. Projets indisponibles · {3}.",
    "Unlinked groups · {1}. Destination conflicts · {2}. Unavailable projects · {3}.",
  ],
  chooseDifferentProjectEachLinked: [
    "Choisis un projet distinct pour chaque groupe relié.",
    "Choose a different project for each linked group.",
  ],
  themeDifferentAppsCurrentSetting: [
    "Le thème est différent. Le réglage actuel de l’application reste inchangé.",
    "The theme is different. The app’s current setting stays unchanged.",
  ],
  noOriginalReplacedNoCall: [
    "Aucun original remplacé. Aucun appel à un agent.",
    "No original replaced. No call to an agent.",
  ],
  copyStaysEncryptedBrowsersStorage: [
    "La copie reste chiffrée dans le stockage de ce navigateur jusqu’à sa suppression. Conserve ta phrase de lecture. Elle ne peut pas être récupérée.",
    "The copy stays encrypted in this browser’s storage until it is deleted. Keep your reading passphrase. It cannot be recovered.",
  ],
  importIntoEmptyProfile: ["Importer dans un profil vierge", "Import into an empty profile"],
  indexInventoryCantRead: [
    "Index ou inventaire illisible.",
    "The index or the inventory can’t be read.",
  ],
  backupCanHold12: [
    "Une sauvegarde peut contenir de 1 à 2 000 fils.",
    "A backup can hold from 1 to 2,000 threads.",
  ],
  backupLargerThan64Mib: ["Cette sauvegarde dépasse 64 Mio.", "This backup is larger than 64 MiB."],
  filsJsonIndexMissing: ["Index fils.json absent.", "The fils.json index is missing."],
  unknownBackupVersionUseCompatible: [
    "Version de sauvegarde inconnue. Utilise une version compatible de MoonAgentic.",
    "Unknown backup version. Use a compatible version of MoonAgentic.",
  ],
  missingChangedExtraFilesSha: [
    "Fichiers absents, modifiés ou supplémentaires (SHA-256) · ",
    "Missing, changed or extra files (SHA-256) · ",
  ],
  overallFingerprintDifferentNoCopy: [
    "L’empreinte globale diffère. Aucune copie ouverte.",
    "The overall fingerprint is different. No copy opened.",
  ],
  indexDoesNotMatchContents: [
    "L’index ne correspond pas au contenu du ZIP.",
    "The index does not match the contents of the ZIP.",
  ],
  invalidBackupTheme: ["Thème de la sauvegarde invalide.", "Invalid backup theme."],
  missingRepeatedConversation: [
    "Discussion absente ou répétée.",
    "Missing or repeated conversation.",
  ],
  inconsistentProjectReference: [
    "Référence de projet incohérente.",
    "Inconsistent project reference.",
  ],
  wrongPassphraseDamagedProfile: [
    "Phrase incorrecte ou profil endommagé.",
    "Wrong passphrase or damaged profile.",
  ],
  storageDeviceUnavailable: [
    "Stockage de cet appareil indisponible.",
    "Storage on this device is unavailable.",
  ],
  storageUseAnotherWindow: [
    "Stockage occupé dans une autre fenêtre.",
    "Storage is in use in another window.",
  ],
  profileUnavailableRunSimulationAgain: [
    "Profil indisponible. Recommence la simulation.",
    "Profile unavailable. Run the simulation again.",
  ],
  importCancelledStorageFull: [
    "Import annulé ou stockage plein.",
    "Import cancelled or storage full.",
  ],
  profileNoLongerExistsDevice: [
    "Ce profil n’existe plus sur cet appareil.",
    "This profile no longer exists on this device.",
  ],
  incompleteArchiveIncompatibleZipFormat: [
    "Archive incomplète ou format ZIP incompatible.",
    "Incomplete archive or incompatible ZIP format.",
  ],
  fileDoesNotContainUtf: [
    "Un fichier ne contient pas du texte UTF-8.",
    "A file does not contain UTF-8 text.",
  ],
  ambiguousFileNamePathNot: [
    "Nom de fichier ambigu ou chemin non autorisé dans le ZIP.",
    "Ambiguous file name or path not allowed in the ZIP.",
  ],
  damagedFilesCrc: ["Fichiers altérés (CRC) · ", "Damaged files (CRC) · "],
} as const;
export const backupText = translator(messages);

/** Singular, then plural, in each language. */
export const plurals = {
  readOnlyThreads: [
    ["Lecture seule · {1} fil", "Lecture seule · {1} fils"],
    ["Read only · {1} thread", "Read only · {1} threads"],
  ],
  simulationThreadsAddEmptyProfile: [
    [
      "Simulation · {1} fil à ajouter au profil vierge",
      "Simulation · {1} fils à ajouter au profil vierge",
    ],
    [
      "Simulation · {1} thread to add to the empty profile",
      "Simulation · {1} threads to add to the empty profile",
    ],
  ],
} as const;
export const backupCount = chooser(plurals);
