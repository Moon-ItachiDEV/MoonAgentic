// Looks for a newer MoonAgentic among the versions published on GitHub, and on Windows
// downloads its installer in the background, checked against the release's SHA256SUMS.txt
// (and its Ed25519 signature when a release signing public key is pinned).
// Nothing is installed from here unless the server asks, once the user said so.
import { createHash, createPublicKey, verify } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";

export const REPO = "Moon-ItachiDEV/MoonAgentic";
const LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
/** Where a release's files are downloaded from, and nowhere else. */
const DOWNLOADS = `https://github.com/${REPO}/releases/download/`;
const SUMS = "SHA256SUMS.txt";
export const SUMS_SIGNATURE = "SHA256SUMS.txt.sig";
const MAX_SUMS_BYTES = 64 * 1024;
const MAX_SIG_BYTES = 4 * 1024;
/**
 * Pinned Ed25519 SPKI public key (PEM) for verifying `SHA256SUMS.txt.sig` published by CI.
 *
 * Activation (two steps, without needing a paid Authenticode certificate):
 * 1. Generate an Ed25519 keypair:
 *    `node -e "const c=require('node:crypto');const k=c.generateKeyPairSync('ed25519');console.log(k.privateKey.export({type:'pkcs8',format:'pem'}));console.log(k.publicKey.export({type:'spki',format:'pem'}))"`
 * 2. Store the PKCS#8 private key in GitHub Actions secret `RELEASE_SIGNING_KEY`, then paste
 *    the matching SPKI public key PEM below. Once set, unsigned or tampered manifests are refused.
 */
export const RELEASE_SIGNING_PUBLIC_KEY_PEM: string | undefined = undefined;
/** An installer larger than this is not one of ours. */
export const MAX_INSTALLER_BYTES = 1024 ** 3;
const MAX_NOTES = 20;
const ASK_TIMEOUT_MS = 30_000;
/** A download that stalls this long gives up, to be tried again at the next look. */
const STALL_MS = 60_000;
/** Retry interval while a newly published Windows release is still missing its .exe or sums. */
export const INCOMPLETE_RETRY_MS = 3 * 60_000;
/**
 * How many intervals each quick retry waits: every 3 minutes while CI usually builds, then
 * further apart, over an hour in all. A Mac runner that waits its turn holds the Windows
 * installer back well past the build itself (15 minutes for v0.1.6).
 */
export const INCOMPLETE_RETRY_STEPS = [1, 1, 1, 1, 1, 1, 2, 2, 3, 3, 5];

export interface UpdateNote {
  title: string;
  number?: number;
}

/** What the shell reports of its look for a newer version; see `AppUpdate` on the server. */
export interface ShellUpdate {
  state: "none" | "checking" | "downloading" | "ready" | "available" | "failed";
  checkedAt?: number;
  version?: string;
  size?: number;
  progress?: number;
  notes?: UpdateNote[];
  url?: string;
  error?: string;
}

interface Asset {
  name: string;
  url: string;
  size: number;
}

export interface Release {
  version: string;
  page: string;
  notes: UpdateNote[];
  assets: Asset[];
}

/** `v0.1.5` or `0.1.5` as numbers; undefined for anything else. */
export function parseVersion(text: string): [number, number, number] | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** True when `candidate` comes after `current`. */
export function isNewer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  return false;
}

/**
 * The pull requests a release's notes list, as GitHub writes them
 * (`* Title by @someone in https://github.com/…/pull/130`); other list lines as they are.
 */
export function parseNotes(body: string): UpdateNote[] {
  const notes: UpdateNote[] = [];
  for (const line of body.split(/\r?\n/)) {
    const item = /^\s*[*-]\s+(.+?)\s*$/.exec(line)?.[1];
    if (!item || item.startsWith("**Full Changelog**")) continue;
    const pr = /^(.+?)\s+by\s+@\S+\s+in\s+https:\/\/github\.com\/\S+\/pull\/(\d+)$/.exec(item);
    const title = (pr ? pr[1]! : item).slice(0, 300);
    notes.push(pr ? { title, number: Number(pr[2]) } : { title });
    if (notes.length >= MAX_NOTES) break;
  }
  return notes;
}

/** An address as `fetch` resolves it, or undefined when it is none. */
function resolved(url: string): string | undefined {
  try {
    return new URL(url).href;
  } catch {
    return undefined;
  }
}

