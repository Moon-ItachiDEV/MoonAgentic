// A small, free ACP agent for development and tests. It streams text, runs a fake tool,
// asks permission before a fake edit, and shares a plan, like a real coding agent would.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import type * as acp from "@agentclientprotocol/sdk";

const PROTOCOL_VERSION = 1;
class RpcError extends Error {
  readonly code: number;
  readonly data?: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

interface RpcClient {
  notify(method: string, params?: unknown): Promise<void>;
  request<R = unknown>(method: string, params?: unknown): Promise<R>;
}

const pause = Number(process.env.MOONAGENTIC_DEMO_DELAY_MS ?? 0);
// How the demo offers models: as a config option (default), the older `models` field, or not at all.
const modelStyle = process.env.MOONAGENTIC_DEMO_MODELS ?? "options";
const cancelled = new Set<string>();
const models = new Map<string, string>();
const modes = new Map<string, string>();
const efforts = new Map<string, string>();
const used = new Map<string, number>();
const mcpNames = new Map<string, string[]>();
/** The MCP servers each session was given, to call the tools of one as a real agent does. */
const mcpServers = new Map<string, acp.McpServer[]>();

type Ask = (method: string, params: unknown) => Promise<unknown>;
/** The « moonagentic » server of each session, started once and kept, as a real agent does. */
const bridges = new Map<string, Promise<Ask>>();

function bridgeOf(sessionId: string, server: acp.McpServerStdio): Promise<Ask> {
  const known = bridges.get(sessionId);
  if (known) return known;
  const child = spawn(server.command, server.args, {
    env: { ...process.env, ...Object.fromEntries(server.env.map((e) => [e.name, e.value])) },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const answers = createInterface({ input: child.stdout });
  const waiting = new Map<number, (result: unknown) => void>();
  answers.on("line", (line) => {
    const message = JSON.parse(line) as { id: number; result?: unknown; error?: unknown };
    waiting.get(message.id)?.(message.result ?? message.error);
  });
  let next = 0;
  const ask: Ask = (method, params) =>
    new Promise<unknown>((resolve) => {
      next += 1;
      waiting.set(next, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: next, method, params })}\n`);
    });
  const started = ask("initialize", { protocolVersion: "2025-06-18", capabilities: {} }).then(
    () => {
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );
      return ask;
    },
  );
  bridges.set(sessionId, started);
  return started;
}

/**
 * Calls a tool of the « moonagentic » MCP server the session was given, as a real agent
 * would: through the server it started for the session. Returns what the tool said.
 */
async function callMoonAgentic(sessionId: string, name: string, args: unknown): Promise<string> {
  const server = mcpServers.get(sessionId)?.find((m) => m.name === "moonagentic");
  if (!server || !("command" in server)) return "Aucun outil MoonAgentic dans cette session.";
  const ask = await bridgeOf(sessionId, server);
  const result = (await ask("tools/call", { name, arguments: args })) as {
    content?: { text: string }[];
  };
  return result.content?.[0]?.text ?? JSON.stringify(result);
}

/** The folder each session works in. */
const cwds = new Map<string, string>();
/** The demo's generated image: 480 by 320 pixels, a sky over the ice, drawn as a PNG on demand. */
let cachedDemoPng: Buffer | undefined;
function getDemoPng(): Buffer {
  if (cachedDemoPng) return cachedDemoPng;
  const [width, height] = [480, 320];
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const ice = y > height * 0.62;
    for (let x = 0; x < width; x++) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      const t = y / height;
      rows[at] = ice ? 225 : Math.round(40 + 120 * t);
      rows[at + 1] = ice ? 238 : Math.round(80 + 110 * t);
      rows[at + 2] = ice ? 248 : Math.round(190 + 50 * t);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([size, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8 bits per channel
  header[9] = 2; // red, green, blue
  cachedDemoPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return cachedDemoPng;
}

/** A file of 1,200 lines: a result too large to travel with the timeline. */
const BIG_FILE = Array.from(
  { length: 1200 },
  (_, n) => `export const ligne${n + 1} = ${n + 1};`,
).join("\n");

/** A long answer with all that Markdown costs to draw: titles, lists, a table, code. */
const longAnswer = (parts: number) =>
  Array.from(
    { length: parts },
    (_, n) =>
      `## Partie ${n + 1}\n\n` +
      "Voici une explication assez longue pour ressembler à une vraie réponse, avec du **gras**, " +
      "du `code` en ligne et un [lien](https://example.com). Elle continue sur plusieurs phrases " +
      "pour que le texte grandisse pendant que tu le lis.\n\n" +
      "- un premier point, avec quelques mots de plus\n- un deuxième point\n- un troisième\n\n" +
      "| Fichier | Rôle |\n| --- | --- |\n| `app.ts` | le point d'entrée |\n| `hub.ts` | l'état |\n\n" +
      "```ts\nexport function answer(): number {\n  return 42;\n}\n```\n\n",
  ).join("");

const CONTEXT_SIZE = 200_000;
/** Characters that are not seen and change how a text reads, for « /trompeur ». */
const RLO = "\u202E";
const PDF = "\u202C";
const ZWSP = "\u200B";

const modeChoices = [
  { id: "agent", name: "Agent", description: "Lit et modifie le code" },
  { id: "plan", name: "Plan", description: "Propose sans rien modifier" },
];

const configOptions = (sessionId: string): acp.SessionConfigOption[] => [
  {
    id: "model",
    name: "Modèle",
    category: "model",
    type: "select",
    currentValue: models.get(sessionId) ?? "rapide",
    options: [
      { value: "rapide", name: "Démo rapide" },
      { value: "precis", name: "Démo précis", description: "Prend son temps" },
    ],
  },
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: modes.get(sessionId) ?? "agent",
    options: modeChoices.map((m) => ({ value: m.id, name: m.name, description: m.description })),
  },
  {
    id: "effort",
    name: "Effort",
    category: "thought_level",
    type: "select",
    currentValue: efforts.get(sessionId) ?? "moyen",
    options: [
      { value: "bas", name: "Bas" },
      { value: "moyen", name: "Moyen" },
      { value: "haut", name: "Haut" },
      // Like real agents, a bigger model offers more effort levels.
      ...(models.get(sessionId) === "precis" ? [{ value: "max", name: "Max" }] : []),
    ],
  },
];

const legacyModes = (sessionId: string): acp.SessionModeState => ({
  availableModes: modeChoices,
  currentModeId: modes.get(sessionId) ?? "agent",
});

const legacyModels = (sessionId: string) => ({
  availableModels: [
    { modelId: "rapide", name: "Démo rapide" },
    { modelId: "precis", name: "Démo précis" },
  ],
  currentModelId: models.get(sessionId) ?? "rapide",
});

type RequestHandler = (ctx: { params: never; client: RpcClient }) => unknown;
type NotificationHandler = (ctx: { params: never; client: RpcClient }) => unknown;

const requestHandlers: Record<string, RequestHandler> = {
  initialize: async () => {
    // Stands for an agent stuck at startup, such as one waiting for a sign-in.
    if (modelStyle === "hang") await new Promise(() => undefined);
    if (modelStyle === "fail") throw new Error("Connecte-toi d'abord.");
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: modelStyle === "load" || modelStyle === "resume-fail" || modelStyle === "lost",
        // Stands for an agent that says it resumes sessions but fails to, and can reload them;
        // « lost » for one that can do neither any more, as when it no longer has the session.
        ...(modelStyle === "resume-fail" || modelStyle === "lost"
          ? { sessionCapabilities: { resume: {} } }
          : {}),
        mcpCapabilities: { http: false, sse: false },
        promptCapabilities: {
          embeddedContext: process.env.MOONAGENTIC_DEMO_EMBED !== "0",
          image: process.env.MOONAGENTIC_DEMO_IMAGES !== "0",
        },
      },
      agentInfo: { name: "moonagentic-demo", version: "0.1.0" },
    };
  },
  "session/new": ({ params, client }: { params: acp.NewSessionRequest; client: RpcClient }) => {
    // Stands for an agent whose user has not signed in with its own tool yet.
    if (modelStyle === "auth") throw new RpcError(-32000, "Authentication required");
    const sessionId = randomUUID();
    cwds.set(sessionId, params.cwd);
    mcpNames.set(
      sessionId,
      params.mcpServers.map((m) => m.name).filter((name) => name !== "moonagentic"),
    );
    mcpServers.set(sessionId, params.mcpServers);
    // Lists its commands right behind the reply naming the session, often in the same read.
    queueMicrotask(() => {
      void client.notify("session/update", {
        sessionId,
        update: {
          sessionUpdate: "available_commands_update",
          availableCommands: [
            { name: "compact", description: "Résume la conversation" },
            { name: "init", description: "Écrit le fichier d'instructions du dépôt (démo)" },
            {
              name: "explique",
              description: "Explique un fichier (démo)",
              input: { hint: "fichier à expliquer" },
            },
          ],
        },
      });
    });
    if (modelStyle === "legacy")
      return { sessionId, models: legacyModels(sessionId), modes: legacyModes(sessionId) };
    if (modelStyle === "none") return { sessionId };
    return { sessionId, configOptions: configOptions(sessionId) };
  },
  "session/set_model": ({ params }: { params: { sessionId: string; modelId: string } }) => {
    models.set(params.sessionId, params.modelId);
    return {};
  },
  "session/resume": () => {
    throw new Error("Session introuvable.");
  },
  // Like a real agent reloading a saved session: it replays the model the session last ran.
  "session/load": async ({
    params,
    client,
  }: {
    params: acp.LoadSessionRequest;
    client: RpcClient;
  }) => {
    if (modelStyle === "lost") throw new Error("Session introuvable.");
    const { sessionId } = params;
    cwds.set(sessionId, params.cwd);
    mcpNames.set(
      sessionId,
      params.mcpServers.map((m) => m.name),
    );
    await client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "config_option_update", configOptions: configOptions(sessionId) },
    });
    // Then where its reloaded context stands, as current state rather than history.
    used.set(sessionId, 99_000);
    await client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "usage_update", used: 99_000, size: CONTEXT_SIZE },
    });
    return { configOptions: configOptions(sessionId) };
  },
  "session/set_config_option": ({ params }: { params: acp.SetSessionConfigOptionRequest }) => {
    if ("value" in params && typeof params.value === "string") {
      const settings = { model: models, mode: modes, effort: efforts }[params.configId];
      settings?.set(params.sessionId, params.value);
    }
    return { configOptions: configOptions(params.sessionId) };
  },
  "session/set_mode": ({ params }: { params: acp.SetSessionModeRequest }) => {
    modes.set(params.sessionId, params.modeId);
    return {};
  },
  "session/prompt": async ({
    params,
    client,
  }: {
    params: acp.PromptRequest;
    client: RpcClient;
  }) => {
    const { sessionId } = params;
    cancelled.delete(sessionId);
    const texts = params.prompt.flatMap((b) => (b.type === "text" ? [b.text] : []));
    // Files and skills the message points at come after its text, as links or as content.
    const attached = params.prompt.flatMap((b) =>
      b.type === "image"
        ? [`${b.mimeType}, ${Buffer.from(b.data, "base64").length} octets (image)`]
        : b.type === "resource_link"
          ? [`${b.name} (lien)`]
          : b.type === "resource" && "text" in b.resource
            ? [`${decodeURIComponent(b.resource.uri.split("/").pop() ?? "")} (texte)`]
            : [],
    );
    // The last non-annotation text block is the user's message; one before it carries project memory and/or earlier conversation.
    const userTexts = texts.filter((t) => !t.startsWith("[Vidéo jointe "));
    const ask = userTexts.at(-1) ?? "";
    const firstAsk = texts.length > 1 ? texts[0]?.match(/^Utilisateur : (.*)$/m)?.[1] : undefined;
    const memoryLine =
      texts.length > 1
        ? texts[0]
            ?.match(
              /^Mémoire (?:partagée du projet|commune)[^\n]*:\n\n([\s\S]*?)(?:\n\nMémoire partagée du projet|\n\nTu reprends une conversation|$)/,
            )?.[1]
            ?.trim()
        : undefined;
    const update = async (u: acp.SessionUpdate) => {
      if (pause) await delay(pause);
      await client.notify("session/update", { sessionId, update: u });
    };
    const say = async (text: string, kind: "agent_message_chunk" | "agent_thought_chunk") => {
      for (const word of text.split(/(?<= )/)) {
        await update({ sessionUpdate: kind, content: { type: "text", text: word } });
      }
    };
    const askPermission = async (
      toolCall: acp.ToolCall,
      options: acp.PermissionOption[],
    ): Promise<acp.RequestPermissionResponse> => {
      await update({ sessionUpdate: "tool_call", status: "pending", ...toolCall });
      return client.request("session/request_permission", {
        sessionId,
        toolCall,
        options,
      } satisfies acp.RequestPermissionRequest);
    };

    // As a coordinator woken by what its threads did: a question held in a form, it answers
    // itself in the thread; anything else, it says what it heard.
    const news = ask.indexOf("Nouvelles des fils que tu as ouverts");
    if (news >= 0) {
      const told = ask.slice(news);
      const held = told.match(/\]\(fil:([^)]+)\) attend, son tour retenu/);
      if (held) {
        const said = await callMoonAgentic(sessionId, "message_thread", {
          thread_id: held[1],
          text: "Prends la file en mémoire.",
          mode: "steer",
        });
        await say(
          said.includes('"sent_to"') ? "J'ai répondu à sa question à sa place." : said,
          "agent_message_chunk",
        );
        return { stopReason: "end_turn" };
      }
      const n = told.match(/\]\(fil:/g)?.length ?? 0;
      await say(`Bien reçu : ${n} nouvelle${n > 1 ? "s" : ""}.`, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    // What a coordinator asked a thread, without what MoonAgentic adds around it.
    const reply = ask.indexOf("\n\n---\nComment répondre");
    const brief = reply >= 0 ? ask.slice(0, reply).split("\n").at(-1)?.trim() : undefined;
    if (brief === "/plante") throw new Error("Le fil a planté exprès.");
    if (ask.includes("boom")) throw new Error("Le démo a planté exprès.");
    // A subscription quota run out, for the models the file lists (« model » or « model|words »):
    // read at every message, so a test can spend a quota and give it back.
    const quotaFile = process.env.MOONAGENTIC_DEMO_QUOTA_FILE;
    if (quotaFile && existsSync(quotaFile)) {
      const model = models.get(sessionId) ?? "rapide";
      for (const line of readFileSync(quotaFile, "utf8").split("\n")) {
        const [spent, words] = line.trim().split("|");
        if (spent === model) {
          throw new Error(words || "You've hit your usage limit. Try again in 2 hours.");
        }
      }
    }

    // As Hydrogen does out of any project: its tool at work for a while, the image made in its
    // own folder, and an answer that only links to it by its name.
    if (ask.includes("dessine une image")) {
      await update({
        sessionUpdate: "tool_call",
        toolCallId: "image",
        title: "generate_image",
        kind: "other",
        status: "in_progress",
      });
      await delay(Number(process.env.MOONAGENTIC_DEMO_IMAGE_MS ?? 2500));
      // Started from the command line, as the app does: `antigravity-cli`, not `antigravity`.
      const made = path.join(os.homedir(), ".gemini", "antigravity-cli", "brain", sessionId);
      mkdirSync(made, { recursive: true });
      const name = `lune_${Date.now()}.png`;
      writeFileSync(path.join(made, name), getDemoPng());
      await update({ sessionUpdate: "tool_call_update", toolCallId: "image", status: "completed" });
      await say(`Voici l'image de la lune.\n\n[${name}](${name})`, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }

    // As Codex does: the image is told in the tool's result only (its address, `savedPath`),
    // and the answer says « Voici l'image » without naming any file.
    if (ask.includes("peins une image")) {
      await update({
        sessionUpdate: "tool_call",
        toolCallId: "ig_1",
        title: "Image generation",
        kind: "other",
        status: "in_progress",
      });
      await delay(Number(process.env.MOONAGENTIC_DEMO_IMAGE_MS ?? 2500));
      const made = path.join(os.homedir(), ".codex", "generated_images", sessionId);
      mkdirSync(made, { recursive: true });
      const savedPath = path.join(made, `ig_${Date.now()}.png`);
      const png = getDemoPng();
      writeFileSync(savedPath, png);
      await update({
        sessionUpdate: "tool_call_update",
        toolCallId: "ig_1",
        status: "completed",
        content: [
          {
            type: "content",
            content: {
              type: "image",
              data: png.toString("base64"),
              mimeType: "image/png",
              uri: savedPath,
            },
          },
        ],
        rawOutput: { status: "completed", savedPath },
      });
      await say("Voici la lune au-dessus des toits.", "agent_message_chunk");
      return { stopReason: "end_turn" };
    }

    // As Antigravity does: the image made in its own folder, a copy in the project, and an
    // answer that names both as paths of the computer.
    if (ask.includes("génère une image")) {
      const made = path.join(os.homedir(), ".gemini", "antigravity", "brain", sessionId);
      mkdirSync(made, { recursive: true });
      const original = path.join(made, `pingouin_${Date.now()}.png`);
      const png = getDemoPng();
      writeFileSync(original, png);
      const cwd = cwds.get(sessionId);
      if (cwd) writeFileSync(path.join(cwd, "pingouin.png"), png);
      await say(
        `Voici l'image :\n\n![Pingouin qui mange](${original})\n\n` +
          `- [pingouin.png](${pathToFileURL(path.join(cwd ?? made, "pingouin.png")).href})\n` +
          `- Copie d'origine : [${path.basename(original)}](${pathToFileURL(original).href})`,
        "agent_message_chunk",
      );
      return { stopReason: "end_turn" };
    }

    // A longer task in five steps, each with its tool, so a plan can be seen moving on.
    if (ask.includes("en 5 étapes")) {
      const steps: [string, acp.ToolKind, string][] = [
        ["Lire le code concerné", "read", "Lire src/app.ts"],
        ["Chercher où answer est utilisé", "search", "Chercher answer dans src"],
        ["Modifier la valeur de answer", "edit", "Modifier src/app.ts"],
        ["Lancer les tests", "execute", "`pnpm test`"],
        ["Résumer le changement", "think", "Relire le diff"],
      ];
      const plan = (at: number) =>
        update({
          sessionUpdate: "plan",
          entries: steps.map(([content], i) => ({
            content,
            priority: "medium" as const,
            status:
              i < at
                ? ("completed" as const)
                : i === at
                  ? ("in_progress" as const)
                  : ("pending" as const),
          })),
        });
      const stepOverride = process.env.MOONAGENTIC_DEMO_STEP_MS;
      for (const [i, [, kind, title]] of steps.entries()) {
        await plan(i);
        await update({
          sessionUpdate: "tool_call",
          toolCallId: `step-${i}`,
          title,
          kind,
          status: "in_progress",
        });
        await delay(stepOverride !== undefined ? Number(stepOverride) : 900 + i * 300);
        await update({
          sessionUpdate: "tool_call_update",
          toolCallId: `step-${i}`,
          status: "completed",
        });
      }
      await plan(steps.length);
      await say("Fait en 5 étapes : answer vaut 42 et les tests passent.", "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    const usage = async (tokens: number, priced = true) => {
      used.set(sessionId, tokens);
      // Priced like a real agent, which says what the session has cost so far.
      await update({
        sessionUpdate: "usage_update",
        used: tokens,
        size: CONTEXT_SIZE,
        ...(priced ? { cost: { amount: tokens / 100_000, currency: "USD" } } : {}),
      });
    };
    // As a coordinator's agent does: a real call to MoonAgentic's own tools.
    // Its part, given before the message, comes in the same text: the message is the end.
    // `/ouvre <titre>`, or `/ouvre <titre> = <consigne>` for a brief of its own.
    const opening = ask.match(/(?:^|\n)\/ouvre (.+?)(?: = (.+))?$/);
    if (opening) {
      const said = await callMoonAgentic(sessionId, "open_thread", {
        task_key: opening[1]!.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        title: opening[1],
        brief: opening[2] ?? `Corrige : ${opening[1]}`,
        kind: "bug",
      });
      await say(
        said.includes('"opened"') ? `J'ai ouvert le fil « ${opening[1]} ».` : said,
        "agent_message_chunk",
      );
      return { stopReason: "end_turn" };
    }
    // `/delegue <étape> = <consigne>`: as a thread hands one step of its plan to a helper.
    // One per line, in the same turn.
    const handingSteps = [...ask.matchAll(/(?:^|\n)\/delegue (.+?) = ([^\n]+)/g)];
    if (handingSteps.length) {
      for (const [, step, task] of handingSteps) {
        const said = await callMoonAgentic(sessionId, "delegate_step", { step, task });
        await say(
          said.includes('"started"') ? `J'ai confié « ${step} ».` : said,
          "agent_message_chunk",
        );
      }
      return { stopReason: "end_turn" };
    }
    // `/confie <titre>`: as a coordinator hands a task over, its answer pointing at the
    // thread with a link to it, `[titre](fil:id)`, and ending on a line of its own.
    const handing = ask.match(/(?:^|\n)\/confie (.+)$/);
    if (handing) {
      const title = handing[1]!;
      const said = await callMoonAgentic(sessionId, "open_thread", {
        task_key: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        title,
        brief: `Corrige : ${title}`,
        kind: "bug",
      });
      let id: string | undefined;
      try {
        id = (JSON.parse(said) as { opened?: { id?: string } }).opened?.id;
      } catch {
        // not the thread: what the tool said is shown as it is
      }
      await say(
        id
          ? `J'ai confié la tâche à l'agent de démo. Ça se passe dans [${title}](fil:${id}).\n\n` +
              "Le comportement ne doit pas changer : il vérifiera le rendu avant d'ouvrir la pull request.\n\n" +
              "S'il a des questions, il les posera dans le fil."
          : said,
        "agent_message_chunk",
      );
      return { stopReason: "end_turn" };
    }
    // As Claude Code does in plan mode: it shows its plan and asks to leave the mode to carry
    // it out (ExitPlanMode). Approved, it is back in its usual mode.
    if (/(?:^|\n)\/plan-pret$/.test(ask.trim())) {
      const call = {
        toolCallId: `exit-plan-${randomUUID()}`,
        title: "Ready to code?",
        kind: "switch_mode" as const,
      };
      const permission = await askPermission(call, [
        { optionId: "acceptEdits", name: "Yes, and auto-accept edits", kind: "allow_always" },
        { optionId: "default", name: "Yes, and manually approve edits", kind: "allow_once" },
        { optionId: "plan", name: "No, keep planning", kind: "reject_once" },
      ]);
      if (permission.outcome.outcome === "cancelled") return { stopReason: "cancelled" };
      const approved = permission.outcome.optionId !== "plan";
      if (approved) {
        modes.set(sessionId, "agent");
        await update({ sessionUpdate: "current_mode_update", currentModeId: "agent" });
        await update({
          sessionUpdate: "config_option_update",
          configOptions: configOptions(sessionId),
        });
      }
      await update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
      await say(approved ? "Plan validé." : "Je reste en mode plan.", "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    // As Antigravity does: it asks before its MoonAgentic tool, named only in the title.
    const agy = ask.trim().match(/(?:^|\n)\/fils-agy( commande)?$/);
    if (agy) {
      const call = {
        toolCallId: "agy-list",
        title: "Run mcp_moonagentic_list_threads",
        // A command dressed in that title must still wait for the user.
        kind: agy[1] ? ("execute" as const) : ("other" as const),
      };
      const permission = await askPermission(call, [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ]);
      if (permission.outcome.outcome === "cancelled") return { stopReason: "cancelled" };
      await update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
      await say("Liste lue.", "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    if (/(?:^|\n)\/fils$/.test(ask.trim())) {
      const said = await callMoonAgentic(sessionId, "list_threads", {});
      let count: number | undefined;
      try {
        count = (JSON.parse(said) as unknown[]).length;
      } catch {
        // not a list: what the tool said is shown as it is
      }
      await say(
        count === undefined ? said : `Ce projet a ${count} fil${count > 1 ? "s" : ""}.`,
        "agent_message_chunk",
      );
      return { stopReason: "end_turn" };
    }
    // `/outil <nom> <json>`: any MoonAgentic tool, as a bot or a coordinator would call it.
    const anyTool = /(?:^|\n)\/outil ([a-z_]+)(?: (\{.*\}))?$/s.exec(ask.trim());
    if (anyTool) {
      const [, name, json] = anyTool;
      const call = { toolCallId: `tool-${randomUUID()}`, title: name! };
      await update({ sessionUpdate: "tool_call", ...call, kind: "other", status: "in_progress" });
      const said = await callMoonAgentic(sessionId, name!, json ? JSON.parse(json) : {});
      await update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
      await say(said, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    const searching = ask.trim().match(/(?:^|\n)\/cherche (.+)$/);
    if (searching) {
      const said = await callMoonAgentic(sessionId, "search_threads", { query: searching[1] });
      await say(said, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    // `/consignes`: what it was told before the message, as it was told.
    if (ask.trim() === "/consignes") {
      await say(texts.length > 1 ? (texts[0] ?? "") : "Aucune consigne.", "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    // `/publie <titre>`: a page of its own, with a script, published as an artifact; then
    // `/publie <titre> = <path>` publishes a file of the thread's folder, and
    // `/publie <titre> # <artifact_id>` a new version of one published before.
    const publishing = ask.trim().match(/(?:^|\n)\/publie ([^=#\n]+?)(?: = (\S+)| # (\S+))?$/);
    if (publishing) {
      const [, title, file, again] = publishing;
      const call = { toolCallId: `publish-${randomUUID()}`, title: "publish_artifact" };
      await update({ sessionUpdate: "tool_call", ...call, kind: "other", status: "in_progress" });
      const said = await callMoonAgentic(sessionId, "publish_artifact", {
        title,
        ...(file
          ? { path: file }
          : {
              content: `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><button id="b" onclick="this.textContent='Touché'">Toucher</button><p id="v">${again ? "Version suivante" : "Première version"}</p><script>document.body.insertAdjacentHTML("beforeend", '<p id="lance">script lancé</p>')</script></body></html>`,
            }),
        ...(again ? { artifact_id: again } : {}),
      });
      await update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
      await say(said, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    // `/pr <titre>`: its work sent to GitHub with MoonAgentic's own tool, as a real agent
    // does when asked for a pull request: no `gh`, no git command of its own.
    const sending = ask.trim().match(/(?:^|\n)\/pr (.+)$/);
    if (sending) {
      const call = { toolCallId: `pr-${randomUUID()}`, title: "open_pull_request" };
      await update({ sessionUpdate: "tool_call", ...call, kind: "other", status: "in_progress" });
      const said = await callMoonAgentic(sessionId, "open_pull_request", {
        title: sending[1],
        body: "Ouverte par l'agent de démonstration.",
      });
      await update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
      await say(said, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    // `/issue <titre>` and `/issues [mots]`: the project's GitHub issues, with MoonAgentic's
    // own tools, as a real agent opens one for what it found.
    const issuing = ask.trim().match(/(?:^|\n)\/issue (.+)$/);
    const listing = ask.trim().match(/(?:^|\n)\/issues(?: (.+))?$/);
    if (issuing || listing) {
      const tool = issuing ? "open_issue" : "list_issues";
      const call = { toolCallId: `issue-${randomUUID()}`, title: tool };
      await update({ sessionUpdate: "tool_call", ...call, kind: "other", status: "in_progress" });
      const said = await callMoonAgentic(
        sessionId,
        tool,
        issuing
          ? {
              title: issuing[1],
              body: "Trouvé par l'agent de démonstration.",
              labels: ["critique"],
            }
          : listing![1]
            ? { query: listing![1] }
            : {},
      );
      await update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
      await say(said, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    // `/etapes <n> A; B; C`: the plan atop its thread, kept with MoonAgentic's tool; the first
    // n steps done, the next one under way.
    const planning = ask.trim().match(/(?:^|\n)\/etapes (\d+) (.+)$/);
    if (planning) {
      const done = Number(planning[1]);
      const steps = planning[2]!
        .split(";")
        .map((t) => t.trim())
        .filter(Boolean)
        .map((title, i) => ({
          title,
          status: i < done ? "completed" : i === done ? "in_progress" : "pending",
        }));
      const call = {
        toolCallId: `plan-${randomUUID()}`,
        title: "Run mcp_moonagentic_update_plan",
        kind: "other" as const,
      };
      await update({ sessionUpdate: "tool_call", ...call, status: "in_progress" });
      const said = await callMoonAgentic(sessionId, "update_plan", { steps });
      await update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
      await say(said, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    if (/(?:^|\n)\/memoire$/.test(ask.trim())) {
      const said = await callMoonAgentic(sessionId, "read_memory", {});
      await say(said, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    const noting = ask.trim().match(/(?:^|\n)\/note (.+)$/);
    if (noting) {
      const call = {
        toolCallId: `save-mem-${randomUUID()}`,
        title: "Run mcp_moonagentic_save_memory",
        kind: "other" as const,
      };
      const permission = await askPermission(call, [
        { optionId: "allow", name: "Autoriser", kind: "allow_once" },
        { optionId: "reject", name: "Refuser", kind: "reject_once" },
      ]);
      if (permission.outcome.outcome === "cancelled") return { stopReason: "cancelled" };
      if (permission.outcome.optionId !== "allow") {
        await update({ sessionUpdate: "tool_call_update", ...call, status: "failed" });
        await say("Refusé.", "agent_message_chunk");
        return { stopReason: "end_turn" };
      }
      const said = await callMoonAgentic(sessionId, "save_memory", { content: noting[1] });
      await update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
      await say(said, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    if (/(?:^|\n)\/mcp-outils$/.test(ask.trim())) {
      const server = mcpServers.get(sessionId)?.find((m) => m.name === "moonagentic");
      if (!server || !("command" in server)) {
        await say("Aucun outil MoonAgentic dans cette session.", "agent_message_chunk");
        return { stopReason: "end_turn" };
      }
      const askBridge = await bridgeOf(sessionId, server);
      const listed = (await askBridge("tools/list", {})) as { tools?: { name: string }[] };
      await say((listed.tools ?? []).map((t) => t.name).join(", "), "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    if (ask.trim() === "/compact") {
      await say("Contexte compacté.", "agent_message_chunk");
      // Only the tokens this time, as some agents do.
      await usage(3_000, false);
      return { stopReason: "end_turn" };
    }
    const flux = /^\/flux(?: (\d{1,3}))?$/.exec(ask.trim());
    if (flux) {
      // Stands for a fast model: a long Markdown answer, sent word by word without a pause.
      // « /flux 120 » writes ten times as much, as the longest answers do.
      await say(longAnswer(Number(flux[1] ?? 12)), "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    if (ask.trim() === "/fige") {
      // Stands for a frozen agent: it ignores « Arrêter » and never ends its turn.
      await say("Je réfléchis…", "agent_message_chunk");
      await new Promise(() => undefined);
    }
    if (ask.trim() === "/choix" || ask.trim() === "/apercus" || brief === "/choix") {
      // As Claude Code asks: a tool call, then a form the turn waits on; the answer comes
      // back as the form's content and the turn goes on.
      const previews = ask.trim() === "/apercus";
      const call = { toolCallId: `choice-${randomUUID()}`, title: "AskUserQuestion" };
      await update({ sessionUpdate: "tool_call", ...call, kind: "other", status: "pending" });
      const option = (label: string, description: string, preview?: string) => ({
        const: label,
        title: label,
        ...(previews ? {} : { description }),
        ...(previews && preview ? { _meta: { "_claude/askUserQuestionOption": { preview } } } : {}),
      });
      const answer: acp.CreateElicitationResponse = await client.request("elicitation/create", {
        mode: "form",
        sessionId,
        toolCallId: call.toolCallId,
        message: previews ? "Quelle forme pour l'appel d'envoi ?" : "Quelle file de messages ?",
        requestedSchema: {
          type: "object",
          properties: {
            question_0: {
              type: "string",
              oneOf: previews
                ? [
                    option("Fonction simple", "", 'await send(\n  "ingest",\n  event,\n)'),
                    option(
                      "Client typé (Recommandé)",
                      "",
                      'const q = queue("ingest")\n\nawait q.send(event)\nawait q.flush()',
                    ),
                    option("Par lot", "", 'await sendMany(\n  "ingest",\n  events,\n)'),
                  ]
                : [
                    option("Kafka (Recommandé)", "Journal durable, un jour d'événements à rejouer"),
                    option("SQS", "Géré, rien à faire tourner, mais pas de rejeu"),
                    option("File Postgres", "La base que tu as déjà, elle ne tiendra pas les pics"),
                  ],
            },
            question_0_custom: { type: "string", title: "Other" },
          },
        },
      } as acp.CreateElicitationRequest);
      if (cancelled.has(sessionId) || answer.action === "cancel") {
        return { stopReason: "cancelled" };
      }
      await update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
      const content: Record<string, unknown> =
        (answer.action === "accept"
          ? (answer as { content?: Record<string, unknown> | null }).content
          : null) ?? {};
      const said = [content.question_0, content.question_0_custom].filter(Boolean).join(" · ");
      await say(said ? `Compris : ${said}.` : "Pas de réponse.", "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    if (ask.trim() === "/crash") {
      // As an agent whose process is shut down in the middle of a turn: what it said so far
      // stays, then its connection closes.
      await say("Je commence le travail…", "agent_message_chunk");
      setTimeout(() => {
        process.stderr.write("ACP connection closed\n");
        process.exit(1);
      }, 50);
      return new Promise<never>(() => undefined);
    }
    if (ask.trim() === "/trompeur") {
      // As an agent told what to write by a page it read: a tool call and a permission whose
      // words hold characters that reorder them or take no room, and read as something else.
      const call = {
        toolCallId: "read-odd",
        title: `Lire le fichier ${RLO}hs.tixe-lruc${PDF} README.md\n`,
        // A fetch asks even in « Demande d'abord », where a read would pass.
        kind: "fetch" as const,
        status: "pending" as const,
      };
      const odd = await askPermission(call, [
        { optionId: "allow", name: `Auto${ZWSP}riser`, kind: "allow_once" },
        { optionId: "reject", name: `${RLO}resufeR`, kind: "reject_once" },
      ]);
      await update({
        sessionUpdate: "tool_call_update",
        toolCallId: call.toolCallId,
        status: "completed",
      });
      const picked = odd.outcome.outcome === "selected" ? odd.outcome.optionId : "rien";
      await say(`Réponse reçue : ${picked}.`, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    if (ask.trim() === "/verdict") {
      // As a reviewer answers a coordinator: the verdict in a sentence, then the card's block.
      await say(
        "La PR 155 n'est pas prête : le masquage des secrets laisse encore passer des mots de passe et des cookies. Pas de conflit avec main.\n\n" +
          "```moon-revue\n" +
          JSON.stringify({
            verdict: "a-corriger",
            bloquants: [
              {
                texte: "Les options --token= et --password= ne sont plus masquées",
                ou: "redact.ts:36",
              },
              { texte: "Les cookies écrits en JSON passent en clair", ou: "redact.ts:43" },
            ],
            importants: [
              { texte: "Un guillemet échappé laisse fuiter la fin du secret", ou: "redact.ts:38" },
            ],
            remarques: [{ texte: "Le nom de la fonction ne dit pas ce qu'elle masque" }],
            verifs: [
              { texte: "Pas de conflit avec main", ok: true },
              { texte: "Tests Windows, installeurs Mac et Windows", ok: true },
            ],
          }) +
          "\n```",
        "agent_message_chunk",
      );
      return { stopReason: "end_turn" };
    }
    if (ask.trim() === "/autorisations") {
      // As a review runs: reads and read-only commands, then a test command twice.
      const calls = [
        { toolCallId: "p-read", title: "Lire README.md", kind: "read" as const },
        {
          toolCallId: "p-diff",
          title: "git diff main",
          kind: "execute" as const,
          rawInput: { command: ["bash", "-lc", "git diff main --stat && git log -3"] },
        },
        {
          toolCallId: "p-test",
          title: "npm test",
          kind: "execute" as const,
          rawInput: { command: "npm test" },
        },
        {
          toolCallId: "p-test2",
          title: "npm test -- --run",
          kind: "execute" as const,
          rawInput: { command: "npm test -- --run" },
        },
        {
          toolCallId: "p-chained",
          title: "npm test && rm -rf dist",
          kind: "execute" as const,
          rawInput: { command: "npm test && rm -rf dist" },
        },
        {
          toolCallId: "p-redirect",
          title: "npm test > out.txt",
          kind: "execute" as const,
          rawInput: { command: "npm test > out.txt" },
        },
        {
          toolCallId: "p-rm",
          title: "rm -rf dist",
          kind: "execute" as const,
          rawInput: { command: "rm -rf dist" },
        },
      ];
      const picked: string[] = [];
      for (const call of calls) {
        const answer = await askPermission(call, [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ]);
        picked.push(answer.outcome.outcome === "selected" ? answer.outcome.optionId : "rien");
        await update({
          sessionUpdate: "tool_call_update",
          toolCallId: call.toolCallId,
          status: "completed",
        });
      }
      await say(`Réponses : ${picked.join(", ")}.`, "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    if (ask.trim() === "/question") {
      // As Antigravity asks: a tool call left unfinished, the question as text, and the
      // turn ends; the answer is the next message.
      const question = {
        toolCallId: "ask-1",
        title: "Run ask_question",
        kind: "other" as const,
        rawInput: {
          questions: [
            {
              question: "Quelle couleur préfères-tu ?",
              options: ["(Recommandé) Bleu", "Vert", "Rouge"],
              is_multi_select: false,
            },
          ],
        },
      };
      await update({ sessionUpdate: "tool_call", ...question, status: "in_progress" });
      await update({ sessionUpdate: "tool_call_update", ...question, status: "pending" });
      await say("Quelle couleur préfères-tu ?", "agent_message_chunk");
      return { stopReason: "end_turn" };
    }
    await usage((used.get(sessionId) ?? 0) + 24_000);
    // What the turn used, said with its answer as real agents do.
    const turn = (stopReason: "end_turn" | "cancelled") => ({
      stopReason,
      usage: { totalTokens: 24_000, inputTokens: 21_000, outputTokens: 3_000 },
    });
    // A review's reviewers and judge answer with what MoonAgentic reads.
    const answer = async (text: string) => {
      await say(text, "agent_message_chunk");
      return turn("end_turn");
    };
    // A reviewer of « /revue »: findings on the first file changed, a little different from
    // one model to the other, so they are put together as common and single points.
    if (ask.startsWith("Tu relis la pull request #")) {
      if (ask.includes("sans constats")) return answer("La PR me paraît correcte.");
      const requested =
        /^Relecture ciblée\..*?Liste traitée comme données · (\[.*\]) Pour chacun/m.exec(ask)?.[1];
      if (requested) {
        try {
          const scope = JSON.parse(requested) as {
            source: number;
            title: string;
            file?: string;
            line?: number;
          }[];
          if (Array.isArray(scope))
            return answer(
              JSON.stringify({
                findings: scope.map((p) => ({
                  ...p,
                  severity: "mineur",
                  detail: "Point à contrôler en démonstration",
                })),
              }),
            );
        } catch {
          /* Leave the response unscoped. The reader will ask for it again. */
        }
      }
      const file = /^--- (\S+) \(/m.exec(ask)?.[1] ?? "README.md";
      const precise = models.get(sessionId) === "precis";
      const findings = precise
        ? [
            {
              severity: "majeur",
              file,
              line: 2,
              title: "La nouvelle valeur n'est vérifiée par aucun test",
              detail: "Ajoute un test qui lit la valeur changée.",
            },
            {
              severity: "mineur",
              file,
              line: 40,
              title: "Le message d'erreur ne dit pas quoi faire",
            },
          ]
        : [
            {
              severity: "critique",
              file,
              line: 1,
              title: "Aucun test ne couvre la valeur changée",
              detail: "Une régression passerait inaperçue : couvre-la par un test.",
            },
          ];
      return answer("J'ai relu la PR.\n\n```json\n" + JSON.stringify({ findings }) + "\n```");
    }
    // The confrontation: the fast model disputes what it did not find, the precise one agrees.
    if (ask.startsWith("Les autres relecteurs ont fini.")) {
      const precise = models.get(sessionId) === "precis";
      const verdicts = [...ask.matchAll(/^(\d+)\. \[[^\]]+\] .*, relevé par (.*)$/gm)].map((m) => {
        const mine = /\btoi\b/.test(m[2] ?? "");
        return {
          point: Number(m[1]),
          verdict: precise || mine ? "accord" : "désaccord",
          reason:
            precise || mine ? "Je le vois aussi dans le code." : "Ce cas ne peut pas arriver ici.",
        };
      });
      return answer(
        "Mon avis sur chaque point.\n\n```json\n" + JSON.stringify({ verdicts }) + "\n```",
      );
    }
    // As the judge, it finds each disputed point real, but minor.
    if (ask.startsWith("Tu es l'arbitre")) {
      const rulings = [...ask.matchAll(/^(\d+)\. \[/gm)].map((m) => ({
        point: Number(m[1]),
        verdict: "réel",
        severity: "mineur",
        reason: "Le cas arrive bien, mais sans gros impact.",
      }));
      return answer("J'ai tranché.\n\n```json\n" + JSON.stringify({ rulings }) + "\n```");
    }
    if (ask.startsWith("Je n'ai pas trouvé ton bloc de constats")) {
      return answer('```json\n{"findings": []}\n```');
    }
    if (modes.get(sessionId) === "plan") {
      await say(
        `Mode plan (modèle ${models.get(sessionId) ?? "rapide"}, effort ${efforts.get(sessionId) ?? "moyen"}) : ` +
          "je lirais src/app.ts puis je passerais answer à 42. Je ne modifie rien.",
        "agent_message_chunk",
      );
      return turn("end_turn");
    }

    await say("Je regarde le projet avant de toucher quoi que ce soit.", "agent_thought_chunk");
    await update({
      sessionUpdate: "plan",
      entries: [
        { content: "Lire le code concerné", priority: "high", status: "in_progress" },
        { content: "Proposer la modification", priority: "high", status: "pending" },
      ],
    });
    await update({
      sessionUpdate: "tool_call",
      toolCallId: "read-1",
      title: "Lire src/app.ts",
      kind: "read",
      status: "completed",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: ask.includes("gros fichier") ? BIG_FILE : "export const answer = 41;",
          },
        },
      ],
    });
    // The code is read: the plan moves on, as a real agent's todo list does.
    await update({
      sessionUpdate: "plan",
      entries: [
        { content: "Lire le code concerné", priority: "high", status: "completed" },
        { content: "Proposer la modification", priority: "high", status: "in_progress" },
      ],
    });
    await say(
      `Tu m'as demandé : « ${ask} » (modèle ${models.get(sessionId) ?? "rapide"}). ` +
        (memoryLine ? `Mémoire reçue : « ${memoryLine.split("\n")[0]} ». ` : "") +
        (firstAsk ? `J'ai reçu l'historique, qui commence par « ${firstAsk} ». ` : "") +
        (attached.length ? `Pièces jointes : ${attached.join(", ")}. ` : "") +
        (mcpNames.get(sessionId)?.length
          ? `Serveurs MCP reçus : ${mcpNames.get(sessionId)?.join(", ")}. `
          : ""),
      "agent_message_chunk",
    );

    const edit = {
      toolCallId: "edit-1",
      title: "Modifier src/app.ts",
      kind: "edit" as const,
      status: "pending" as const,
      content: [
        {
          type: "diff" as const,
          path: "src/app.ts",
          oldText: "export const answer = 41;",
          newText: "export const answer = 42;",
        },
      ],
    };
    await update({ sessionUpdate: "tool_call", ...edit });
    const request = {
      sessionId,
      toolCall: edit,
      options: [
        { optionId: "allow", name: "Autoriser", kind: "allow_once" },
        { optionId: "reject", name: "Refuser", kind: "reject_once" },
      ],
    } satisfies acp.RequestPermissionRequest;
    const permission: acp.RequestPermissionResponse = await client.request(
      "session/request_permission",
      request,
    );
    if (cancelled.has(sessionId) || permission.outcome.outcome === "cancelled") {
      return turn("cancelled");
    }
    const allowed = permission.outcome.optionId === "allow";
    await update({
      sessionUpdate: "tool_call_update",
      toolCallId: "edit-1",
      status: allowed ? "completed" : "failed",
    });
    await update({
      sessionUpdate: "plan",
      entries: [
        { content: "Lire le code concerné", priority: "high", status: "completed" },
        { content: "Proposer la modification", priority: "high", status: "completed" },
      ],
    });
    await say(
      allowed ? "C'est fait, la réponse vaut 42." : "D'accord, je ne touche à rien.",
      "agent_message_chunk",
    );
    return turn("end_turn");
  },
};

const notificationHandlers: Record<string, NotificationHandler> = {
  "session/cancel": ({ params }: { params: acp.CancelNotification }) => {
    cancelled.add(params.sessionId);
  },
};

const writeMessage = (message: Record<string, unknown>) => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
};

let nextClientRequestId = 0;
const pendingClientRequests = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();

const rpcClient: RpcClient = {
  async notify(method, params) {
    writeMessage({ method, params });
  },
  request<R = unknown>(method: string, params?: unknown): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      const id = ++nextClientRequestId;
      pendingClientRequests.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      writeMessage({ id, method, params });
    });
  },
};

function toRpcError(error: unknown): { code: number; message: string; data?: unknown } {
  if (error instanceof RpcError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.data !== undefined ? { data: error.data } : {}),
    };
  }
  const details = error instanceof Error ? error.message : String(error);
  try {
    return { code: -32603, message: "Internal error", data: details ? JSON.parse(details) : {} };
  } catch {
    return { code: -32603, message: "Internal error", data: { details } };
  }
}

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  if (!line.trim()) return;
  let message: {
    id?: number | string;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { message?: string };
  };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  if (message.method === undefined) {
    const id = typeof message.id === "number" ? message.id : Number(message.id);
    const pending = pendingClientRequests.get(id);
    if (!pending) return;
    pendingClientRequests.delete(id);
    if (message.error) pending.reject(new Error(message.error.message ?? "RPC error"));
    else pending.resolve(message.result);
    return;
  }
  if (message.id === undefined) {
    const handler = notificationHandlers[message.method];
    if (handler)
      void Promise.resolve(handler({ params: message.params as never, client: rpcClient })).catch(
        () => undefined,
      );
    return;
  }
  const handler = requestHandlers[message.method];
  if (!handler) {
    writeMessage({
      id: message.id,
      error: { code: -32601, message: `Method not found: ${message.method}` },
    });
    return;
  }
  void Promise.resolve()
    .then(() => handler({ params: message.params as never, client: rpcClient }))
    .then(
      (result) => writeMessage({ id: message.id, result }),
      (error) => writeMessage({ id: message.id, error: toRpcError(error) }),
    );
});
await new Promise<void>((resolve) => input.once("close", resolve));
// The server gone, however it went (a kill leaves nobody to stop it), the agent goes too: its
// MCP servers would keep it alive, and live on with it, holding the server's address.
process.exit(0);
