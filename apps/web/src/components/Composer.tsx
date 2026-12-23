import { JourneyLauncher } from "../journey/Launcher.tsx";
import { tr } from "../i18n/text.ts";
import { useLocale } from "../i18n/locale.ts";
import { trackEditor } from "../native-inbox.ts";
import { desktopShell, type DesktopDraft } from "../desktop.ts";
import { setThreadModel } from "../thread-model.ts";
import { turnUnderWay } from "../queue.ts";
import {
  agentSettingsFor,
  type AgentInfo,
  type Favorites,
  type McpServerInfo,
  type PermissionMode,
  type ProjectCommand,
  type Project,
  type Skill,
  type Thread,
} from "@moonagentic/protocol";
import {
  type ChangeEvent,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type AppAction,
  atMessageStart,
  composerCommands,
  fillTemplate,
  matchCommands,
  mention,
  mentionSeparator,
  typedMention,
  type TypedMention,
  removeTrigger,
  replaceTrigger,
  resolveSubmission,
  triggerAt,
  userSkills,
} from "../commands.ts";
import { readTerms } from "../preparation/local.ts";
import { appLock } from "../app-lock.ts";
import {
  onOpenMission,
  onFillComposer,
  onOpenComposerPicker,
  takeFiles,
} from "../composer-fill.ts";
import {
  type Dictation,
  type Heard,
  dictationSupported,
  isVoiceCancelGuarded,
  joinDictation,
  startDictation,
} from "../dictation.ts";
import { connection, newId } from "../connection.ts";
import { carriesFiles, MEDIA_ACCEPT, pastedImages } from "../images.ts";
import { DraftVersions } from "./DraftVersions.tsx";
import { MAX_DRAFT_CHARS, readDraft, writeDraft } from "../drafts.ts";
import { useTemporaryDrafts } from "../use-temporary-drafts.ts";
import { useImageDrafts } from "../use-image-drafts.ts";
import { type PrLink, prKey, takePrLinks, withPrLinks } from "../pr-links.ts";
import { PrChip } from "./PrChip.tsx";
import { readPref, writePref } from "../prefs.ts";
import { isDiscussionsProject, looseDefault } from "../default-models.ts";
import { modelNameOf } from "../model-label.ts";
import type { ModelPick } from "../model-pick.ts";
import { setDefault, useDefaults } from "../defaults.ts";
import { speakerName } from "../speaker.ts";
import { quotaWarning, roomiest, tightest } from "../quotas.ts";
import { dismissQuotaWarning, useQuotas, useQuotaSeen } from "../use-quotas.ts";
import { ComposerImages } from "./ComposerImages.tsx";
import type { ComposerContext } from "./ComposerMenus.tsx";
import type { TrayQuota } from "../composer-tray.ts";
import { MessageQueue } from "./MessageQueue.tsx";
import { QuotaBar } from "./QuotaBar.tsx";
import { type Suggestion, Suggestions } from "./Suggestions.tsx";

const Picker = lazy(() => import("./Picker.tsx").then((m) => ({ default: m.Picker })));
const PendingFiles = lazy(() => import("../preparation/PendingFiles.tsx"));
const Scenario = lazy(() => import("../preparation/Scenario.tsx"));
const MissionForm = lazy(() => import("../preparation/MissionForm.tsx"));
const VoiceReview = lazy(() => import("../preparation/VoiceReview.tsx"));
const SendPreview = lazy(() => import("../sharing/SendPreview.tsx"));
const PlusPop = lazy(() => import("./ComposerMenus.tsx").then((m) => ({ default: m.PlusPop })));
const PlusSheet = lazy(() => import("./ComposerMenus.tsx").then((m) => ({ default: m.PlusSheet })));
const WhereSheet = lazy(() =>
  import("./ComposerMenus.tsx").then((m) => ({ default: m.WhereSheet })),
);
import { I } from "../v2/I.tsx";
import { useComposerMorph } from "../v2/composer-morph.ts";
import { useScrFlag } from "../v2/scr.ts";
import { useScreen } from "../v2/use-screen.ts";
import { touchScreen } from "../touch.ts";

/**
 * Whether `card` should handle a window-level file drag/drop event targeting `target`.
 * In split view (coordinator + right pane `#rpan`), each panel owns drops inside its own half,
 * while a closed (`inert`) pane never accepts drops.
 */
export function ownsDropTarget(
  card: {
    closest(selector: string): unknown;
    ownerDocument?: { querySelector(selector: string): unknown } | null;
  } | null,
  target: EventTarget | null,
): boolean {
  if (!card || card.closest("[inert]")) return false;
  const inPane = !!card.closest("#rpan");
  const node = target as {
    closest?: (selector: string) => unknown;
    parentElement?: { closest?: (selector: string) => unknown } | null;
  } | null;
  const targetInPane = !!(node?.closest
    ? node.closest("#rpan")
    : node?.parentElement?.closest?.("#rpan"));
  if (inPane) return targetInPane;
  if (targetInPane && card.ownerDocument?.querySelector("#rpan:not([inert]) .cmp")) {
    return false;
  }
  return true;
}

/**
 * Whether Enter sends. On a touch screen it goes to a new line, since the keyboard there has
 * no other way to make one, and the send button sends (audit N32).
 */
export function enterSends(): boolean {
  return !touchScreen();
}

/** How long to wait after a key before asking the server for files. */
const FILE_SEARCH_DELAY_MS = 60;

