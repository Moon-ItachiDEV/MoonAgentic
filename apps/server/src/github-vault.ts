import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { GithubVault } from "@moonagentic/protocol";
import { findOnPath } from "./agents.ts";

/** Where MoonAgentic keeps its GitHub sign-in. Nothing here ever logs or returns it elsewhere. */
export interface TokenVault {
  readonly kind: GithubVault;
  read(): Promise<string | undefined>;
  write(token: string): Promise<void>;
  clear(): Promise<void>;
}

const VAULT_TIMEOUT_MS = 20_000;
/** Names the secret in the macOS keychain and the Linux secret service. */
const SERVICE = "MoonAgentic";
const ACCOUNT = "github";

/** Failure of an OS vault helper, keeping exit code, stderr and timeout flag for callers. */
export class VaultCommandError extends Error {
  readonly code: number | string | null;
  readonly stderr: string;
  readonly killed: boolean;
  constructor(
    message: string,
    details: { code: number | string | null; stderr: string; killed: boolean },
  ) {
    super(message);
    this.code = details.code;
    this.stderr = details.stderr;
    this.killed = details.killed;
  }
}

export type VaultPipe = (command: string, args: string[], input: string) => Promise<string>;

/** Runs a command with `input` on its standard input: secrets never go on a command line. */
function pipe(
  command: string,
  args: string[],
  input: string,
  maxBuffer = 1024 * 1024,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      { timeout: VAULT_TIMEOUT_MS, windowsHide: true, maxBuffer },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim().split("\n")[0] || error.message;
          const code =
            typeof error.code === "number" || typeof error.code === "string" ? error.code : null;
          reject(new VaultCommandError(detail, { code, stderr, killed: !!error.killed }));
        } else {
          resolve(stdout);
        }
      },
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

/** Writes a vault file atomically so a crash or reboot mid-write never truncates it. */
export function atomicWritePrivate(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, content, { mode: 0o600 });
    if (process.platform !== "win32") chmodSync(temp, 0o600);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** A file only its owner reads, in MoonAgentic's private data folder. */
export function fileVault(file: string): TokenVault {
  return {
    kind: "file",
    read: async () => {
      if (!existsSync(file)) return undefined;
      return readFileSync(file, "utf8").trim() || undefined;
    },
    write: async (token) => {
      atomicWritePrivate(file, token);
    },
    clear: async () => rmSync(file, { force: true }),
  };
}

/** PowerShell run without profile, with the script passed in a form no shell rereads. */
export function powershell(script: string, input: string, maxBuffer?: number): Promise<string> {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  // By its full path: a `powershell.exe` earlier on PATH would be handed the token.
  const exe = path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return pipe(
    exe,
    [
      "-NoProfile",
      "-NonInteractive",
      "-OutputFormat",
      "Text",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      encoded,
    ],
    input,
    maxBuffer,
  );
}

export const DPAPI =
  "Add-Type -AssemblyName System.Security;$e=[Text.Encoding]::UTF8.GetBytes('MoonAgentic');";

/**
 * Sealed with the user's Windows account (DPAPI): the file is useless to anyone else, even an
 * administrator copying it to another machine or account.
 */
export function windowsVault(file: string): TokenVault {
  return {
    kind: "windows",
    read: async () => {
      if (!existsSync(file)) return undefined;
      const sealed = readFileSync(file, "utf8").trim();
      if (!sealed) throw new Error("Le fichier chiffré de la connexion GitHub est vide.");
      const out = await powershell(
        `${DPAPI}$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());` +
          "[Console]::Out.Write([Text.Encoding]::UTF8.GetString(" +
          "[Security.Cryptography.ProtectedData]::Unprotect($b,$e,'CurrentUser')))",
        sealed,
      );
      // A sealed file that gives nothing back is unreadable, not « no sign-in »: counted as
      // none, it would read as signed out until the next start.
      if (!out.trim())
        throw new Error("Windows n'a rien rendu en déchiffrant la connexion GitHub.");
      return out.trim();
    },
    write: async (token) => {
      const sealed = await powershell(
        `${DPAPI}$t=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd().Trim());` +
          "[Console]::Out.Write([Convert]::ToBase64String(" +
          "[Security.Cryptography.ProtectedData]::Protect($t,$e,'CurrentUser')))",
        token,
      );
      if (!sealed.trim()) throw new Error("Windows n'a pas pu chiffrer la connexion GitHub.");
      atomicWritePrivate(file, sealed.trim());
    },
    clear: async () => rmSync(file, { force: true }),
  };
}

