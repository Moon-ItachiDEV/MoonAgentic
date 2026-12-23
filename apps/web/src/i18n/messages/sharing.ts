import { chooser, translator } from "../text.ts";

export const messages = {
  accessProjectInterrupted: [
    "Accès au projet interrompu.",
    "Access to the project was interrupted.",
  ],
  destinationHasChangedCheckThread: [
    "La destination a changé. Vérifie le fil et son agent.",
    "The destination has changed. Check the thread and its agent.",
  ],
  selectionCouldntPreparedTryAgain: [
    "Impossible de préparer cette sélection. Réessaie depuis le menu du bureau.",
    "This selection couldn’t be prepared. Try again from the desktop menu.",
  ],
  draftDesktop: ["Brouillon du bureau", "Draft from the desktop"],
  nothingSentAgentPreviewExpires: [
    "{1}. Rien ne part à l’agent. L’aperçu expire après cinq minutes.",
    "{1}. Nothing is sent to the agent. The preview expires after five minutes.",
  ],
  textClipboard: ["Texte du presse-papiers", "Text from the clipboard"],
  selectedFiles: ["Fichiers sélectionnés · {1}", "Selected files · {1}"],
  destinationProject: ["Projet destinataire", "Destination project"],
  chooseProject: ["Choisir un projet", "Choose a project"],
  destinationThread: ["Fil destinataire", "Destination thread"],
  newThread: ["Nouveau fil", "New thread"],
  threadsAgentChooseNewThread: [
    "Agent du fil · {1}. Choisis un nouveau fil pour changer d’agent.",
    "Thread’s agent · {1}. Choose a new thread to change the agent.",
  ],
  receivingAgent: ["Agent destinataire", "Receiving agent"],
  chooseAgent: ["Choisir un agent", "Choose an agent"],
  firstOpenProjectCanAccess: [
    "Ouvre d’abord un projet accessible.",
    "First open a project you can access.",
  ],
  loadPreview: ["Charger l’aperçu", "Load the preview"],
  bytes: [" · {1} · {2} octets", " · {1} · {2} bytes"],
  includeImage: ["Inclure cette image", "Include this image"],
  draftText: ["Texte du brouillon", "Draft text"],
  checkSensitiveInformationBeforeContinue: [
    "Relis les informations sensibles avant de continuer. Ce contenu sera ajouté après le texte déjà présent. Les images seront préparées sur ton serveur.",
    "Check for sensitive information before you continue. This content will be added after the text already there. Images will be prepared on your server.",
  ],
  agentUnavailable: ["Agent indisponible", "Agent unavailable"],
  checking: ["Vérification en cours…", "Checking…"],
  placeDraft: ["Placer dans le brouillon", "Place in the draft"],
  waitCurrentUploadFinish: [
    "Attends la fin de l’envoi en cours.",
    "Wait for the current upload to finish.",
  ],
  firstKeepOpenDraftBefore: [
    "Conserve d’abord le brouillon ouvert avant de changer de destination.",
    "First keep the open draft before changing the destination.",
  ],
  draftWouldHoldTooMany: [
    "Le brouillon contiendrait trop d’images.",
    "The draft would hold too many images.",
  ],
  draftWouldExceedStorageLimit: [
    "Le brouillon dépasserait la limite de stockage. Réduis le texte.",
    "The draft would exceed the storage limit. Shorten the text.",
  ],
  textKept: ["Texte retenu · {1}", "Text kept · {1}"],
  excerptsCopyBelowPrAddresses: [
    "Les extraits sont dans la copie ci-dessous. Les adresses de PR sont envoyées en entier.",
    "The excerpts are in the copy below. PR addresses are sent in full.",
  ],
  duplicate: [" · en double", " · duplicate"],
  mentionsCanAutomaticallyAttachFiles: [
    "Les mentions peuvent joindre automatiquement des fichiers ou des instructions. Pour les vérifier, l’hôte reçoit seulement les mentions.",
    "Mentions can automatically attach files or instructions. To check them, the host only receives the mentions.",
  ],
  checkMentionsHost: ["Vérifier les mentions sur l’hôte", "Check the mentions on the host"],
  cantCheckList: ["Vérification indisponible pour cette liste", "Can’t check this list"],
  theseMentionsCantChecked: [
    "Impossible de vérifier ces mentions.",
    "These mentions can’t be checked.",
  ],
  notChecked: ["non vérifiée", "not checked"],
  leftOutAttachment: ["omise comme pièce", "left out as an attachment"],
  textPlanned: ["texte prévu", "text planned"],
  textLinkDependingAgent: ["texte ou lien selon l’agent", "text or link depending on the agent"],
  linkPlanned: ["lien prévu", "link planned"],
  removeMention: ["Retirer la mention", "Remove the mention"],
  estimateTimeCheckFilesInstructions: [
    "Estimation à l’instant de la vérification. Fichiers et instructions peuvent changer avant le tour, notamment en file. Le texte des mentions absentes reste dans la copie.",
    "Estimate at the time of the check. Files and instructions may change before the turn, especially when queued. The text of missing mentions stays in the copy.",
  ],
  providerMayAddShortenIgnore: [
    "Le fournisseur peut ajouter, raccourcir ou ignorer du contexte. Nombre de jetons et lecture effective inconnus.",
    "The provider may add, shorten or ignore context. The number of tokens and what is actually read are unknown.",
  ],
  newBranch: ["Nouvelle branche", "New branch"],
  sendCopy: ["Envoyer cette copie", "Send this copy"],
  destinationChangedCheckMessageAgain: [
    "Destination modifiée. Vérifie le message à nouveau.",
    "Destination changed. Check the message again.",
  ],
  threadProject: ["Fil {1} · Projet {2}", "Thread {1} · Project {2}"],
  reconnectionNeeded: ["Reconnexion nécessaire", "Reconnection needed"],
  localCommandGoBackDraft: [
    "Commande locale. Reviens au brouillon pour la modifier. Rien ne sera exécuté ici.",
    "Local command. Go back to the draft to edit it. Nothing will be run here.",
  ],
  queuedAfterCurrentTurnWaiting: [
    "En file après le tour en cours · {1} en attente. L’agent peut changer après la mise en file.",
    "Queued after the current turn · {1} waiting. The agent may change after queueing.",
  ],
  directSending: ["Envoi direct", "Direct sending"],
  attachmentsReceivedHost: [
    "Pièces · {1} reçues par l’hôte",
    "Attachments · {1} received by the host",
  ],
  possibleDuplicate: [" · doublon possible", " · possible duplicate"],
  removeDraft: ["Retirer du brouillon", "Remove from the draft"],
  queueTakesNoAttachmentsRemove: [
    "La file ne prend aucune pièce. Retire-les ou attends la fin du tour.",
    "The queue takes no attachments. Remove them or wait for the end of the turn.",
  ],
  alsoCheckNamesContentsAttachments: [
    "Vérifie aussi les noms et le contenu des pièces. Le masquage du texte ne modifie aucun fichier.",
    "Also check the names and contents of the attachments. Hiding text does not change any file.",
  ],
  checkWhatShare: ["Vérifier le partage", "Check what you share"],
  localCopyOriginalKept: ["Copie locale · original conservé", "Local copy · original kept"],
  localAnalysisTextOnlyPrivate: [
    "Analyse locale du texte uniquement. Des données privées peuvent passer inaperçues, notamment dans les images. Relis la copie avant de continuer.",
    "Local analysis of the text only. Private data may go unnoticed, especially in images. Read the copy again before continuing.",
  ],
  conversationReview: ["Discussion à relire", "Conversation to review"],
  conversationCheck: ["Discussion {1} · {2} à vérifier", "Conversation {1} · {2} to check"],
  finalCopy: ["Copie finale", "Final copy"],
  anotherTermHide: ["Autre terme à masquer", "Another term to hide"],
  exactTextSameCase: ["Texte exact, même casse", "Exact text, same case"],
  hideAll: ["Tout masquer ({1})", "Hide all ({1})"],
  undoChange: ["Annuler la modification", "Undo the change"],
  restoreOriginal: ["Rétablir l’original", "Restore the original"],
  first20ShownHideAll: [
    "20 premiers affichés. « Tout masquer » traite toutes les discussions.",
    "First 20 shown. “Hide all” covers every conversation.",
  ],
  iCheckedDestinationContents: [
    "J’ai vérifié la destination et le contenu",
    "I checked the destination and the contents",
  ],
  chosenTerm: ["Terme choisi", "Chosen term"],
  privateKey: ["Clé privée", "Private key"],
  authorization: ["Autorisation", "Authorization"],
  likelySecret: ["Secret probable", "Likely secret"],
  token: ["Jeton", "Token"],
  linkWithIdentity: ["Lien avec identité", "Link with credentials"],
  emailAddress: ["Adresse électronique", "Email address"],
  personalFolder: ["Dossier personnel", "Personal folder"],
  identifierToCheck: ["Identifiant à vérifier", "Identifier to check"],
  unavailable: ["indisponible", "unavailable"],
} as const;
export const sharingText = translator(messages);

/** Singular, then plural, in each language. */
export const plurals = {
  passagesCheck: [
    ["{1} passage à vérifier", "{1} passages à vérifier"],
    ["{1} passage to check", "{1} passages to check"],
  ],
} as const;
export const sharingCount = chooser(plurals);