/** The release GitHub describes, keeping only files downloaded from its own address. */
export function readRelease(json: unknown): Release | undefined {
  if (!json || typeof json !== "object") return undefined;
  const r = json as Record<string, unknown>;
  if (r.draft === true || r.prerelease === true) return undefined;
  const tag = typeof r.tag_name === "string" ? r.tag_name : "";
  const version = parseVersion(tag)?.join(".");
  if (!version) return undefined;
  const page =
    typeof r.html_url === "string" && r.html_url.startsWith(`https://github.com/${REPO}/`)
      ? r.html_url
      : `https://github.com/${REPO}/releases`;
  const assets: Asset[] = [];
  for (const a of Array.isArray(r.assets) ? r.assets : []) {
    const { name, browser_download_url: given, size } = (a ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || !/^[\w.-]+$/.test(name)) continue;
    // The address as `fetch` reads it: `..`, `%2e%2e` and `\` may lead out of the downloads.
    const url = typeof given === "string" ? resolved(given) : undefined;
    if (!url?.startsWith(DOWNLOADS)) continue;
    if (typeof size !== "number" || size < 0) continue;
    assets.push({ name, url, size });
  }
  return { version, page, notes: parseNotes(typeof r.body === "string" ? r.body : ""), assets };
}

/** The installer of a release for this computer: Windows only, the others update by hand. */
export const installerOf = (release: Release, platform: NodeJS.Platform) =>
  platform === "win32"
    ? release.assets.find((a) => a.name.endsWith("-windows-x64.exe"))
    : undefined;

/** The SHA-256 a `sha256sum` listing gives a file, in lower case. */
export function sumFor(sums: string, name: string): string | undefined {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m && m[2] === name) return m[1]!.toLowerCase();
  }
  return undefined;
}

/** Every SHA-256 a listing gives for that name, whatever its case: Windows' volumes ignore it. */
function sumsForAnyCase(sums: string, name: string): string[] {
  const wanted = name.toLowerCase();
  return sums.split(/\r?\n/).flatMap((line) => {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    return m && m[2]!.toLowerCase() === wanted ? [m[1]!.toLowerCase()] : [];
  });
}

/** Whether two paths name one file: on a volume that ignores case, two names can. */
function sameFile(a: string, b: string): boolean {
  try {
    const x = statSync(a, { bigint: true });
    const y = statSync(b, { bigint: true });
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false;
  }
}

/**
 * What the installer is started with: silent (no wizard on a computer nobody looks at), in
 * the folder MoonAgentic is installed in, then MoonAgentic started again. `/D=` comes last
 * and unquoted, as NSIS wants it.
 */
export const installerArgs = (installDir: string) => [
  "--updated",
  "/S",
  "--force-run",
  `/D=${installDir}`,
];

/**
 * How the installer is spawned on Windows. Node would put `/D=` between quotes when the
 * folder holds a space (« C:\Users\Prénom Nom\… »), and NSIS then ignores it: the command
 * line is written as is. Only the installer's own path is quoted, so the installer still
 * finds where its arguments start.
 */
export function installerSpawn(installer: string, installDir: string) {
  return {
    file: installer,
    args: installerArgs(installDir),
    options: {
      argv0: `"${installer}"`,
      windowsVerbatimArguments: true,
      detached: true,
      stdio: "ignore" as const,
    },
  };
}

/**
 * Verifies a base64-encoded Ed25519 detached signature over the exact bytes of `SHA256SUMS.txt`
 * against a pinned SPKI PEM public key. Rejects non-Ed25519 keys, malformed base64, and wrong
 * signature lengths.
 */
export function verifySumsSignature(
  sumsBytes: Buffer | Uint8Array | string,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  const trimmed = signatureBase64.trim();
  if (!/^[A-Za-z0-9+/]{86}={0,2}$/.test(trimmed)) return false;
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") return false;
    const sig = Buffer.from(trimmed, "base64");
    if (sig.length !== 64) return false;
    const data = typeof sumsBytes === "string" ? Buffer.from(sumsBytes, "utf8") : sumsBytes;
    return verify(null, data, key, sig);
  } catch {
    return false;
  }
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export interface UpdaterOptions {
  current: string;
  platform: NodeJS.Platform;
  /** Where installers are downloaded; only the latest one stays. */
  dir: string;
  onState: (state: ShellUpdate) => void;
  fetch?: typeof fetch;
  now?: () => number;
  /**
   * Ed25519 SPKI public key PEM used to verify `SHA256SUMS.txt.sig`. Defaults to
   * {@link RELEASE_SIGNING_PUBLIC_KEY_PEM}; pass `null` to disable signature verification.
   */
  publicKey?: string | null;
  /**
   * The interval quick retries are counted in while a Windows release is missing its .exe or
   * SHA256SUMS.txt (see INCOMPLETE_RETRY_STEPS); 0 disables them.
   */
  incompleteRetryMs?: number;
}

