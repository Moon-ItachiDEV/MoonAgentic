import { chooser, translator } from "../text.ts";

export const messages = {
  versionSaved: ["Version {1} enregistrée.", "Version {1} saved."],
  projectsTemplatesDevice: [
    "Modèles de ce projet sur cet appareil",
    "This project’s templates on this device",
  ],
  onlyTemplateSavedDeviceCheck: [
    "Seul le modèle est enregistré sur cet appareil. Vérifie que le texte fixe ne contient aucune donnée sensible. Les valeurs saisies restent dans cette fenêtre jusqu’à l’insertion.",
    "Only the template is saved on this device. Check that the fixed text holds no sensitive data. The values you enter stay in this window until they are inserted.",
  ],
  templateVersion: ["Modèle et version", "Template and version"],
  newMessage: ["Nouveau depuis ce message", "New from this message"],
  newForm: ["Nouveau formulaire", "New form"],
  defineTemplateV: ["Définir le modèle · v{1}", "Define the template · v{1}"],
  missionName: ["Nom de la mission", "Mission name"],
  instruction: ["Consigne", "Instruction"],
  reviewBranchCibleBranche: [
    "Relis la branche {{cible:branche}}.",
    "Review the branch {{cible:branche}}.",
  ],
  selectPassageReplaceInstructionThen: [
    "Sélectionne le passage à remplacer dans la consigne puis ajoute un paramètre. Réutilise les mêmes accolades dans les autres champs.",
    "Select the passage to replace in the instruction, then add a parameter. Use the same braces again in the other fields.",
  ],
  parameterName: ["Nom du paramètre", "Parameter name"],
  parameterType: ["Type du paramètre", "Parameter type"],
  optional: ["Facultatif", "Optional"],
  addParameter: ["Ajouter le paramètre", "Add the parameter"],
  prerequisites: ["Prérequis", "Prerequisites"],
  expectedDeliverable: ["Livrable attendu", "Expected deliverable"],
  saveVersion: ["Enregistrer la version {1}", "Save version {1}"],
  confirmDeletion: ["Confirmer la suppression", "Confirm the deletion"],
  deleteVersion: ["Supprimer cette version", "Delete this version"],
  prepareMissionV: ["Préparer la mission · v{1}", "Prepare the mission · v{1}"],
  messageInsert: ["Message à insérer", "Message to insert"],
  messageLongerThanDraftAllows: [
    "Le message dépasse la capacité du brouillon.",
    "The message is longer than the draft allows.",
  ],
  checkFileSkillMentionsBefore: [
    "Vérifie les mentions de fichiers et de skills avant l’envoi. Tu pourras encore modifier le brouillon.",
    "Check the file and skill mentions before sending. You can still edit the draft.",
  ],
  replaceDraft: ["Remplacer le brouillon", "Replace the draft"],
  insertIntoDraft: ["Insérer dans le brouillon", "Insert into the draft"],
  connectionInterruptedResumeTransferWhen: [
    "Connexion interrompue. Reprends le transfert quand tu seras prêt.",
    "Connection interrupted. Resume the transfer when you are ready.",
  ],
  transferPausedCanResumeAttachment: [
    "Transfert suspendu. Tu peux reprendre la pièce.",
    "Transfer paused. You can resume this attachment.",
  ],
  attachmentsKeptDevice: [
    "Pièces conservées sur cet appareil.",
    "Attachments kept on this device.",
  ],
  attachmentReceivedHostAddedDraft: [
    "Pièce reçue par l’hôte et jointe au brouillon. Relis le message pour l’envoyer.",
    "Attachment received by the host and added to the draft. Read the message again to send it.",
  ],
  attachmentRemoved: ["Pièce retirée.", "Attachment removed."],
  localCopyRemovedHostWill: [
    "Copie locale retirée. L’hôte supprimera les éventuels fragments à expiration.",
    "Local copy removed. The host will delete any fragments when they expire.",
  ],
  deviceResumeHand: ["Sur cet appareil · reprise manuelle", "On this device · resume by hand"],
  attachmentsChosenHereStayBrowser: [
    "Les pièces choisies ici restent 24 h dans ce navigateur, sans chiffrement supplémentaire. Limite de 50 pièces et {1} sur cet appareil.",
    "Attachments chosen here stay in this browser for 24 h, without extra encryption. Limit of 50 attachments and {1} on this device.",
  ],
  resumingTransfersFileHostVideo: [
    "La reprise transfère le fichier à l’hôte. Pour une vidéo, elle transfère l’original sans extraire d’images. Utilise « Scénario vidéo » pour limiter le partage. La reconnexion seule ne transfère rien.",
    "Resuming transfers the file to the host. For a video, it transfers the original without extracting images. Use “Video scenario” to limit what is shared. Reconnecting alone transfers nothing.",
  ],
  localStorage: ["Stockage local · {1} sur {2}", "Local storage · {1} of {2}"],
  addLocalQueue: ["Ajouter à la file locale", "Add to the local queue"],
  pause: ["Suspendre", "Pause"],
  expires: ["{1} · expiration {2}", "{1} · expires {2}"],
  bytesConfirmedHost: ["Octets confirmés par l’hôte", "Bytes confirmed by the host"],
  addedDraftCanRemoveMessage: [
    "Jointe au brouillon. Tu peux la retirer depuis le message.",
    "Added to the draft. You can remove it from the message.",
  ],
  transferResume: ["Transférer ou reprendre", "Transfer or resume"],
  removeQueue: ["Retirer de la file", "Remove from the queue"],
  backDraft: ["Revenir au brouillon", "Back to the draft"],
  imageKept: ["Image retenue · {1}", "Image kept · {1}"],
  goBack: ["Revenir à {1}", "Go back to {1}"],
  removeImage: ["Retirer l’image", "Remove the image"],
  hideArea: ["Masquer une zone", "Hide an area"],
  undoLastMask: ["Annuler le dernier masque", "Undo the last mask"],
  left: ["Gauche", "Left"],
  top: ["Haut", "Top"],
  width: ["Largeur", "Width"],
  height: ["Hauteur", "Height"],
  applyMask: ["Appliquer le masque", "Apply the mask"],
  discardArea: ["Abandonner la zone", "Discard the area"],
  videoCantReadTryFormat: [
    "Vidéo illisible. Essaie un format reconnu par ce navigateur.",
    "This video can’t be read. Try a format this browser supports.",
  ],
  noImageAvailableMomentChoose: [
    "Image indisponible à cet instant. Choisis un autre repère.",
    "No image available at this moment. Choose another point.",
  ],
  missingImage: ["image absente", "missing image"],
  specified: ["À préciser", "To be specified"],
  localPreparation: ["Préparation locale", "Local preparation"],
  videoSoundStayDeviceOnly: [
    "La vidéo et le son restent sur cet appareil. Seules les images retenues seront transférées à l’hôte si tu les ajoutes. Aucun message ne sera envoyé.",
    "The video and the sound stay on this device. Only the images you keep will be transferred to the host if you add them. No message will be sent.",
  ],
  localVideo: ["Vidéo locale", "Local video"],
  scenarioPlayer: ["Lecteur du scénario", "Scenario player"],
  momentSeconds: ["Instant en secondes", "Moment in seconds"],
  goMoment: ["Aller à cet instant", "Go to this moment"],
  replace: ["Remplacer", "Replace"],
  missingImage2: ["Image absente", "Missing image"],
  removeAttachmentsDraftMakeRoom: [
    "Retire des pièces dans le brouillon pour faire de la place.",
    "Remove attachments from the draft to make room.",
  ],
  fillThreeDescriptionsChooseLeast: [
    "Complète les trois descriptions et choisis au moins une image.",
    "Fill in the three descriptions and choose at least one image.",
  ],
  iCheckedImagesMasksApplied: [
    "J’ai vérifié les images et les masques appliqués",
    "I checked the images and the masks applied",
  ],
  applyDiscardCurrentAreaBefore: [
    "Applique ou abandonne la zone en cours avant de transférer les images.",
    "Apply or discard the current area before transferring the images.",
  ],
  videoScenario: ["Scénario vidéo\n\n", "Video scenario\n\n"],
  transferImagesCompleteDraft: [
    "Transférer les images et compléter le brouillon",
    "Transfer the images and complete the draft",
  ],
  beforeDictate: ["Avant de dicter", "Before you dictate"],
  botVocabulary: ["Lexique du bot", "Bot vocabulary"],
  reviewDictation: ["Relire la dictée", "Review the dictation"],
  browserOffersSpeechRecognitionMay: [
    "Ton navigateur propose la reconnaissance vocale. Il peut envoyer l’audio à son fournisseur. MoonAgentic ne connaît pas la destination exacte et ne conserve aucun enregistrement.",
    "Your browser offers speech recognition. It may send the audio to its provider. MoonAgentic does not know the exact destination and keeps no recording.",
  ],
  speechRecognitionNotAvailableBrowser: [
    "La reconnaissance vocale n’est pas disponible dans ce navigateur ou sur cette connexion.",
    "Speech recognition is not available in this browser or on this connection.",
  ],
  editableTranscript: ["Transcription éditable", "Editable transcript"],
  insertReference: ["Insérer comme référence @", "Insert as an @ reference"],
  ignoreTerm: ["Ignorer ce terme", "Ignore this term"],
  dictatedCommandWillStayText: [
    "La commande dictée restera du texte dans le brouillon.",
    "The dictated command will stay as text in the draft.",
  ],
  textInsert: ["Texte à insérer", "Text to insert"],
  restoreDictation: ["Rétablir la dictée", "Restore the dictation"],
  insertDictation: ["Insérer la dictée", "Insert the dictation"],
  transcriptMayWrongBeforeSending: [
    "La transcription peut se tromper. Avant de l’envoyer, relis-la et insère-la dans le brouillon. Pour tes termes personnels, ouvre « Ajouter » puis « Lexique du bot ».",
    "The transcript may be wrong. Before sending it, read it again and insert it into the draft. For your own terms, open “Add” then “Bot vocabulary”.",
  ],
  transcriptMayWrongCheckText: [
    "La transcription peut se tromper. Vérifie le texte avant l’envoi. Tu peux définir tes propres termes dans « Ajouter », « Plus », puis « Lexique du projet ».",
    "The transcript may be wrong. Check the text before sending. You can define your own terms in “Add”, “More”, then “Project vocabulary”.",
  ],
  startRecognition: ["Démarrer la reconnaissance", "Start recognition"],
  deviceAddOneExpressionPer: [
    "Sur cet appareil, ajoute une expression par ligne. Dès qu’un terme est enregistré, tu pourras relire chaque dictée avant de l’insérer.",
    "On this device, add one expression per line. As soon as a term is saved, you can review each dictation before inserting it.",
  ],
  expressionHeardDesiredSpelling: [
    "Expression entendue = écriture souhaitée",
    "Expression heard = desired spelling",
  ],
  clearVocabularySaveTurnSuggestions: [
    "{1} Efface le lexique et enregistre pour désactiver les suggestions.",
    "{1} Clear the vocabulary and save to turn the suggestions off.",
  ],
  vocabularyBelongsBotDevice: [
    "Ce lexique est réservé à ce bot sur cet appareil.",
    "This vocabulary belongs to this bot on this device.",
  ],
  pathOnlyBecomesFileReference: [
    "Un chemin ne devient une référence de fichier qu’à ta demande.",
    "A path only becomes a file reference when you ask for it.",
  ],
  storageUnavailableDevice: [
    "Stockage indisponible sur cet appareil.",
    "Storage unavailable on this device.",
  ],
  saveVocabulary: ["Enregistrer le lexique", "Save the vocabulary"],
  queueNeedsSecureConnectionLocalhost: [
    "Cette file nécessite une connexion sécurisée ou localhost.",
    "This queue needs a secure connection or localhost.",
  ],
  storageUseAnotherWindow: [
    "Stockage occupé dans une autre fenêtre.",
    "Storage is in use in another window.",
  ],
  localStorageUnavailableFull: [
    "Stockage local indisponible ou plein.",
    "Local storage unavailable or full.",
  ],
  attachmentExpired: ["Pièce expirée", "Attachment expired"],
  duplicateFoundAttachmentAlreadyQueue: [
    "Doublon détecté. Cette pièce est déjà dans la file.",
    "Duplicate found. This attachment is already in the queue.",
  ],
  queueFullFreeUpSome: [
    "File pleine. Libère des fichiers avant de continuer.",
    "Queue full. Free up some files before continuing.",
  ],
  lineNeedsFixingTakesUnique: [
    "Ligne {1} à corriger. Il faut une expression unique et une écriture sans mention @ ou $.",
    "Line {1} needs fixing. It takes a unique expression and a spelling without any @ or $ mention.",
  ],
  limit100Terms: ["Limite de 100 termes.", "Limit of 100 terms."],
  dictation: ["Dictée — ", "Dictation — "],
  n100VersionsDeviceDeleteOne: [
    "100 versions sur cet appareil. Supprime une version pour continuer.",
    "100 versions on this device. Delete one to continue.",
  ],
  templatesHaveChangedDeviceOpen: [
    "Les modèles ont changé sur cet appareil. Rouvre le formulaire pour les retrouver.",
    "The templates have changed on this device. Open the form again to find them.",
  ],
  cantSaveDevice: ["Impossible d’enregistrer sur cet appareil.", "Can’t save on this device."],
  checkDoubleBracesFieldName: [
    "Vérifie les doubles accolades et le nom du champ.",
    "Check the double braces and the field name.",
  ],
  unknownType: ["Type inconnu pour « {1} ».", "Unknown type for “{1}”."],
  useSameTypeSameRequirement: [
    "Utilise le même type et la même obligation pour « {1} ».",
    "Use the same type and the same requirement for “{1}”.",
  ],
  limit24ParametersPerForm: [
    "Limite de 24 paramètres par formulaire.",
    "Limit of 24 parameters per form.",
  ],
  requiredValue: ["Valeur obligatoire.", "Required value."],
  limit1000Characters: ["Limite de 1 000 caractères.", "Limit of 1,000 characters."],
  enterValidWholeNumber: ["Indique un entier valide.", "Enter a valid whole number."],
  httpHttpsLinkWithoutCredentials: [
    "Lien HTTP ou HTTPS sans identifiants.",
    "HTTP or HTTPS link without credentials.",
  ],
  validDateYyyyMmDd: ["Date valide au format AAAA-MM-JJ.", "Valid date in the YYYY-MM-DD format."],
  invalidBranchName: ["Nom de branche invalide.", "Invalid branch name."],
  pathRelativeProjectExpected: [
    "Chemin relatif au projet attendu.",
    "A path relative to the project is expected.",
  ],
  notGiven: ["(non indiqué)", "(not given)"],
  nameMission: ["Nomme la mission.", "Name the mission."],
  enterInstruction: ["Indique la consigne.", "Enter the instruction."],
  enterExpectedDeliverable: ["Indique le livrable attendu.", "Enter the expected deliverable."],
  missionV: ["Mission « {1} » · v{2}", "Mission “{1}” · v{2}"],
  prerequisites2: ["Prérequis — ", "Prerequisites — "],
  expectedDeliverable2: ["Livrable attendu — ", "Expected deliverable — "],
  hostUnreachableRemoteAttachmentWill: [
    "Hôte injoignable. La pièce distante expirera automatiquement.",
    "Host unreachable. The remote attachment will expire by itself.",
  ],
  attachmentExpired2: ["Pièce expirée.", "Attachment expired."],
  transferPaused: ["Transfert suspendu.", "Transfer paused."],
  versionHostCantResumeTransfers: [
    "Reprise indisponible sur cette version de l’hôte.",
    "This version of the host can’t resume transfers.",
  ],
  serverReturnedUnexpectedAnswer: [
    "Le serveur a renvoyé une réponse inattendue ({1}).",
    "The server returned an unexpected answer ({1}).",
  ],
  transferInterrupted: ["Transfert interrompu.", "Transfer interrupted."],
  positionNotConfirmedTryAgain: [
    "Position non confirmée. Réessaie depuis la file.",
    "Position not confirmed. Try again from the queue.",
  ],
  incompleteReception: ["Réception incomplète.", "Incomplete reception."],
  stepStart: ["Début", "Start"],
  stepAction: ["Geste", "Action"],
  stepResult: ["Résultat attendu", "Expected result"],
  mandatory: ["obligatoire", "required"],
  facultative: ["facultatif", "optional"],
  quoted: ["« {1} »", "“{1}”"],
  typeText: ["texte", "text"],
  typeBranch: ["branche", "branch"],
  typePath: ["chemin", "path"],
  typeWhole: ["entier", "whole number"],
} as const;
export const preparationText = translator(messages);

/** Singular, then plural, in each language. */
export const plurals = {
  scenarioImages: [
    ["Scénario · {1} image", "Scénario · {1} images"],
    ["Scenario · {1} image", "Scenario · {1} images"],
  ],
} as const;
export const preparationCount = chooser(plurals);