/** `security find-generic-password` exits 44 (errSecItemNotFound) only when no item exists. */
function isMacosNotFound(error: unknown): boolean {
  if (!(error instanceof VaultCommandError)) return false;
  return !error.killed && (error.code === 44 || /could not be found/i.test(error.stderr));
}

/** The macOS keychain, through `security`, fed on its standard input. */
export function macosVault(run: VaultPipe = pipe): TokenVault {
  return {
    kind: "macos",
    read: async () => {
      try {
        const out = await run(
          "security",
          ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"],
          "",
        );
        return out.trim() || undefined;
      } catch (error) {
        // Locked keychain, timeout or denied ACL must throw so currentToken() retries later
        // instead of caching « no sign-in » for the rest of the server's life.
        if (isMacosNotFound(error)) return undefined;
        throw error;
      }
    },
    write: async (token) => {
      // Bare tokens (`gho_…`) and `v1.<base64url>` bundles only use these safe ASCII characters:
      // nothing to quote or escape for `security -i`.
      if (!/^[A-Za-z0-9_.-]+$/.test(token)) throw new Error("Jeton GitHub inattendu.");
      await run(
        "security",
        ["-i"],
        `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w ${token}\n`,
      );
    },
    clear: async () => {
      try {
        await run("security", ["delete-generic-password", "-s", SERVICE, "-a", ACCOUNT], "");
      } catch (error) {
        // Nothing to delete is done; a locked keychain or a refusal leaves the token: said.
        if (!isMacosNotFound(error)) throw error;
      }
    },
  };
}

/** `secret-tool lookup` exits 1 with an empty stderr only when no matching secret exists. */
function isLinuxNotFound(error: unknown): boolean {
  if (!(error instanceof VaultCommandError)) return false;
  return !error.killed && error.code === 1 && error.stderr.trim() === "";
}

/** The Linux secret service (GNOME Keyring, KWallet), through `secret-tool`. */
export function linuxVault(secretTool: string, run: VaultPipe = pipe): TokenVault {
  const attrs = ["service", SERVICE.toLowerCase(), "account", ACCOUNT];
  return {
    kind: "linux",
    read: async () => {
      try {
        return (await run(secretTool, ["lookup", ...attrs], "")).trim() || undefined;
      } catch (error) {
        if (isLinuxNotFound(error)) return undefined;
        throw error;
      }
    },
    write: async (token) => {
      await run(secretTool, ["store", `--label=${SERVICE} GitHub`, ...attrs], token);
    },
    clear: async () => {
      try {
        await run(secretTool, ["clear", ...attrs], "");
      } catch (error) {
        // As for a read: only « nothing there » is no error; no D-Bus or a refusal is one.
        if (!isLinuxNotFound(error)) throw error;
      }
    },
  };
}

/**
 * The vault this system offers, with a file in the data folder as the last resort: a Linux
 * server without a desktop session has no secret service to talk to.
 */
export function systemVault(dataDir: string, platform = process.platform): TokenVault {
  const file = fileVault(path.join(dataDir, "github-token"));
  if (platform === "win32") return windowsVault(path.join(dataDir, "github-token.dpapi"));
  if (platform === "darwin") return macosVault();
  const secretTool = findOnPath("secret-tool");
  if (!secretTool || !process.env.DBUS_SESSION_BUS_ADDRESS) return file;
  const linux = linuxVault(secretTool);
  // When the secret service refuses to store it, the file keeps it, and says so.
  let kind: GithubVault = "linux";
  return {
    get kind() {
      return kind;
    },
    read: async () => {
      try {
        const fromKeyring = await linux.read();
        if (fromKeyring !== undefined) return fromKeyring;
      } catch (error) {
        // If a previous write fell back to the private file, still read it; otherwise let the
        // keyring error bubble up so the server retries instead of caching « not signed in ».
        const fromFile = await file.read();
        if (fromFile !== undefined) {
          kind = "file";
          return fromFile;
        }
        throw error;
      }
      const fromFile = await file.read();
      if (fromFile !== undefined) kind = "file";
      return fromFile;
    },
    write: async (token) => {
      try {
        await linux.write(token);
        kind = "linux";
        await file.clear();
      } catch {
        kind = "file";
        await file.write(token);
      }
    },
    clear: async () => {
      // Both are emptied, whichever refuses; a refusal is then said.
      const done = await Promise.allSettled([linux.clear(), file.clear()]);
      const refused = done.find((r) => r.status === "rejected");
      if (refused) throw refused.reason;
    },
  };
}