const describe = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 300);

export class Updater {
  private readonly options: UpdaterOptions;
  private readonly fetch: typeof fetch;
  private readonly publicKey: string | undefined;
  private current: ShellUpdate = { state: "none" };
  private running: Promise<void> | undefined;
  /** The installer downloaded and checked, for the version it is ready with. */
  private file: string | undefined;
  /** Verified SHA-256 hex of `this.file`, used to re-verify on disk before `spawn()`. */
  private expectedSha256: string | undefined;
  /** The installer being started: it stays on disk whatever a look finds meanwhile. */
  private held: string | undefined;
  /** Verified SHA-256 hex paired with `this.held`, independent of later background downloads. */
  private heldSha256: string | undefined;
  private retryVersion: string | undefined;
  private retryCount = 0;
  private retryTimer: NodeJS.Timeout | undefined;

  constructor(options: UpdaterOptions) {
    this.options = options;
    this.fetch = options.fetch ?? fetch;
    this.publicKey =
      options.publicKey === undefined
        ? RELEASE_SIGNING_PUBLIC_KEY_PEM
        : (options.publicKey ?? undefined);
  }

  get state(): ShellUpdate {
    return this.current;
  }

  /** The installer ready to run, when there is one. */
  get installer(): string | undefined {
    return this.current.state === "ready" ? this.file : undefined;
  }