export function Composer(props: {
  incoming?: DesktopDraft;
  onDraftTaken?: () => void;
  agents: AgentInfo[];
  favorites: Favorites;
  thread: Thread | undefined;
  project: Project | undefined;
  /** What the empty field says, when it is not the usual invitation. */
  placeholder?: string;
  /** Its name for a screen reader, when another composer is on screen beside it. */
  label?: string;
  onNewProject: () => void;
  /**
   * With no project yet: makes the project « Discussions » and picks it, so what is written
   * on the home page goes somewhere. Answers its id.
   */
  onNeedProject?: () => Promise<string>;
  /** Inert behind the settings panel. */
  inSettings?: boolean;
  /**
   * A new conversation outside any project: a question or a web search. It starts on the
   * model made for that (Gemini 4 Hydrogen) and a pick made here is not kept for the next one.
   */
  loose?: boolean;
  /** The projects a new conversation can start in, picked from the tray under the box. */
  projects?: Project[];
  onPickProject?: (id: string) => void;
  /** Starts a conversation outside any project (in « Discussions »). */
  onPickLoose?: () => void;
  /** The MCP servers handed to every agent, listed in the tray. */
  mcpServers?: McpServerInfo[];
  /** Opens the MCP servers' settings. */
  onMcp?: () => void;
  onCreated: (threadId: string) => void;
  /** Opens the agents' connections. */
  onConnections: () => void;
  /** Shows the server's journal in the chat, for this conversation. */
  onLog: () => void;
  /** Opens Réglages › Abonnements. */
  onSubscriptions?: () => void;
  /** « /revue » : the pull request typed after it, if any. */
  onReview: (pr: string) => void;
  /** /lock: locks the project with the code. */
  onLock: (project: Project) => void;
}) {
  useLocale();
  const { roomy } = useScreen();
  const { agents, thread, project } = props;
  // What was typed in this thread and not sent comes back with it, PR chips included.
  const [initialDraft] = useState(() =>
    thread ? takePrLinks(readDraft(thread.id)) : { text: "", links: [] },
  );
  const [text, setText] = useState(initialDraft.text);
  /** Pull request links pasted: shown as chips, sent in full. */
  const [prs, setPrs] = useState<PrLink[]>(initialDraft.links);
  const draftState = useRef({ text, prs });
  draftState.current = { text, prs };
  const draftOf = thread?.id;
  const previousDraft = useRef(withPrLinks(initialDraft.text, initialDraft.links));
  const [writer, setWriter] = useState(newId);
  const [localOnly, setLocalOnly] = useState(false);
  const draftValue = withPrLinks(text, prs);
  useEffect(() => {
    if (!draftOf || previousDraft.current === draftValue) return;
    const saved = writeDraft(draftOf, draftValue, previousDraft.current, writer);
    setLocalOnly(saved === false);
    previousDraft.current = draftValue;
  }, [draftOf, draftValue, writer]);
  const [menu, setMenu] = useState(false);
  const [review, setReview] = useState(false);
  const [alternative, setAlternative] = useState<string>();
  const recipient = alternative && !thread ? agents.find((a) => a.id === alternative) : undefined;
  const [prep, setPrep] = useState<{
    tool: "mission" | "terms" | "guide" | "review" | "scenario" | "pending";
    source?: string;
  }>();
  const locked = useSyncExternalStore(appLock.subscribe, appLock.locked);
  useEffect(() => {
    setPrep(undefined);
  }, [project?.id, thread?.id, locked]);
  useEffect(
    () =>
      onOpenMission((id, source) => {
        if (thread?.id === id && !locked) setPrep({ tool: "mission", source });
      }),
    [thread?.id, locked],
  );
  const [plusOpen, setPlusOpenNow] = useState(false);
  /** The sheet open from the « + » menu: the rest of what it offers, or where to work. */
  const [sheet, setSheet] = useState<"plus" | "where" | null>(null);
  const [ctxOpen, setCtxOpen] = useState(false);
  /** Messages typed while the agent works: sent one by one once it is done. */
  const [busy, setBusy] = useState(false);
  const [pickedAgentId, setPickedAgentId] = useState(() => readPref("agent"));
  /** The agent and model picked in a conversation outside any project, for it only. */
  const [loosePick, setLoosePick] = useState<ModelPick>();
  // Back in a project or a thread, the pick made outside one is forgotten.
  if (loosePick && (!props.loose || thread)) setLoosePick(undefined);
  // A new thread starts as the defaults say, the same on every device.
  const { permissionMode: newMode, isolated } = useDefaults();
  const input = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [modelPicks, setModelPicks] = useState<Record<string, string>>({});
  /** Settings picked for a new thread, by `<agent>.<setting>`. */
  const [settingPicks, setSettingPicks] = useState<Record<string, string>>({});
  const [caret, setCaret] = useState(0);
  // Controlled replacements have no native undo entry. Keep the menu trigger
  // and the final pick as a single edit until the next keystroke.
  const insertion = useRef<{
    before: string;
    after: string;
    start: number;
    end: number;
    at: number;
    folder: string;
    undone?: boolean;
  }>(undefined);
  const selectionEnd = useRef<number | null>(null);
  const [fileRetry, retryFile] = useState(0);
  /** Where the `/`, `@` or `$` word starts that the user closed the list for with Escape. */
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  /** Files found for a `@` word, with the folder and the word they were searched for. */
  const [found, setFound] = useState<{ request: object; files?: string[] }>();
  const [catalog, setCatalog] = useState<{
    folder: string;
    skills: Skill[];
    commands: ProjectCommand[];
  } | null>(null);
  /** The caret to restore once a picked suggestion is in the text. */
  const nextCaret = useRef<number | null>(null);
  /** Dictation under way: what was typed before it, and what was heard since. */
  const [voice, setVoice] = useState<{ typed: string; heard: Heard; started: number } | null>(null);
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const dictation = useRef<Dictation | undefined>(undefined);
  const [, tick] = useState(0);
  const [focused, setFocused] = useState(false);
  /** A press that started inside the composer, so a blur it causes does not fold it. */
  const pressedInside = useRef(false);
  const pressOver = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A press is over once its click has landed. A focus lost later (the keyboard put away) is
  // not its doing: the composer then folds at once, together with the keyboard.
  const released = () => {
    clearTimeout(pressOver.current);
    pressOver.current = setTimeout(() => {
      pressedInside.current = false;
    }, 350);
  };
  const images = useImageDrafts();
  // Only an existing thread can save text, and it cannot restore the
  // attachment selection or text beyond the storage limit.
  const atRisk =
    images.drafts.length > 0 ||
    (!draftOf ? !!draftValue.trim() : draftValue.length > MAX_DRAFT_CHARS || localOnly);
  useTemporaryDrafts(atRisk ? 1 : 0, draftOf);
  const addDraftImages = useRef(images.add);
  addDraftImages.current = images.add;
  useEffect(() => {
    if (!draftOf) return;
    const files = takeFiles(draftOf);
    if (files.length) addDraftImages.current(files);
  }, [draftOf]);
  const filePicker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  /** Files are being dragged over the page: the composer shows it takes them. */
  const [dropping, setDropping] = useState(false);

  // What new conversations outside any project start with, as set in their settings.
  const looseSaved = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().coordinator.loose,
  );
  const looseOn =
    !thread && props.loose ? (loosePick ?? looseSaved ?? looseDefault(agents)) : undefined;
  const looseAgent = looseOn && agents.find((a) => a.id === looseOn.agentId && a.available);
  const agentId =
    thread?.agentId ??
    looseAgent?.id ??
    (agents.find((a) => a.id === pickedAgentId && a.available) ?? agents.find((a) => a.available))
      ?.id;
  const agent = agents.find((a) => a.id === agentId);
  const applied = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!desktopShell()?.share) return;
    return trackEditor(writer, {
      project: project?.id,
      thread: thread?.id,
      length: draftValue.length,
      images: images.drafts.length,
      busy,
    });
  }, [writer, project?.id, thread?.id, draftValue, images.drafts.length, busy]);
  useEffect(() => {
    const d = props.incoming;
    if (
      !d ||
      applied.current === d.id ||
      d.threadId !== thread?.id ||
      d.projectId !== project?.id ||
      props.loose
    )
      return;
    applied.current = d.id;
    props.onDraftTaken?.();
    if (
      project.locked ||
      project.archived ||
      thread?.archived ||
      (thread && thread.agentId !== d.agentId) ||
      !agents.some((a) => a.id === d.agentId && a.available)
    ) {
      connection.notify(tr("changedDestination"));
      return;
    }
    if (!thread) {
      setPickedAgentId(d.agentId);
      setAlternative(undefined);
    }
    if (d.text) setText((value) => (value ? value + "\n\n" + d.text : d.text));
    if (d.files.length) images.add(d.files);
    input.current?.focus();
  }, [props.incoming, props.loose, project, thread, agents]);
  const mode = thread?.permissionMode ?? newMode;
  const pickedModel = agent && (modelPicks[agent.id] ?? readPref(`model.${agent.id}`));
  // A thread handed to another agent has no model until that agent starts: its default.
  const model = thread
    ? (thread.model ?? agent?.defaultModel)
    : looseAgent
      ? looseAgent.models?.some((m) => m.id === looseOn?.model)
        ? looseOn?.model
        : looseAgent.defaultModel
      : ((agent?.models?.some((m) => m.id === pickedModel) ? pickedModel : agent?.defaultModel) ??
        undefined);
  const modelName = modelNameOf(agent?.models, model);
  const agentSettings = agentSettingsFor(agent, model);
  const settings = Object.fromEntries(
    agentSettings.map((s) => {
      const key = `${agent?.id}.${s.id}`;
      const picked = thread
        ? thread.settings?.[s.id]
        : (settingPicks[key] ??
          // A new conversation outside any project starts on the reflection set for them.
          (looseOn && !loosePick && looseOn === looseSaved
            ? looseSaved.settings?.[s.id]
            : undefined) ??
          readPref(`setting.${key}`));
      return [s.id, picked && s.choices.some((c) => c.id === picked) ? picked : s.current];
    }),
  );
  // The mode shows on the chip only when it is not the agent's usual one.
  const modeSetting = agentSettings.find((s) => s.kind === "mode");
  const modeName =
    modeSetting && settings[modeSetting.id] !== modeSetting.current
      ? modeSetting.choices.find((c) => c.id === settings[modeSetting.id])?.name
      : undefined;
  const running = !!thread && turnUnderWay(thread);
  // Nearly out on its subscription: said over the composer, with an agent that has room.
  const quotas = useQuotas();
  const quotaSeen = useQuotaSeen();
  const warning = agent
    ? quotaWarning(
        quotas.find((q) => q.agentId === agent.id),
        agent.name,
        undefined,
        [model, modelName],
      )
    : undefined;
  const roomier = warning && agent ? roomiest(quotas, agents, agent.id) : undefined;
  const pickAgent = (id: string) => {
    if (thread) {
      setMenu(false);
      if (id !== thread.agentId) setThreadModel(thread.id, { agentId: id });
      return;
    }
    if (props.loose) {
      setLoosePick({ agentId: id });
      return;
    }
    setPickedAgentId(id);
    writePref("agent", id);
  };
  // The model is switched between turns only, so a turn starting (here or on another
  // device) closes the picker for good rather than hiding it until the turn ends.
  if (menu && thread && running) setMenu(false);
  const pickerOpen = menu && !(thread && running);
  const [pickerSeen, setPickerSeen] = useState(false);
  const [plusSheetSeen, setPlusSheetSeen] = useState(false);
  const [whereSheetSeen, setWhereSheetSeen] = useState(false);
  if (pickerOpen && !pickerSeen) setPickerSeen(true);
  if (sheet === "plus" && !plusSheetSeen) setPlusSheetSeen(true);
  if (sheet === "where" && !whereSheetSeen) setWhereSheetSeen(true);

  // What is written while the agent works waits on the server, which sends it when the turn
  // ends: every window sees the same messages, and they outlive this page.
  const enqueue = (
    written = text,
    restore?: { text: string; prs: PrLink[] },
    expected?: string,
  ) => {
    const queued = written.trim();
    if (!thread || !queued) return;
    // Taken at once, so the next one can be written straight away: it comes back if the
    // server refuses it and nothing was typed meanwhile.
    putText("", 0);
    setPrs([]);
    connection
      .request({
        type: "thread.queue",
        requestId: newId(),
        threadId: thread.id,
        text: queued,
        ...(expected ? { expected } : {}),
      })
      .catch((e: unknown) => {
        connection.notify(e instanceof Error ? e.message : String(e));
        if (draftState.current.text || draftState.current.prs.length) return;
        setText(restore?.text ?? queued);
        if (restore?.prs.length) setPrs(restore.prs);
      });
  };

  // The « + » menu and the context's figures close the same way; the menu shrinks back first.
  const [plusOut, setPlusOut] = useState(false);
  const setPlusOpen = (on: boolean) => {
    if (!on && plusOpen) setPlusOut(true);
    setPlusOpenNow(on);
  };
  useScrFlag("pm", plusOpen);
  useEffect(() => {
    if (!plusOpen && !ctxOpen) return;
    const close = (event: PointerEvent) => {
      const at = event.target as Element;
      if (
        at.closest?.(".ddm,.gz") ||
        (at.closest?.(".pmenu,.ctxp,[data-a='pmenu']") && root.current?.contains(at))
      )
        return;
      setPlusOpen(false);
      setCtxOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setPlusOpen(false);
      setCtxOpen(false);
      input.current?.focus();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [plusOpen, ctxOpen]);
  useEffect(() => {
    if (plusOpen) return setPlusOut(false);
    const timer = setTimeout(() => setPlusOut(false), 230);
    return () => clearTimeout(timer);
  }, [plusOpen]);
  useEffect(
    () =>
      onFillComposer((threadId, value, files) => {
        if (threadId !== thread?.id) return;
        setText(value);
        if (files.length) images.add(files);
        input.current?.focus();
      }),
    [thread?.id],
  );
  // « Changer de modèle » on a stopped agent's card: the same picker, opened from there.
  useEffect(
    () =>
      onOpenComposerPicker((threadId) => {
        if (threadId !== thread?.id) return;
        closeMenus("picker");
        setMenu(true);
      }),
    [thread?.id],
  );

  const canSend =
    (text.trim().length > 0 || prs.length > 0 || images.ready.length > 0) &&
    !images.sending &&
    !busy &&
    !running &&
    !!agent?.available &&
    (!!project || !!props.onNeedProject);
  const canDictate = !!project && dictationSupported();

  // One request for « Discussions » at a time, however often the field is focused.
  const needing = useRef<Promise<string | undefined> | null>(null);
  const needProject = (): Promise<string | undefined> => {
    if (!props.onNeedProject) return Promise.resolve(undefined);
    needing.current ??= props
      .onNeedProject()
      .catch((e: unknown) => {
        connection.notify(e instanceof Error ? e.message : String(e));
        return undefined;
      })
      .finally(() => {
        needing.current = null;
      });
    return needing.current;
  };
  // Outside a project, the models are asked in another project's folder: « Discussions »
  // is only made for « + » or the first message.
  const looseFolder = props.loose ? props.projects?.[0] : undefined;
  // Outside a project, Hydrogen is only found once Antigravity has given its models.
  const looseAsked = useRef(false);
  useEffect(() => {
    // Before « Discussions » is made, any project's folder will do to ask for the list.
    const folder = project ?? looseFolder;
    if (!props.loose || thread || !folder || looseAsked.current) return;
    const agy = agents.find((a) => a.id === "antigravity");
    if (!agy?.available || agy.models || agy.modelsError) return;
    looseAsked.current = true;
    connection.send({ type: "agent.discover", agentId: agy.id, projectId: folder.id });
  }, [props.loose, thread, project, looseFolder, agents]);
  // Opening the agent's menu or « + » also needs a folder: models and files are asked there.
  useEffect(() => {
    if (!project && (plusOpen || (pickerOpen && !looseFolder))) void needProject();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [project, pickerOpen, plusOpen, looseFolder]);

  const voiceEndedAt = useRef(0);
  const focusAfterVoice = useRef(false);
  const startVoice = () => {
    if (!canDictate || voiceRef.current || appLock.locked()) return;
    setPlusOpen(false);
    setMenu(false);
    const typed = text;
    const started = startDictation({
      onHeard: (heard) => setVoice((v) => v && { ...v, heard }),
      onLevel: (level) => root.current?.style.setProperty("--lv", level.toFixed(2)),
      onEnd: (kept, heard, error) => {
        voiceEndedAt.current = Date.now();
        dictation.current = undefined;
        root.current?.style.removeProperty("--lv");
        setVoice(null);
        if (error) connection.notify(error);
        if (kept && !appLock.locked()) {
          const said = joinDictation("", heard);
          if (said && project && (readTerms(project.id) || /^\s*\//.test(said))) {
            setPrep({ tool: "review", source: said });
            return;
          }
          const value = joinDictation(typed, heard);
          if (value !== typed) {
            putText(value, value.length);
            return;
          }
        }
        focusAfterVoice.current = true;
      },
    });
    if (!started) return;
    dictation.current = started;
    setVoice({ typed, heard: { final: "", interim: "" }, started: Date.now() });
  };
  const stopVoice = () => {
    voiceEndedAt.current = Date.now();
    dictation.current?.stop();
  };
  const cancelVoice = () => {
    voiceEndedAt.current = Date.now();
    dictation.current?.cancel();
  };

  // The timer on the button, and Escape to drop what was said.
  useEffect(() => {
    if (!voice) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    // Escape drops what was said; Enter keeps it, as the tray says.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Enter") stopVoice();
      else cancelVoice();
    };
    document.addEventListener("keydown", escape, true);
    return () => {
      clearInterval(timer);
      document.removeEventListener("keydown", escape, true);
    };
  }, [!!voice]);
  useLayoutEffect(() => {
    if (props.inSettings) dictation.current?.cancel();
  }, [props.inSettings]);
  // Leaving the thread or the page stops listening.
  useLayoutEffect(() => {
    if (locked) {
      dictation.current?.cancel();
      return;
    }
    const cancel = () => dictation.current?.cancel();
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      if (appLock.locked()) cancel();
      else dictation.current?.dispose();
    };
  }, [project?.id, thread?.id, locked]);

  // The skills and project commands of the folder the thread works in.
  const projectId = project?.id;
  const threadId = thread?.id;
  // Answers about another folder, such as the project picked before, are dropped.
  const folder = `${projectId ?? ""}/${threadId ?? ""}`;
  const currentFolder = useRef(folder);
  currentFolder.current = folder;
  const loadCatalog = () => {
    if (!projectId) return;
    const asked = folder;
    connection
      .ask({
        type: "composer.catalog",
        requestId: newId(),
        projectId,
        ...(threadId ? { threadId } : {}),
      })
      .then((reply) => {
        if (currentFolder.current !== asked) return;
        setCatalog({ folder: asked, skills: reply.skills, commands: reply.commands });
      })
      .catch(() => undefined);
  };
  const known = catalog?.folder === folder ? catalog : { skills: [], commands: [] };
  useEffect(loadCatalog, [projectId, threadId]);

  const commands = composerCommands({
    agent,
    agentCommands: thread?.commands,
    projectCommands: known.commands,
    skills: known.skills,
  });
  const [typed, setTyped] = useState<TypedMention>();
  const rawTrigger = project ? triggerAt(text, caret, typed) : null;
  const trigger = rawTrigger && rawTrigger.start !== dismissed ? rawTrigger : null;
  const fileQuery = trigger?.kind === "@" ? trigger.query : null;

  const fileRequest = useMemo(
    () => ({ projectId, threadId, fileQuery, fileRetry }),
    [projectId, threadId, fileQuery, fileRetry],
  );
  // Files come from the server, which searches the thread's folder.
  useEffect(() => {
    if (fileQuery === null || !projectId) return;
    const asked = `${projectId}/${threadId ?? ""}`;
    let current = true;
    const timer = setTimeout(() => {
      connection
        .ask({
          type: "files.search",
          requestId: newId(),
          projectId,
          ...(threadId ? { threadId } : {}),
          query: fileQuery,
        })
        .then(
          (reply) =>
            current &&
            currentFolder.current === asked &&
            setFound({ request: fileRequest, files: reply.files }),
        )
        .catch(() => {
          if (current && currentFolder.current === asked) setFound({ request: fileRequest });
        });
    }, FILE_SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [fileRequest]);

  const fileResult = found?.request === fileRequest ? found : null;
  const files = fileResult?.files ?? null;
  const fileFailed = !!fileResult && !files;
  const suggestions: Suggestion[] = !trigger
    ? []
    : trigger.kind === "/"
      ? matchCommands(commands, trigger.query).map((command) => ({ type: "command", command }))
      : trigger.kind === "@"
        ? (files ?? []).map((path) => ({ type: "file", path }))
        : userSkills(known.skills)
            .filter((s) => s.name.toLowerCase().includes(trigger.query.toLowerCase()))
            .sort(
              (a, b) =>
                Number(!a.name.toLowerCase().startsWith(trigger.query.toLowerCase())) -
                Number(!b.name.toLowerCase().startsWith(trigger.query.toLowerCase())),
            )
            .map((skill) => ({ type: "skill", skill }));
  const empty =
    trigger?.kind === "@"
      ? files
        ? tr("noMatchFile")
        : fileFailed
          ? tr("retrySearch")
          : tr("searchingProject")
      : trigger?.kind === "$"
        ? known.skills.length
          ? tr("noMatchSkill")
          : tr("noSkill")
        : null;
  // A `/` word that matches no command is just text.
  const suggesting = !!trigger && !pickerOpen && (suggestions.length > 0 || !!empty);
  const highlighted = Math.min(active, Math.max(0, suggestions.length - 1));

  const putText = (value: string, at: number) => {
    nextCaret.current = at;
    setText(value);
    setCaret(at);
    setActive(0);
  };

  /** Runs one of MoonAgentic's own commands. */
  const runAction = (action: AppAction, rest = "") => {
    switch (action) {
      case "log":
        props.onLog();
        return;
      case "review":
        if (!project) {
          connection.notify(tr("selectFirst"));
          return;
        }
        props.onReview(rest);
        putText("", 0);
        return;
      case "lock":
        if (!project) {
          connection.notify(tr("selectFirst"));
          return;
        }
        putText("", 0);
        props.onLock(project);
        return;
    }
  };

  const insertMention = (value: string, at: number, fromMenu = false) => {
    const el = input.current;
    const previous = insertion.current;
    insertion.current =
      !fromMenu && previous?.after === text && previous.folder === folder && !previous.undone
        ? { ...previous, after: value, at }
        : {
            before: text,
            start: el?.selectionStart ?? caret,
            end: el?.selectionEnd ?? caret,
            after: value,
            at,
            folder,
          };
    setDismissed(fromMenu ? null : (triggerAt(value, at)?.start ?? null));
    putText(value, at);
  };
  const pick = (item: Suggestion) => {
    if (!trigger) return;
    if (item.type === "file" || item.type === "skill") {
      const word = item.type === "file" ? mention(item.path) : `$${item.skill.name}`;
      const next = replaceTrigger(text, trigger, word);
      insertMention(next.text, next.caret);
      return;
    }
    const command = item.command;
    if (command.skill) {
      // A skill picked from `/` is called as with `$`, anywhere in the message.
      const next = replaceTrigger(text, trigger, `$${command.skill}`);
      putText(next.text, next.caret);
      return;
    }
    if (!atMessageStart(text, trigger)) {
      // In the middle of a message the command goes in place, and the rest of the text stays.
      if (command.action) {
        const left = removeTrigger(text, trigger);
        putText(left.text, left.caret);
        runAction(command.action, left.text.trim());
        return;
      }
      const word =
        command.template && !command.template.includes("$ARGUMENTS")
          ? command.template
          : `/${command.name}`;
      const next = replaceTrigger(text, trigger, word);
      putText(next.text, next.caret);
      return;
    }
    const rest = text.slice(trigger.end).trim();
    if (command.action) {
      putText(rest, rest.length);
      runAction(command.action, rest);
    } else if (command.template && !(command.template.includes("$ARGUMENTS") && !rest)) {
      const filled = fillTemplate(command.template, rest);
      putText(filled, filled.length);
    } else {
      // A command that takes arguments waits for them; sending it fills its message.
      const next = replaceTrigger(text, trigger, `/${command.name}`);
      putText(next.text, next.caret);
    }
  };

  useLayoutEffect(() => {
    const at = nextCaret.current;
    const el = input.current;
    if (at === null || !el) return;
    nextCaret.current = null;
    el.focus();
    el.setSelectionRange(at, selectionEnd.current ?? at);
    selectionEnd.current = null;
  }, [text]);

  useLayoutEffect(() => {
    if (voice || !focusAfterVoice.current) return;
    focusAfterVoice.current = false;
    input.current?.focus();
  }, [voice]);

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  /** Sends what is written; `to`: another agent than the one picked. */
  const submit = async (to?: string, reviewed?: { text: string; expected?: string }) => {
    const typed = withPrLinks(text.trim(), prs);
    if ((!typed && !images.drafts.length) || busy) return;
    if (!reviewed && images.drafts.some((d) => d.recovered)) {
      setAlternative(to);
      setReview(true);
      return;
    }
    // MoonAgentic's own commands run here, even while the agent works; the rest of the line
    // stays in the composer.
    const submission = reviewed
      ? { kind: "send" as const, text: reviewed.text }
      : resolveSubmission(typed, commands);
    if (submission.kind === "action") {
      putText(submission.rest, submission.rest.length);
      setPrs([]);
      runAction(submission.action, submission.rest);
      return;
    }
    // While the agent works, what is written waits for the end of its turn.
    if (thread && running) {
      if (images.drafts.length) {
        connection.notify(tr("sendBetween"));
        return;
      }
      enqueue(submission.text, { text, prs }, reviewed?.expected);
      return;
    }
    const sendTo = to ?? agentId;
    if (!canSend || !sendTo) return;
    const value = submission.text;
    const attachmentIds = images.ready.map((i) => i.id);
    const attachments = attachmentIds.length ? { attachments: attachmentIds } : {};
    if (thread) {
      const observed = connection.journey.submit(thread.id);
      setBusy(true);
      images.hold(attachmentIds);
      let succeeded = false;
      try {
        // Writing in a resolved thread opens it again first so any unarchive failure surfaces directly.
        if (thread.archived) {
          await connection.request({
            type: "thread.setArchived",
            requestId: newId(),
            threadId: thread.id,
            archived: false,
          });
        }
        await connection.request(
          {
            type: "thread.send",
            ...(observed ? { sendId: observed } : {}),
            ...(reviewed?.expected ? { expected: reviewed.expected } : {}),
            requestId: newId(),
            threadId: thread.id,
            text: value,
            ...attachments,
          },
          withPrLinks(text, prs),
        );
        succeeded = true;
        // The connection compares and clears the sent draft even if this composer unmounts.
        setText("");
        setPrs([]);
        images.sent(attachmentIds);
      } catch (e) {
        // The message and attachments stay in the composer, with the reason shown as a notice.
        connection.notify(e instanceof Error ? e.message : String(e));
      } finally {
        if (observed) connection.journey.acknowledged(observed, succeeded);
        if (!succeeded) images.release(attachmentIds);
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    images.hold(attachmentIds);
    // Handed to another agent at its limit: that agent starts with its own model and settings.
    const own = sendTo === agentId;
    const changed = Object.entries(own ? settings : {}).filter(
      ([id, value]) => agentSettings.find((s) => s.id === id)?.current !== value,
    );
    // Where the user was when they sent it: the new thread opens only if they stayed.
    const from = location.pathname;
    let succeeded = false;
    try {
      // No project yet: the conversation goes to « Discussions », made now if need be.
      const projectId = project?.id ?? (await needProject());
      if (!projectId) return;
      const id = await connection.request({
        type: "thread.create",
        requestId: newId(),
        projectId,
        agentId: sendTo,
        permissionMode: newMode,
        ...(model && own ? { model } : {}),
        ...(changed.length ? { settings: Object.fromEntries(changed) } : {}),
        ...(project?.git ? { isolated } : {}),
        text: value,
        ...attachments,
      });
      succeeded = true;
      setText("");
      setPrs([]);
      images.sent(attachmentIds);
      // Gone to another page while the thread was being made: it is not pulled back from
      // there. The thread is in the lists, at work.
      if (location.pathname === from) props.onCreated(id);
    } catch (e) {
      // The message stays in the composer, with the reason shown as a notice.
      connection.notify(e instanceof Error ? e.message : String(e));
    } finally {
      if (!succeeded) images.release(attachmentIds);
      setBusy(false);
    }
  };

  const setMode = (next: PermissionMode, revision?: string) => {
    if (thread)
      connection.send({
        type: "thread.setPermissionMode",
        threadId: thread.id,
        permissionMode: next,
        ...(revision ? { revision } : {}),
      });
    else {
      setDefault({ permissionMode: next });
    }
  };

  function pickSetting(settingId: string, value: string) {
    if (thread)
      connection.send({ type: "thread.setSetting", threadId: thread.id, settingId, value });
    else if (agent) {
      const key = `${agent.id}.${settingId}`;
      setSettingPicks((p) => ({ ...p, [key]: value }));
      writePref(`setting.${key}`, value);
    }
  }

  const takePicked = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    // Emptied, so picking the same file again is seen.
    event.target.value = "";
    if (!busy && files.length) images.add(files);
    input.current?.focus();
  };

  // Files dropped anywhere on the page go to the hovered pane's message; without this the
  // browser would leave the app to show the file instead.
  const canTake = !!project && !busy;
  const addImages = useRef(images.add);
  addImages.current = images.add;
  useEffect(() => {
    let over = 0;
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      if (!ownsDropTarget(card.current, event.target)) {
        over = 0;
        setDropping(false);
        return;
      }
      over += 1;
      if (canTake) setDropping(true);
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      if (!ownsDropTarget(card.current, event.target)) return;
      over = Math.max(0, over - 1);
      if (!over) setDropping(false);
    };
    const hover = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (!ownsDropTarget(card.current, event.target)) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = canTake ? "copy" : "none";
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      over = 0;
      setDropping(false);
      if (!ownsDropTarget(card.current, event.target)) return;
      const files = [...(event.dataTransfer?.files ?? [])];
      if (canTake && files.length) {
        addImages.current(files);
        input.current?.focus();
      }
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", hover);
    const clearDrop = () => {
      over = 0;
      setDropping(false);
    };
    window.addEventListener("moonagentic.drop-end", clearDrop);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", hover);
      window.removeEventListener("moonagentic.drop-end", clearDrop);
      window.removeEventListener("drop", drop);
    };
  }, [canTake]);

  // The model that answers, as above its answers, rather than the program that runs it.
  const speaker = agent && thread ? speakerName(agent, thread) : "l'agent";
  const placeholder = voice
    ? tr("listening")
    : props.placeholder
      ? props.placeholder
      : thread?.archived
        ? tr("writeToReopen")
        : thread && running
          ? tr("instruction")
          : thread
            ? tr("replyTo", speaker)
            : tr(
                "ask",
                (modelName ?? agent?.name ?? tr("yourAgents"))
                  .replace(/^Gemini \d+(\.\d+)? /, "")
                  .replace(/\s*\([^)]*\)$/, ""),
              );

  // On a phone the composer is one line until it is used, as in the mockup.
  const hasImages = images.drafts.length > 0;
  const open = focused || !!text || hasImages || !!voice || pickerOpen || ctxOpen || suggesting;
  // The line grows into the card, and back, instead of jumping from one to the other.
  const card = useRef<HTMLDivElement>(null);
  useComposerMorph(card, input, open);
  const seconds = voice ? Math.floor((Date.now() - voice.started) / 1000) : 0;
  const heardText = voice ? `${voice.heard.final} ` : "";
  const full = mode === "full";

  // The top level of the model's effort is « Galaxie »: a star says so on the agent's chip.
  const effort = agent?.available ? agentSettings.find((s) => s.kind === "effort") : undefined;
  const galaxy =
    !!effort &&
    effort.choices.length > 1 &&
    settings[effort.id] === effort.choices[effort.choices.length - 1]!.id;

  // Nearly out on its subscription: a row on top of the tray, with an agent that has room.
  const worst = agent
    ? tightest(
        quotas.find((q) => q.agentId === agent.id),
        [model, modelName],
      )
    : undefined;
  const atLimit = warning?.level === "full";
  const trayQuota: TrayQuota | undefined =
    warning && agent && worst && quotaSeen[agent.id] !== warning.key
      ? {
          level: warning.level,
          usedPercent: worst.usedPercent,
          text: warning.text,
          brief: warning.brief,
          ...(warning.when ? { when: warning.when } : {}),
          ...(roomier && !running
            ? {
                roomier: { id: roomier.id, name: roomier.name },
                onSwitch: () => pickAgent(roomier.id),
              }
            : {}),
          ...(props.onSubscriptions ? { onLimits: props.onSubscriptions } : {}),
          onDismiss: () => dismissQuotaWarning(agent.id, warning.key),
        }
      : undefined;

  const closeMenus = (keep?: "plus" | "picker" | "ctx") => {
    if (keep !== "plus") setPlusOpen(false);
    if (keep !== "picker") setMenu(false);
    if (keep !== "ctx") setCtxOpen(false);
  };
  const hasText = text.trim().length > 0 || prs.length > 0;
  const hasDraft = hasText || hasImages;
  const agentLabel = agent?.name ?? (thread ? tr("agentRemoved") : tr("noInstalled"));
  const effortName = effort?.choices.find((c) => c.id === settings[effort.id])?.name;
  const noProject = !project && !props.onNeedProject;
  const context: ComposerContext = {
    project,
    ...(!thread && props.projects && props.onPickProject ? { projects: props.projects } : {}),
    ...(thread?.workspace ? { branch: thread.workspace.branch } : {}),
    // Only those the agent that answers gets.
    mcpServers: (props.mcpServers ?? []).filter(
      (s) => !s.agentIds || (!!agentId && s.agentIds.includes(agentId)),
    ),
  };
  const openImages = (from: "files" | "camera") => {
    setPlusOpen(false);
    (from === "camera" ? camera : filePicker).current?.click();
  };
  /** Starts the word the composer already completes: @ files, $ skills, / commands. */
  const insertWord = (word: "@" | "$" | "/") => {
    setPlusOpen(false);
    input.current?.focus();
    if (word === "/") {
      // A command is the message's first word.
      const rest = text.trimStart();
      putText(rest ? `/ ${rest}` : "/", 1);
      return;
    }
    const before = text.slice(0, caret);
    const space = before && !/\s$/.test(before) ? " " : "";
    // A word inserted from the menu is new, even just before an existing word.
    // Leave the following text outside the range replaced by a suggestion.
    const left = before + space + word;
    const after = text.slice(input.current?.selectionEnd ?? caret);
    const value = left + (after && !mentionSeparator(after) ? " " : "") + after;
    setTyped({ source: value, start: left.length - 1, end: left.length });
    insertMention(value, left.length, true);
  };
  const openMcp = () => {
    setPlusOpen(false);
    (props.onMcp ?? props.onConnections)();
  };
  const usage = thread?.usage;
  const usedShare = usage && usage.size > 0 ? Math.round((usage.used / usage.size) * 100) : 0;
  // A chat outside any project (« Discussions ») shows no context gauge: short questions.
  const outside = isDiscussionsProject(project);

  const plusButton = (size: number) => (
    <button
      className={size === 20 ? "cb soft" : "cb"}
      data-a="pmenu"
      aria-label={tr("add")}
      aria-haspopup="menu"
      aria-expanded={plusOpen}
      disabled={noProject}
      title={noProject ? tr("createFirst") : undefined}
      onClick={() => {
        if (!plusOpen) closeMenus("plus");
        setPlusOpen(!plusOpen);
      }}
    >
      <I n="plus" s={size} />
    </button>
  );
  const micButton = (size: number, soft: boolean) =>
    canDictate &&
    !voice &&
    !hasDraft && (
      <button
        className={`cb${soft ? " soft" : ""} mic`}
        aria-label={tr("dictate")}
        title={tr("dictate")}
        onClick={() =>
          readPref("dictationNotice") === "1" ? startVoice() : setPrep({ tool: "guide" })
        }
      >
        <I n="mic" s={size} />
      </button>
    );
  let sendButtons: React.ReactNode;
  if (voice)
    sendButtons = (
      <button
        key="voice-stop"
        type="button"
        className="cb stop vox"
        aria-label={tr("finishDictation")}
        onClick={stopVoice}
      >
        <I n="stop" s={13} />
        <span className="vx-t">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
        </span>
      </button>
    );
  else if (running)
    // While the agent works, Stop never leaves; what is typed goes in line beside it.
    sendButtons = (
      <>
        <button
          key="turn-stop"
          type="button"
          className={`cb stop${hasText ? " soft" : ""}`}
          aria-label={tr("stop")}
          title={tr("stop")}
          onClick={() => {
            if (!thread || isVoiceCancelGuarded(voiceEndedAt.current)) return;
            connection.send({ type: "thread.cancel", threadId: thread.id });
          }}
        >
          <I n="stop" s={13} />
        </button>
        {hasText && (
          <button
            className="cb go"
            aria-label={tr("enqueue")}
            title={tr("queueHint")}
            disabled={busy}
            onClick={() => void submit()}
          >
            <I n="up" s={19} />
          </button>
        )}
      </>
    );
  else if (atLimit && roomier && !thread && hasDraft)
    sendButtons = (
      <button
        className="cb go alt"
        aria-label={tr("sendTo", roomier.name)}
        disabled={!canSend}
        onClick={() => void submit(roomier.id)}
      >
        <I n="up" s={19} />
        {roomier.name}
      </button>
    );
  else
    sendButtons = hasDraft && (
      <button
        className="cb go"
        aria-label={tr("send")}
        title={images.sending ? tr("imageUploading") : undefined}
        disabled={!canSend}
        onClick={() => void submit()}
      >
        <I n="up" s={19} />
      </button>
    );

  const accessPill = (folded: boolean) => {
    const icon = full ? "bolt" : mode === "edits" ? "edit" : "hand";
    const label = full ? tr("fullAccess") : mode === "edits" ? tr("autoEdits") : tr("supervised");
    const aria = full ? tr("fullHint") : mode === "edits" ? tr("editsHint") : tr("supervisedHint");
    return (
      <button
        type="button"
        className={`accp${folded ? " folded" : ""}${mode === "supervised" ? " sup" : ""}`}
        aria-label={aria}
        title={aria}
        onClick={() => {
          closeMenus();
          setSheet("plus");
        }}
      >
        <I n={icon} s={13} />
        {folded ? <span className="wo">{label}</span> : label}
      </button>
    );
  };

  return (
    <div
      className="cw"
      ref={root}
      // Only the text opens the composer: its « + » works from the folded line too.
      onFocus={(e) => (e.target as Element) === input.current && setFocused(true)}
      onPointerDownCapture={() => {
        clearTimeout(pressOver.current);
        pressedInside.current = true;
      }}
      onPointerUpCapture={released}
      onPointerCancelCapture={released}
      onBlur={(e) => {
        const box = e.currentTarget;
        if (box.contains(e.relatedTarget as Node | null)) return;
        // Safari gives no `relatedTarget` when a button is touched: wait for the click to
        // land before folding the composer, then fold only if the focus really left it.
        if (pressedInside.current) {
          setTimeout(() => {
            pressedInside.current = false;
            if (!box.contains(document.activeElement)) setFocused(false);
          }, 300);
          return;
        }
        setFocused(false);
      }}
    >
      {/* Hiding suggestions must not discard an edit in a queue open on another screen. */}
      <div className="dcw" style={suggesting ? { display: "none" } : undefined}>
        {thread && <JourneyLauncher compact />}
        {thread?.quota && <QuotaBar thread={thread} quota={thread.quota} />}
        {trayQuota && !voice && !thread?.quota && (
          <div className={`updb glass qw ${trayQuota.level}`} role="status">
            <span className="tx" title={roomy ? undefined : trayQuota.text}>
              {roomy ? trayQuota.text : trayQuota.brief}
              {trayQuota.when && <small>{trayQuota.when}</small>}
            </span>
            {trayQuota.roomier && trayQuota.onSwitch ? (
              <button
                className="b2 soft press"
                aria-label={tr("switchToAgent", trayQuota.roomier.name)}
                onClick={trayQuota.onSwitch}
              >
                <span className="wo">{tr("switchTo")} </span>
                <span className="nm">{trayQuota.roomier.name}</span>
              </button>
            ) : (
              trayQuota.onLimits && (
                <button className="b2 soft press" onClick={trayQuota.onLimits}>
                  {tr("limits")}
                </button>
              )
            )}
            <button
              className="gbt press"
              aria-label={tr("hideWarning")}
              onClick={trayQuota.onDismiss}
            >
              <I n="x" s={14} />
            </button>
          </div>
        )}
        {localOnly && (
          <span role="alert" className="ppill">
            {tr("draftUnsaved")}
          </span>
        )}
        {draftOf && (
          <DraftVersions
            thread={draftOf}
            current={draftValue}
            writer={writer}
            restore={(value) => {
              previousDraft.current = "";
              setWriter(newId());
              const restored = takePrLinks(value);
              setPrs(restored.links);
              putText(restored.text, restored.text.length);
            }}
          />
        )}
        {thread && <MessageQueue key={thread.id} thread={thread} agent={agentLabel} />}
      </div>
      <div
        className={`cmp${open ? " open" : ""}${focused && !full ? " focus" : ""}${full ? " full" : ""}${hasImages ? " hasatt" : ""}${voice ? " voice" : ""}${dropping ? " drop" : ""}`}
        id="cmp"
        data-composer-drop="1"
        ref={card}
      >
        {/* Its margin makes the composer look taller or shorter while it changes shape. */}
        <span className="cgrow" aria-hidden />
        <ComposerImages drafts={images.drafts} onRemove={images.remove} />
        {dropping && (
          <div className="cdrop" aria-hidden>
            {tr("dropMedia")}
          </div>
        )}
        <input
          ref={filePicker}
          type="file"
          accept={MEDIA_ACCEPT}
          multiple
          hidden
          aria-label={tr("pickMedia")}
          onChange={takePicked}
        />
        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          aria-label={tr("takePhoto")}
          onChange={takePicked}
        />
        {prs.length > 0 && (
          <div className="cprs">
            {/* A chip for each pull request; all of its addresses are sent. */}
            {prs
              .filter((l, i) => prs.findIndex((h) => prKey(h) === prKey(l)) === i)
              .map((l) => (
                <PrChip
                  key={prKey(l)}
                  link={l}
                  onRemove={() => setPrs((had) => had.filter((h) => prKey(h) !== prKey(l)))}
                />
              ))}
          </div>
        )}
        <div className="line">
          {!open && plusButton(20)}
          {voice && (
            <div className="vxp" aria-live="polite">
              {voice.heard.final || voice.heard.interim ? (
                <>
                  {voice.typed && <span className="vxp-typed">{voice.typed} </span>}
                  {voice.heard.final && heardText}
                  <span className="vxp-cur">{voice.heard.interim}</span>
                </>
              ) : (
                <span className="vxp-ph">{placeholder}</span>
              )}
            </div>
          )}
          <textarea
            ref={input}
            hidden={!!voice}
            readOnly={busy}
            rows={1}
            value={text}
            data-thread-id={thread?.id}
            placeholder={placeholder}
            aria-label={props.label ?? tr("message")}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={suggesting}
            aria-controls={suggesting ? "composer-suggest" : undefined}
            aria-activedescendant={
              suggesting && suggestions.length ? `sg-${highlighted}` : undefined
            }
            onChange={(e) => {
              if (thread) connection.journey.typing(thread.id);
              insertion.current = undefined;
              setTyped(typedMention(text, e.target.value, e.target.selectionStart, typed));
              setText(e.target.value);
              setCaret(e.target.selectionStart);
              setActive(0);
              // Erasing back to the `/`, `@` or `$` opens the list again.
              if (dismissed !== null && e.target.value.length <= dismissed + 1) setDismissed(null);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onPaste={(e) => {
              if (busy) {
                e.preventDefault();
                return;
              }
              const files = pastedImages(e.clipboardData);
              if (files.length) {
                e.preventDefault();
                images.add(files);
                return;
              }
              const pasted = e.clipboardData.getData("text/plain");
              if (!pasted) return;
              const taken = takePrLinks(pasted);
              if (!taken.links.length) return;
              e.preventDefault();
              setPrs((had) => [
                ...had,
                ...taken.links.filter((l) => !had.some((h) => h.url === l.url)),
              ]);
              const el = e.currentTarget;
              const start = el.selectionStart;
              const end = el.selectionEnd;
              const next = text.slice(0, start) + taken.text + text.slice(end);
              const nextCaret = start + taken.text.length;
              setText(next);
              setCaret(nextCaret);
              setActive(0);
              requestAnimationFrame(() => el.setSelectionRange(nextCaret, nextCaret));
            }}
            onFocus={() => {
              // With no project yet, « Discussions » is made as soon as the user comes to write,
              // so the agent's models, files and commands are there by the time they send.
              if (!project) void needProject();
              // Skills or commands added to the folder since show up without a reload.
              loadCatalog();
            }}
            onKeyDown={(e) => {
              const change = insertion.current;
              if (
                change &&
                change.folder === folder &&
                !e.nativeEvent.isComposing &&
                (e.ctrlKey || e.metaKey) &&
                !e.altKey &&
                e.key.toLowerCase() === "z"
              ) {
                if (!e.shiftKey && !change.undone && change.after === text) {
                  e.preventDefault();
                  change.undone = true;
                  selectionEnd.current = change.end;
                  putText(change.before, change.start);
                  return;
                }
                if (e.shiftKey && change.undone && change.before === text) {
                  e.preventDefault();
                  change.undone = false;
                  putText(change.after, change.at);
                  return;
                }
              }
              if (suggesting && !e.nativeEvent.isComposing) {
                const count = suggestions.length;
                if (e.key === "ArrowDown" && count) {
                  e.preventDefault();
                  setActive((highlighted + 1) % count);
                  return;
                }
                if (e.key === "ArrowUp" && count) {
                  e.preventDefault();
                  setActive((highlighted - 1 + count) % count);
                  return;
                }
                // Enter must not send a partial file mention while the search is in flight.
                // Escape still dismisses the list. Touch keyboards keep their newline.
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  fileQuery !== null &&
                  files === null &&
                  enterSends()
                ) {
                  e.preventDefault();
                  if (fileFailed) retryFile((n) => n + 1);
                  return;
                }
                if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && count) {
                  e.preventDefault();
                  const item = suggestions[highlighted];
                  if (item) pick(item);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setDismissed(trigger.start);
                  return;
                }
              }
              // Shift+Tab in the text cycles the access mode.
              if (e.key === "Tab" && e.shiftKey) {
                e.preventDefault();
                setMode(mode === "supervised" ? "edits" : mode === "edits" ? "full" : "supervised");
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && enterSends()) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          {!open && !voice && accessPill(true)}
          {!open && micButton(19, true)}
          {!open && sendButtons}
        </div>
        <div className="bar">
          {plusButton(22)}
          <span className="acs">{accessPill(false)}</span>
          <span className="sp" />
          {usage && !outside && (
            <button
              className={`gz${usedShare >= 90 ? " full" : ""}${ctxOpen ? " on" : ""}`}
              aria-label={tr("contextUsed", usedShare)}
              aria-haspopup="dialog"
              aria-expanded={ctxOpen}
              onClick={() => {
                if (!ctxOpen) closeMenus("ctx");
                setCtxOpen(!ctxOpen);
              }}
            >
              <ContextRing share={usedShare} />
            </button>
          )}
          <button
            className="mdl"
            // In a thread whose agent is gone, the picker is how it goes to another one.
            disabled={thread ? running : !agent?.available}
            title={
              thread && running
                ? tr("betweenReplies")
                : thread && !agent?.available
                  ? tr("unavailableAgent")
                  : undefined
            }
            aria-label={tr(
              "agentLabel",
              [agentLabel, modelName, modeName, effortName].filter(Boolean).join(" "),
            )}
            aria-haspopup="menu"
            aria-expanded={pickerOpen}
            onClick={() => {
              if (!menu) closeMenus("picker");
              setMenu((m) => !m);
            }}
          >
            <span className="mn">{modelName ?? agentLabel}</span>{" "}
            {modeName && <span className="ef">{modeName}</span>}{" "}
            {effortName && <span className={`ef${galaxy ? " gx" : ""}`}>{effortName}</span>}
            <span className="cv">
              <I n="down" s={13} />
            </span>
          </button>
          {micButton(20, false)}
          {sendButtons}
        </div>
        <div className="vlevel" aria-hidden>
          <i />
        </div>
      </div>
      {voice && (
        <div className="vxh">
          <button onClick={stopVoice}>
            <kbd>{tr("enter")}</kbd> {tr("finish")}
          </button>
          <button onClick={cancelVoice}>
            <kbd>{tr("escape")}</kbd> {tr("cancelLower")}
          </button>
        </div>
      )}
      {!!prep && project && !locked && (
        <Suspense fallback={null}>
          {prep.tool === "pending" ? (
            <PendingFiles
              images={images}
              project={project.id}
              thread={thread?.id}
              onClose={() => setPrep(undefined)}
            />
          ) : prep.tool === "scenario" ? (
            <Scenario
              existing={images.drafts.length}
              onClose={() => setPrep(undefined)}
              onAdd={(files, body) => {
                const next = text.trim() ? text + "\n\n" + body : body;
                setPrep(undefined);
                images.add(files);
                putText(next, next.length);
              }}
            />
          ) : prep.tool === "mission" ? (
            <MissionForm
              source={prep.source ?? text}
              fromMessage={prep.source !== undefined}
              project={project.id}
              onClose={() => setPrep(undefined)}
              onInsert={(body, replace) => {
                const next = !replace && text.trim() ? text + "\n\n" + body : body;
                setPrep(undefined);
                putText(next, next.length);
              }}
            />
          ) : (
            <VoiceReview
              mode={prep.tool}
              transcript={prep.source ?? ""}
              project={project.id}
              onStart={() => {
                writePref("dictationNotice", "1");
                setPrep(undefined);
                startVoice();
              }}
              onClose={() => setPrep(undefined)}
              onInsert={(value) => {
                const next = joinDictation(text, { final: value, interim: "" });
                setPrep(undefined);
                putText(next, next.length);
              }}
            />
          )}
        </Suspense>
      )}
      {review && (
        <Suspense fallback={null}>
          <SendPreview
            thread={thread}
            project={project}
            agent={alternative ? recipient : agent}
            model={alternative ? recipient?.defaultModel : model}
            mode={mode}
            settings={alternative ? {} : settings}
            images={images}
            running={running}
            isolated={isolated}
            busy={busy}
            canSend={canSend}
            submission={resolveSubmission(withPrLinks(text.trim(), prs), commands)}
            onClose={() => setReview(false)}
            onSend={(copy) => {
              setReview(false);
              void submit(alternative, copy);
            }}
          />
        </Suspense>
      )}
      {(plusOpen || plusOut) && (
        <Suspense fallback={null}>
          <PlusPop
            {...context}
            out={!plusOpen}
            onImage={openImages}
            onInsert={insertWord}
            onWhere={() => {
              setPlusOpen(false);
              setSheet("where");
            }}
            {...(!thread && props.projects && props.onPickProject
              ? {
                  where: {
                    projects: props.projects,
                    onPickProject: (id: string) => {
                      setPlusOpen(false);
                      props.onPickProject?.(id);
                    },
                    ...(props.onPickLoose
                      ? {
                          onPickLoose: () => {
                            setPlusOpen(false);
                            props.onPickLoose?.();
                          },
                        }
                      : {}),
                    onNewProject: () => {
                      setPlusOpen(false);
                      props.onNewProject();
                    },
                  },
                }
              : {})}
            onMcp={openMcp}
            onReviewSend={() => {
              setPlusOpen(false);
              setAlternative(undefined);
              setReview(true);
            }}
            onMore={() => {
              setPlusOpen(false);
              setSheet("plus");
            }}
          />
        </Suspense>
      )}
      {ctxOpen && usage && !outside && (
        <div className="ctxp" role="dialog" aria-label={tr("agentContext")}>
          <div className="cxh">
            <b>{tr("percent", usedShare)}</b>
            <span>
              {Math.round(usage.used / 1000)} {tr("tokensOf")} {Math.round(usage.size / 1000)}{" "}
              {tr("tokensK")}
            </span>
          </div>
          <div className="cxb">
            <i
              style={{
                width: `${Math.min(100, usedShare)}%`,
                ...(usedShare >= 90 ? { background: "var(--err)" } : {}),
              }}
            />
          </div>
          {thread?.canCompact && !running && (
            <button
              className={`b2 ${usedShare >= 90 ? "ink" : "soft"} press`}
              onClick={() => {
                setCtxOpen(false);
                connection.send({ type: "thread.send", threadId: thread.id, text: "/compact" });
              }}
            >
              {tr("compactContext")}
            </button>
          )}
        </div>
      )}
      {pickerSeen && (
        <Suspense fallback={null}>
          <Picker
            open={pickerOpen}
            agents={agents}
            agent={agent}
            model={model}
            favorites={props.favorites}
            projectId={(project ?? looseFolder)?.id}
            inThread={!!thread}
            agentsTitle={thread ? tr("switchAgent") : tr("agent")}
            settings={settings}
            onPickSetting={pickSetting}
            onPickAgent={pickAgent}
            onPickAgentModel={(id, model, stay) => {
              if (thread) {
                if (stay) return;
                setThreadModel(thread.id, { agentId: id, model });
              } else if (props.loose) {
                setLoosePick({ agentId: id, ...(model ? { model } : {}) });
              } else {
                setPickedAgentId(id);
                writePref("agent", id);
                if (model) {
                  setModelPicks((p) => ({ ...p, [id]: model }));
                  writePref(`model.${id}`, model);
                }
              }
              if (stay) return;
              setMenu(false);
              input.current?.focus();
            }}
            onPickModel={(id, stay) => {
              if (thread) {
                if (stay) return;
                setThreadModel(thread.id, { agentId: thread.agentId, model: id });
              } else if (agent && props.loose) setLoosePick({ agentId: agent.id, model: id });
              else if (agent) {
                setModelPicks((p) => ({ ...p, [agent.id]: id }));
                writePref(`model.${agent.id}`, id);
              }
              if (stay) return;
              setMenu(false);
              input.current?.focus();
            }}
            onClose={() => setMenu(false)}
          />
        </Suspense>
      )}
      {suggesting && trigger && (
        <Suggestions
          kind={trigger.kind}
          items={suggestions}
          active={highlighted}
          empty={empty}
          onPick={pick}
          onHover={setActive}
        />
      )}
      {plusSheetSeen && (
        <Suspense fallback={null}>
          <PlusSheet
            {...context}
            open={sheet === "plus"}
            onPrepare={(tool) => setPrep({ tool })}
            onClose={() => setSheet(null)}
            mode={mode}
            onMode={setMode}
            thread={thread}
            agentName={agent?.name}
            {...(!thread && project?.git
              ? {
                  isolated: {
                    on: isolated,
                    onPick: (on: boolean) => {
                      setDefault({ isolated: on });
                    },
                  },
                }
              : {})}
            onImage={openImages}
            onInsert={insertWord}
            onWhere={() => setSheet("where")}
            onMcp={openMcp}
          />
        </Suspense>
      )}
      {!thread && props.projects && props.onPickProject && whereSheetSeen && (
        <Suspense fallback={null}>
          <WhereSheet
            open={sheet === "where"}
            onClose={() => setSheet(null)}
            project={project}
            projects={props.projects}
            onPickProject={props.onPickProject}
            {...(props.onPickLoose ? { onPickLoose: props.onPickLoose } : {})}
            onNewProject={props.onNewProject}
          />
        </Suspense>
      )}
    </div>
  );
}

/** How full the agent's context is, as a small ring. */
function ContextRing({ share }: { share: number }) {
  const r = 7.2;
  const around = 2 * Math.PI * r;
  return (
    <svg width="20" height="20" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r={r} fill="none" stroke="var(--track)" strokeWidth="2.2" />
      <circle
        cx="9"
        cy="9"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeDasharray={`${((around * Math.min(100, share)) / 100).toFixed(1)} ${around.toFixed(1)}`}
        transform="rotate(-90 9 9)"
      />
    </svg>
  );
}
