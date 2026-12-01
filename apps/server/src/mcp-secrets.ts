import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { atomicWritePrivate, DPAPI, powershell } from "./github-vault.ts";
import type { McpServerRecord } from "./mcp.ts";

/** Secret values of one MCP server, keyed by environment variable or HTTP header name. */
export type McpServerSecrets = Record<string, string>;

/**
 * An empty set of secrets by name. Without a prototype: a variable or a header named
 * `__proto__`, which the app accepts, is then kept like any other name.
 */
const noSecrets = (): McpServerSecrets => Object.create(null) as McpServerSecrets;
/** All MCP secrets on disk, keyed by server id. */
type SecretMap = Record<string, McpServerSecrets>;

/**
 * Keeps MCP server secret values outside `state.sqlite`, so SQLite backups and migration copies
 * never duplicate API keys, bearer tokens, or database passwords. Reads are asynchronous and
 * fault-tolerant: a vault that cannot be decrypted (e.g. a DPAPI file copied from another PC)
 * surfaces its error in Connexions instead of blocking clients or crashing the server.
 */
export interface McpSecretStore {
  /** Loads secrets into memory once; captures read/decrypt errors instead of throwing. */
  load(): Promise<void>;
  /** Why reading the secret vault failed, if it did. */
  error(): string | undefined;
  /** Returns cached secret values for one server (empty if none or vault unreadable). */
  get(serverId: string): McpServerSecrets;
  /** Persists secret values for one server atomically. */
  set(serverId: string, secrets: McpServerSecrets): Promise<void>;
  /** Deletes secret values for one server. */
  delete(serverId: string): Promise<void>;
  /** Removes the vault file and resets any cached error (used when no MCP servers remain). */
  clear(): Promise<void>;
}

const MAX_SECRETS_BUFFER = 4 * 1024 * 1024;

function parseSecretMap(raw: string): SecretMap {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Le fichier des secrets MCP est corrompu.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Le fichier des secrets MCP a un format inattendu.");
  }
  const map: SecretMap = {};
  for (const [serverId, entry] of Object.entries(parsed as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const secrets = noSecrets();
    for (const [name, value] of Object.entries(entry as Record<string, unknown>)) {
      if (typeof value === "string") secrets[name] = value;
    }
    if (Object.keys(secrets).length) map[serverId] = secrets;
  }
  return map;
}