  /** Looks once; a look under way is not started again. */
  check(): Promise<void> {
    this.running ??= this.look().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Stops any pending retry timer. */
  close(): void {
    this.clearRetry();
  }

  /**
   * The installer ready to run, taken to be started now. The server is stopped first, which
   * takes a while: a look that ends meanwhile with a newer version leaves this one on disk.
   */
  hold(): string | undefined {
    this.held = this.installer;
    this.heldSha256 = this.held ? this.expectedSha256 : undefined;
    return this.held;
  }

  /**
   * Re-verifies the SHA-256 of the held installer on disk immediately before `spawn()`,
   * defending against disk corruption or TOCTOU tampering after download.
   */
  async verifyHeld(): Promise<
    { ok: true; file: string; sha256: string } | { ok: false; reason: string }
  > {
    const file = this.held;
    const expected = this.heldSha256;
    if (!file || !expected) {
      return { ok: false, reason: "Aucun installeur vérifié n'est prêt à être lancé." };
    }
    let actual: string;
    try {
      actual = await sha256Of(file);
    } catch {
      return {
        ok: false,
        reason: "L'installeur téléchargé est introuvable ou illisible avant le lancement.",
      };
    }
    if (actual !== expected) {
      try {
        rmSync(file, { force: true });
      } catch {
        // ignore cleanup error
      }
      if (this.file === file) {
        this.file = undefined;
        this.expectedSha256 = undefined;
      }
      return {
        ok: false,
        reason:
          "L'empreinte de l'installeur a changé sur le disque : le lancement est annulé par sécurité.",
      };
    }
    return { ok: true, file, sha256: actual };
  }

  /** Says why installing could not go on, keeping what was found. */
  fail(error: string): void {
    this.held = undefined;
    this.heldSha256 = undefined;
    this.set({ ...this.current, state: "failed", error });
  }

  private set(state: ShellUpdate): void {
    this.current = state;
    this.options.onState(state);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private clearRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retryVersion = undefined;
    this.retryCount = 0;
  }

  /**
   * Schedules a bounded short retry when a Windows release is published before CI has finished
   * uploading both the .exe installer and SHA256SUMS.txt, avoiding a 6-hour wait.
   */
  private scheduleIncompleteRetry(version: string): void {
    const every = this.options.incompleteRetryMs ?? INCOMPLETE_RETRY_MS;
    if (every <= 0) return;
    if (this.retryVersion !== version) {
      this.retryVersion = version;
      this.retryCount = 0;
    }
    const steps = INCOMPLETE_RETRY_STEPS[this.retryCount];
    if (steps === undefined) return;
    const delay = every * steps;
    this.retryCount += 1;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.check();
    }, delay);
    this.retryTimer.unref();
  }

  private async ask(url: string): Promise<Response> {
    const res = await this.fetch(url, {
      headers: { accept: "application/vnd.github+json", "user-agent": "MoonAgentic" },
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    return res;
  }

  private async look(): Promise<void> {
    const was = this.current;
    // A version ready stays ready while the next look goes on: it can be installed meanwhile.
    const ready = was.state === "ready";
    if (!ready) this.set({ ...was, state: "checking" });
    let release: Release | undefined;
    try {
      const res = await this.ask(LATEST);
      // No release published yet.
      if (res.status === 404) {
        this.clearRetry();
        return this.set({ state: "none", checkedAt: this.now() });
      }
      if (!res.ok) throw new Error(`GitHub a répondu ${res.status}.`);
      release = readRelease(await res.json());
      if (!release) throw new Error("La dernière version publiée n'est pas lisible.");
    } catch (error) {
      // GitHub not reached while a release was awaited: the quick retries go on, they do not
      // end on one network cut.
      if (this.retryVersion) this.scheduleIncompleteRetry(this.retryVersion);
      if (ready) return this.set({ ...was, checkedAt: this.now() });
      return this.set({ ...was, state: "failed", checkedAt: this.now(), error: describe(error) });
    }
    if (!isNewer(release.version, this.options.current)) {
      this.clearRetry();
      this.clean();
      return this.set({ state: "none", checkedAt: this.now() });
    }
    const found: ShellUpdate = {
      state: "available",
      checkedAt: this.now(),
      version: release.version,
      notes: release.notes,
      url: release.page,
    };
    // macOS: an unsigned app cannot replace itself. The page to download it from is given.
    if (this.options.platform !== "win32") {
      this.clearRetry();
      return this.set(found);
    }
    const installer = installerOf(release, this.options.platform);
    // A release published from GitHub while CI is still building the Windows installer has no
    // .exe yet: wait for it rather than showing a broken « ready » card or burning the notice.
    if (!installer) {
      this.scheduleIncompleteRetry(release.version);
      if (ready) return this.set({ ...was, checkedAt: this.now() });
      return this.set({ state: "none", checkedAt: this.now() });
    }
    try {
      await this.download(release, installer, found, ready);
      this.clearRetry();
    } catch (error) {
      // `gh release upload` uploads files in parallel: the .exe can briefly appear before
      // SHA256SUMS.txt or SHA256SUMS.txt.sig. Retry shortly and never clobber a ready installer.
      const missingSums = !release.assets.some((a) => a.name === SUMS);
      const missingSig = !!this.publicKey && !release.assets.some((a) => a.name === SUMS_SIGNATURE);
      if (missingSums || missingSig) {
        this.scheduleIncompleteRetry(release.version);
      }
      if (ready && this.file && existsSync(this.file)) {
        return this.set({ ...was, checkedAt: this.now() });
      }
      this.set({ ...found, state: "failed", size: installer.size, error: describe(error) });
    }
  }

  private async download(
    release: Release,
    installer: Asset,
    found: ShellUpdate,
    keepReady: boolean,
  ) {
    if (installer.size > MAX_INSTALLER_BYTES) throw new Error("L'installeur publié est trop gros.");
    const sums = release.assets.find((a) => a.name === SUMS);
    if (!sums) throw new Error(`La version ${release.version} n'a pas d'empreinte publiée.`);
    const sumsRes = await this.ask(sums.url);
    if (!sumsRes.ok) throw new Error(`Empreintes introuvables (${sumsRes.status}).`);
    const rawSums = Buffer.from(await sumsRes.arrayBuffer());
    if (rawSums.length > MAX_SUMS_BYTES) {
      throw new Error("La liste d'empreintes publiée est trop grosse.");
    }
    if (this.publicKey) {
      const sigAsset = release.assets.find((a) => a.name === SUMS_SIGNATURE);
      if (!sigAsset) throw new Error(`La version ${release.version} n'a pas de signature publiée.`);
      const sigRes = await this.ask(sigAsset.url);
      if (!sigRes.ok) throw new Error(`Signature des empreintes introuvable (${sigRes.status}).`);
      const rawSig = Buffer.from(await sigRes.arrayBuffer());
      if (rawSig.length > MAX_SIG_BYTES) {
        throw new Error("La signature des empreintes est trop grosse.");
      }
      if (!verifySumsSignature(rawSums, rawSig.toString("utf8"), this.publicKey)) {
        throw new Error("La signature des empreintes est invalide : la mise à jour est refusée.");
      }
    }
    const listing = rawSums.toString("utf8");
    const expected = sumFor(listing, installer.name);
    if (!expected) throw new Error(`Aucune empreinte pour ${installer.name}.`);
    const { dir } = this.options;
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, installer.name);
    const base = { ...found, size: installer.size };
    // The installer ready is replaced by what the release publishes now (a build withdrawn and
    // made again): it is not run any more, even if this download fails.
    const keep = keepReady && !(await this.replaced(file, listing));
    // Already downloaded at an earlier look: checked again rather than fetched again.
    if (
      await sha256Of(file).then(
        (h) => h === expected,
        () => false,
      )
    ) {
      this.file = file;
      this.expectedSha256 = expected;
      this.clean(installer.name);
      return this.set({ ...base, state: "ready" });
    }
    if (!keep) {
      this.clean();
      this.set({ ...base, state: "downloading", progress: 0 });
    }
    const partial = `${file}.part`;
    const controller = new AbortController();
    let stall = setTimeout(() => controller.abort(), STALL_MS);
    try {
      const res = await this.fetch(installer.url, {
        headers: { "user-agent": "MoonAgentic" },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`Téléchargement refusé (${res.status}).`);
      const hash = createHash("sha256");
      const out = createWriteStream(partial);
      // A disk full, or a file that cannot be opened (an antivirus holding it): the stream
      // says so as an event, which nothing heard. It took the app down, or the download
      // waited for ever for room to write.
      let broken: Error | undefined;
      const unwritable = (error: Error) =>
        new Error(`Écriture de l'installeur impossible : ${error.message}`);
      out.on("error", (error) => {
        broken ??= unwritable(error);
        controller.abort();
      });
      const room = () =>
        new Promise<void>((resolve) => {
          if (broken) return resolve();
          const done = () => {
            out.off("drain", done);
            out.off("error", done);
            resolve();
          };
          out.once("drain", done);
          out.once("error", done);
        });
      let got = 0;
      let shown = 0;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          if (broken) throw broken;
          clearTimeout(stall);
          stall = setTimeout(() => controller.abort(), STALL_MS);
          got += chunk.length;
          if (got > installer.size) throw new Error("L'installeur reçu est plus gros que prévu.");
          hash.update(chunk);
          if (!out.write(chunk)) await room();
          if (broken) throw broken;
          const progress = installer.size ? got / installer.size : 0;
          if (!keep && progress - shown >= 0.02) {
            shown = progress;
            this.set({ ...base, state: "downloading", progress });
          }
        }
      } catch (error) {
        // The download stopped because the disk did: that is the reason to show.
        throw broken ?? error;
      } finally {
        if (broken) out.destroy();
        else
          await new Promise<void>((resolve, reject) =>
            // The last writes are made here: a disk found full only now is said the same way.
            out.end((error?: Error | null) =>
              error ? reject(broken ?? unwritable(error)) : resolve(),
            ),
          );
      }
      if (broken) throw broken;
      if (got !== installer.size) throw new Error("Le téléchargement s'est arrêté avant la fin.");
      if (hash.digest("hex") !== expected) {
        throw new Error("L'empreinte de l'installeur ne correspond pas : il n'est pas gardé.");
      }
      renameSync(partial, file);
    } catch (error) {
      try {
        rmSync(partial, { force: true });
      } catch {
        // Something else than a file in its place: left as it is, the error says why.
      }
      throw error;
    } finally {
      clearTimeout(stall);
    }
    this.file = file;
    this.expectedSha256 = expected;
    this.clean(installer.name);
    this.set({ ...base, state: "ready" });
  }

  /**
   * Whether the installer ready is replaced by what the release publishes now: `file` itself,
   * under the same name or another case of it (one file on Windows' volumes), or another
   * fingerprint the release gives for its name, whatever the case.
   */
  private async replaced(file: string, listing: string): Promise<boolean> {
    const ready = this.file;
    if (!ready) return false;
    if (ready === file || sameFile(ready, file)) return true;
    const published = sumsForAnyCase(listing, path.basename(ready));
    if (!published.length) return false;
    const own = await sha256Of(ready).catch(() => undefined);
    return !own || !published.includes(own);
  }

  /** Removes the installers kept, but the one named and the one being started. */
  private clean(keep?: string): void {
    const held = this.held && path.basename(this.held);
    try {
      for (const name of readdirSync(this.options.dir)) {
        if (name === keep || name === held) continue;
        rmSync(path.join(this.options.dir, name), { force: true });
      }
    } catch {
      // No folder yet.
    }
    if (!keep) {
      this.file = undefined;
      this.expectedSha256 = undefined;
    }
  }
}