/** Keeps a vault that could not be read beside it, under a name of its own, for a later look. */
function setAside(file: string): void {
  if (!existsSync(file)) return;
  const aside = `${file}.illisible-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  renameSync(file, aside);
  console.error(`Secrets MCP illisibles gardés à part : ${aside}`);
}

/** In-memory MCP secret store, used with `:memory:` databases in tests. */
export function memoryMcpSecretStore(): McpSecretStore {
  const data = new Map<string, McpServerSecrets>();
  return {
    load: async () => undefined,
    error: () => undefined,
    get: (serverId) => ({ ...data.get(serverId) }),
    set: async (serverId, secrets) => {
      if (Object.keys(secrets).length) data.set(serverId, { ...secrets });
      else data.delete(serverId);
    },
    delete: async (serverId) => {
      data.delete(serverId);
    },
    clear: async () => {
      data.clear();
    },
  };
}

function cachedStore(io: {
  read(): Promise<SecretMap>;
  write(map: SecretMap): Promise<void>;
  clear(): Promise<void>;
  /** Moves the file that could not be read out of the way, kept beside it, never written over. */
  setAside(): Promise<void>;
  readErrorMessage: (cause: string) => string;
}): McpSecretStore {
  let cache: SecretMap = {};
  let loaded = false;
  // The last read failed: the file may hold secrets the cache does not.
  let unreadable = false;
  let loading: Promise<void> | undefined;
  let lastError: string | undefined;
  let writes: Promise<void> = Promise.resolve();

  const load = async (): Promise<void> => {
    if (loaded) return;
    loading ??= io
      .read()
      .then(
        (map) => {
          cache = map;
          lastError = undefined;
          unreadable = false;
          loaded = true;
        },
        (error: unknown) => {
          const detail = error instanceof Error ? error.message : String(error);
          lastError = io.readErrorMessage(detail);
          console.error("Secrets MCP illisibles :", error);
          cache = {};
          unreadable = true;
          loaded = true;
        },
      )
      .finally(() => {
        loading = undefined;
      });
    return loading;
  };

  /**
   * Before a write: a vault that could not be read is read again (a helper slow at start, a
   * file being restored), so that what it holds is written back with the change. Still
   * unreadable, it is set aside, whole, rather than written over by the cache's nothing.
   * True when the vault can be written.
   */
  const loadForWrite = async (): Promise<boolean> => {
    await load();
    if (!unreadable) return true;
    loaded = false;
    await load();
    return !unreadable;
  };

  const enqueue = (work: () => Promise<void>): Promise<void> => {
    const run = writes.then(work, work);
    writes = run.catch(() => undefined);
    return run;
  };

  const persist = async (next: SecretMap): Promise<void> => {
    if (Object.keys(next).length === 0) await io.clear();
    else await io.write(next);
    cache = next;
    lastError = undefined;
    unreadable = false;
    loaded = true;
  };

  return {
    load,
    error: () => lastError,
    get: (serverId) => ({ ...cache[serverId] }),
    set: (serverId, secrets) =>
      enqueue(async () => {
        if (!(await loadForWrite())) {
          // Nothing to keep of it here: no write is needed, and the file stays as it is.
          if (Object.keys(secrets).length === 0) return;
          const said = lastError;
          await io.setAside();
          await persist({ [serverId]: { ...secrets } });
          // The other servers' secrets are still not here: that stays said.
          lastError = said;
          return;
        }
        if (Object.keys(secrets).length === 0 && !Object.hasOwn(cache, serverId)) return;
        const next: SecretMap = { ...cache };
        if (Object.keys(secrets).length) next[serverId] = { ...secrets };
        else delete next[serverId];
        await persist(next);
      }),
    delete: (serverId) =>
      enqueue(async () => {
        // Unreadable, the vault keeps that server's entry: it is unused, and nothing is lost.
        if (!(await loadForWrite())) return;
        if (!Object.hasOwn(cache, serverId)) return;
        const next: SecretMap = { ...cache };
        delete next[serverId];
        await persist(next);
      }),
    clear: () =>
      enqueue(async () => {
        await load();
        await persist({});
      }),
  };
}

/** Keeps MCP secrets in a `0o600` JSON file outside `state.sqlite` and its backups. */
export function fileMcpSecretStore(file: string): McpSecretStore {
  return cachedStore({
    read: async () => (existsSync(file) ? parseSecretMap(readFileSync(file, "utf8")) : {}),
    write: async (map) => atomicWritePrivate(file, JSON.stringify(map)),
    clear: async () => rmSync(file, { force: true }),
    setAside: async () => setAside(file),
    readErrorMessage: (detail) =>
      `Impossible de lire les secrets MCP : ${detail}. Supprime et recrée les serveurs MCP concernés.`,
  });
}

/**
 * Keeps MCP secrets sealed with the user's Windows account (DPAPI), asynchronously like
 * `github-vault.ts`. Base64 on stdin/stdout keeps arbitrary UTF-8 values lossless across
 * Windows PowerShell codepages.
 */
export function windowsMcpSecretStore(file: string): McpSecretStore {
  return cachedStore({
    read: async () => {
      if (!existsSync(file)) return {};
      const sealed = readFileSync(file, "utf8").trim();
      if (!sealed) return {};
      const rawBase64 = (
        await powershell(
          `${DPAPI}$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());` +
            "[Console]::Out.Write([Convert]::ToBase64String(" +
            "[Security.Cryptography.ProtectedData]::Unprotect($b,$e,'CurrentUser')))",
          sealed,
          MAX_SECRETS_BUFFER,
        )
      ).trim();
      if (!rawBase64) return {};
      return parseSecretMap(Buffer.from(rawBase64, "base64").toString("utf8"));
    },
    write: async (map) => {
      const encoded = Buffer.from(JSON.stringify(map), "utf8").toString("base64");
      const sealed = (
        await powershell(
          `${DPAPI}$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());` +
            "[Console]::Out.Write([Convert]::ToBase64String(" +
            "[Security.Cryptography.ProtectedData]::Protect($b,$e,'CurrentUser')))",
          encoded,
          MAX_SECRETS_BUFFER,
        )
      ).trim();
      if (!sealed) throw new Error("Windows n'a pas pu chiffrer les secrets MCP.");
      atomicWritePrivate(file, sealed);
    },
    clear: async () => rmSync(file, { force: true }),
    setAside: async () => setAside(file),
    readErrorMessage: (detail) =>
      `Impossible de déchiffrer les secrets MCP sur ce compte Windows (${detail}). Si le dossier .moonagentic vient d'une autre machine, recrée les serveurs MCP concernés.`,
  });
}

/** The default MCP secret store beside `storeFile`, or in memory for `:memory:` stores. */
export function defaultMcpSecretStore(
  storeFile: string,
  platform: NodeJS.Platform = process.platform,
): McpSecretStore {
  if (!storeFile || storeFile === ":memory:") return memoryMcpSecretStore();
  const dir = path.dirname(storeFile);
  if (platform === "win32") return windowsMcpSecretStore(path.join(dir, "mcp-secrets.dpapi"));
  return fileMcpSecretStore(path.join(dir, "mcp-secrets.json"));
}

/** Extracts non-empty secret values from one MCP server record. */
export function extractMcpSecrets(server: McpServerRecord): McpServerSecrets {
  const entries =
    server.transport.type === "stdio" ? server.transport.env : server.transport.headers;
  const secrets = noSecrets();
  for (const entry of entries) {
    if (entry.value) secrets[entry.name] = entry.value;
  }
  return secrets;
}

const mapTransportEntries = (
  server: McpServerRecord,
  map: (entry: { name: string; value: string }) => { name: string; value: string },
): McpServerRecord => ({
  ...server,
  transport:
    server.transport.type === "stdio"
      ? { ...server.transport, env: server.transport.env.map(map) }
      : { ...server.transport, headers: server.transport.headers.map(map) },
});

/** Strips secret values from a server record before writing it to `state.sqlite`. */
export const stripMcpSecrets = (server: McpServerRecord): McpServerRecord =>
  mapTransportEntries(server, ({ name }) => ({ name, value: "" }));

/** Restores secret values from `secrets` onto a stripped MCP server record. */
export const hydrateMcpSecrets = (
  server: McpServerRecord,
  secrets: McpServerSecrets,
): McpServerRecord =>
  mapTransportEntries(server, ({ name, value }) => ({
    name,
    value: Object.hasOwn(secrets, name) ? secrets[name]! : value,
  }));
