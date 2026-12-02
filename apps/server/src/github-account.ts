import type { GithubDeviceCode, GithubRepo, GithubVault } from "@moonagentic/protocol";
import type { TokenVault } from "./github-vault.ts";
import { redact } from "./redact.ts";

/**
 * MoonAgentic's own GitHub app, made by its author for « Se connecter à GitHub ». A client id
 * is public: it names the app on GitHub's sign-in page and proves nothing by itself.
 */
export const GITHUB_CLIENT_ID = "Ov23liWxSjhPeMftaNXC";
/** Private repositories, organisations' repositories, and pushes that touch workflows. */
const SCOPES = "repo read:org workflow";
const ASK_TIMEOUT_MS = 20_000;
/** At most this many repositories are listed, last pushed first. */
const MAX_REPOS = 300;
/** How long the account GitHub confirmed is trusted before asking again. */
const RECHECK_MS = 10 * 60_000;
/** How long to wait before asking GitHub a second time, once it refused the token. */
const CONFIRM_REFUSAL_MS = 3_000;
/** Refresh an expiring access token this long before GitHub stops accepting it. */
const REFRESH_MARGIN_MS = 5 * 60_000;
/** Prefix for structured token bundles (`v1.<base64url>`), using only safe ASCII characters. */
const VAULT_BUNDLE_PREFIX = "v1.";
/** OAuth refresh errors that mean the refresh token itself can never work again. */
const PERMANENT_REFRESH_ERRORS = new Set([
  "bad_refresh_token",
  "invalid_grant",
  "access_denied",
  "incorrect_client_credentials",
  "unauthorized_client",
  "unsupported_grant_type",
]);

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0]!.trim();

/** Short, redacted single-line reason from GitHub's JSON error body, safe for the journal. */
function sanitizeDetail(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const line = redact(raw.split(/\r?\n/)[0]!.trim()).replace(/\s+/g, " ");
  if (!line) return undefined;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** Human-readable remaining duration for the journal (`8 h`, `45 min`, `< 1 min`). */
function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "< 1 min";
  if (minutes < 90) return `${minutes} min`;
  return `${Math.round(ms / 3_600_000)} h`;
}

/** `/repos/owner/name/pulls?x` as `/repos/…/pulls`: a journal line names no repository. */
export function githubPath(pathAndQuery: string): string {
  return pathAndQuery.split("?")[0]!.replace(/^\/repos\/[^/]+\/[^/]+/, "/repos/…");
}

interface StoredToken {
  accessToken: string;
  /** Epoch ms when `accessToken` expires, when GitHub gave `expires_in`. */
  expiresAt?: number;
  /** Refresh token (`ghr_…`), when GitHub issued expiring tokens. */
  refreshToken?: string;
  /** Epoch ms when `refreshToken` expires, when GitHub gave `refresh_token_expires_in`. */
  refreshExpiresAt?: number;
}

/**
 * Encodes a token for the vault: bare tokens stay bare (backwards-compatible with older builds
 * and non-expiring OAuth tokens); expiring pairs use `v1.<base64url>` so every OS vault accepts
 * them without quoting or escaping.
 */
function encodeStored(stored: StoredToken): string {
  if (
    !stored.refreshToken &&
    stored.expiresAt === undefined &&
    stored.refreshExpiresAt === undefined
  ) {
    return stored.accessToken;
  }
  const payload = {
    a: stored.accessToken,
    ...(stored.expiresAt !== undefined ? { e: stored.expiresAt } : {}),
    ...(stored.refreshToken ? { r: stored.refreshToken } : {}),
    ...(stored.refreshExpiresAt !== undefined ? { re: stored.refreshExpiresAt } : {}),
  };
  return `${VAULT_BUNDLE_PREFIX}${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
}

function decodeStored(raw: string): StoredToken {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(VAULT_BUNDLE_PREFIX)) return { accessToken: trimmed };
  let parsed: unknown;
  try {
    const json = Buffer.from(trimmed.slice(VAULT_BUNDLE_PREFIX.length), "base64url").toString(
      "utf8",
    );
    parsed = JSON.parse(json);
  } catch {
    throw new Error("Contenu du coffre GitHub illisible.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Contenu du coffre GitHub inattendu.");
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.a !== "string" || !record.a) {
    throw new Error("Jeton manquant dans le coffre GitHub.");
  }
  return {
    accessToken: record.a,
    ...(typeof record.e === "number" && Number.isFinite(record.e) ? { expiresAt: record.e } : {}),
    ...(typeof record.r === "string" && record.r ? { refreshToken: record.r } : {}),
    ...(typeof record.re === "number" && Number.isFinite(record.re)
      ? { refreshExpiresAt: record.re }
      : {}),
  };
}

function tokenFromResponse(
  body: Record<string, unknown>,
  now: number,
  fallbackRefresh?: string,
): StoredToken {
  const accessToken = body.access_token as string;
  const expiresIn = Number(body.expires_in);
  const expiresAt =
    Number.isFinite(expiresIn) && expiresIn > 0 ? now + expiresIn * 1000 : undefined;
  const refreshToken =
    typeof body.refresh_token === "string" && body.refresh_token
      ? body.refresh_token
      : expiresAt !== undefined
        ? fallbackRefresh
        : undefined;
  const refreshExpiresIn = Number(body.refresh_token_expires_in);
  const refreshExpiresAt =
    Number.isFinite(refreshExpiresIn) && refreshExpiresIn > 0
      ? now + refreshExpiresIn * 1000
      : undefined;
  return {
    accessToken,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(refreshToken ? { refreshToken } : {}),
    ...(refreshExpiresAt !== undefined ? { refreshExpiresAt } : {}),
  };
}

function expirySummary(stored: StoredToken, now: number): string {
  if (stored.expiresAt === undefined) return "";
  const remaining = stored.expiresAt - now;
  const when = remaining <= 0 ? "expiré" : `expire dans ${formatDuration(remaining)}`;
  return stored.refreshToken
    ? `, renouvellement auto (${when})`
    : ` (${when}, sans jeton de renouvellement)`;
}

type RefreshOutcome =
  | { kind: "refreshed"; token: string }
  | { kind: "none" }
  | { kind: "stale" }
  | { kind: "revoked"; error: Unauthorized }
  | { kind: "transient"; error: Error };

type ConfirmResult =
  | { state: "refused"; detail?: string }
  | { state: "accepted" }
  | { state: "unreachable" }
  | { state: "stale" };

export interface GithubAccountOptions {
  vault: TokenVault;
  clientId?: string;
  /** github.com, or a stand-in for tests. */
  webUrl?: string;
  /** api.github.com, or a stand-in for tests. */
  apiUrl?: string;
  /** Told when a sign-in started here ends, however it ends. */
  onLogin?: (result: LoginResult) => void;
  /** Told when the sign-in is gone: the user signed out, or GitHub no longer takes it. */
  onSignedOut?: (why: string, byUser: boolean) => void;
  /**
   * Where the sign-in's story is told, never its token: the server's journal by default, so
   * « Copier le diagnostic » and « /log » say when and why it was lost.
   */
  log?: (line: string) => void;
  /** How long to wait before asking GitHub again after it refused the token once. */
  confirmRefusalMs?: number;
  /** Clock override for deterministic tests. */
  now?: () => number;
}

export type LoginResult =
  { state: "done"; login: string } | { state: "failed"; error: string } | { state: "cancelled" };

interface Flow extends GithubDeviceCode {
  deviceCode: string;
  timer?: NodeJS.Timeout;
}

/** What GitHub says when a token no longer works: it expired, was revoked, or the app was removed. */
class Unauthorized extends Error {
  readonly detail: string | undefined;
  constructor(msg: string, detail?: string) {
    super(msg);
    this.detail = detail;
  }
}

/** A GraphQL question GitHub could not answer, with its kind: NOT_FOUND, FORBIDDEN… */
export class GithubQueryError extends Error {
  readonly type: string | undefined;
  constructor(message: string, type: string | undefined) {
    super(message);
    this.type = type;
  }
}

async function asJson(response: Response): Promise<Record<string, unknown>> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * MoonAgentic signed in to GitHub by itself, with GitHub's device flow: the user types a short
 * code on github.com, and the token GitHub gives back is kept in the system's vault, never sent
 * to a browser or a phone. When GitHub issues expiring tokens (8 h) with a refresh token, it
 * rotates and persists them automatically without requiring a client secret.
 */
export class GithubAccount {
  private readonly vault: TokenVault;
  private readonly clientId: string;
  private readonly webUrl: string;
  private readonly apiUrl: string;
  private readonly onLogin: (result: LoginResult) => void;
  private readonly log: (line: string) => void;
  private readonly confirmRefusalMs: number;
  private readonly now: () => number;
  /** Why the vault could not be read last time, until a read succeeds. */
  private readError: string | undefined;
  /** GitHub could not be reached the last time the account was confirmed. */
  private unreachable = false;
  /** Undefined until read from the vault; null when there is none. */
  private session: StoredToken | null | undefined;
  private loading: Promise<StoredToken | null | undefined> | undefined;
  /** True when a rotated token is live in RAM but writing it to the vault failed: retried later. */
  private vaultDirty = false;
  private flushing: Promise<void> | undefined;
  /** Single-flight token refresh: GitHub invalidates the old refresh token on each use. */
  private refreshing: Promise<RefreshOutcome> | undefined;
  /** Single-flight 401 confirmation on `/user`, so concurrent 401s share one check. */
  private confirming: { token: string; promise: Promise<ConfirmResult> } | undefined;
  private login: string | undefined;
  /** The account's number and the name on its profile, as GitHub gave them with its login. */
  private userId: number | undefined;
  private profileName: string | undefined;
  /** When GitHub last confirmed the account, so a token revoked there is noticed. */
  private checkedAt = 0;
  /** Bumped on every state change (sign-in, sign-out, forget, refresh) to fence slow vault reads. */
  private generation = 0;
  /** Bumped only on sign-in, sign-out or forget: distinguishes account changes from auto-refresh. */
  private loginGeneration = 0;
  private flow: Flow | undefined;
  /** A sign-in being started, so two devices asking at once share it. */
  private starting: Promise<GithubDeviceCode> | undefined;
  private readonly onSignedOut: GithubAccountOptions["onSignedOut"];

  constructor(options: GithubAccountOptions) {
    this.vault = options.vault;
    this.clientId = options.clientId ?? GITHUB_CLIENT_ID;
    this.webUrl = (options.webUrl ?? "https://github.com").replace(/\/+$/, "");
    this.apiUrl = (options.apiUrl ?? "https://api.github.com").replace(/\/+$/, "");
    this.onLogin = options.onLogin ?? (() => {});
    this.onSignedOut = options.onSignedOut;
    this.log = options.log ?? ((line) => console.log(`[github] ${line}`));
    this.confirmRefusalMs = options.confirmRefusalMs ?? CONFIRM_REFUSAL_MS;
    this.now = options.now ?? Date.now;
  }

  get vaultKind(): GithubVault {
    return this.vault.kind;
  }

  get canSignIn(): boolean {
    return !!this.clientId;
  }

  /**
   * The token, read once from the vault and refreshed proactively before expiry when GitHub gave
   * a refresh token. A vault that cannot be read now (PowerShell slow to start, locked keychain)
   * counts as none this time and is read again next time; `account()` then says so rather than
   * « not signed in ». Never rejects (safe for fire-and-forget preloading at server startup).
   */
  async currentToken(): Promise<string | undefined> {
    if (this.session === undefined) {
      const generation = this.generation;
      if (!this.loading) {
        const tracked: Promise<StoredToken | null | undefined> = this.vault
          .read()
          .then((raw) => {
            const parsed = raw ? decodeStored(raw) : null;
            if (this.generation !== generation) return undefined;
            this.log(
              parsed
                ? `connexion relue dans le coffre (${this.vault.kind})${this.readError ? " après un échec" : ""}${expirySummary(parsed, this.now())}`
                : `aucune connexion gardée dans le coffre (${this.vault.kind})`,
            );
            this.readError = undefined;
            return parsed;
          })
          .catch((error: unknown) => {
            if (this.generation !== generation) return undefined;
            const why = message(error);
            if (why !== this.readError) {
              this.log(
                `coffre (${this.vault.kind}) illisible : ${why}. Connexion gardée, nouvel essai au prochain usage`,
              );
            }
            this.readError = why;
            return undefined;
          })
          .finally(() => {
            if (this.loading === tracked) this.loading = undefined;
          });
        this.loading = tracked;
      }
      const read = await this.loading;
      if (this.generation === generation && this.session === undefined) this.session = read;
    }
    if (this.vaultDirty && this.session) await this.flushVault();
    if (
      this.session?.refreshToken &&
      this.session.expiresAt !== undefined &&
      this.now() >= this.session.expiresAt - REFRESH_MARGIN_MS
    ) {
      await this.refresh(this.session.accessToken, this.loginGeneration, "expiration proche");
    }
    return this.session?.accessToken;
  }

  /** Retries writing a rotated session to the vault after an earlier transient vault write error. */
  private async flushVault(): Promise<void> {
    if (!this.vaultDirty || !this.session) return;
    if (!this.flushing) {
      const toWrite = this.session;
      const gen = this.generation;
      const tracked: Promise<void> = this.vault
        .write(encodeStored(toWrite))
        .then(
          () => {
            if (this.generation === gen) {
              this.vaultDirty = false;
              this.log(`jeton renouvelé écrit dans le coffre (${this.vault.kind})`);
            }
          },
          () => {
            // Still kept in RAM; will retry on next use.
          },
        )
        .finally(() => {
          if (this.flushing === tracked) this.flushing = undefined;
        });
      this.flushing = tracked;
    }
    await this.flushing;
  }

  /** The token as last read, for callers that cannot wait: undefined until it was read once. */
  cachedToken(): string | undefined {
    return this.session?.accessToken;
  }

  private async api(
    pathAndQuery: string,
    token: string,
    send?: { method: string; body: unknown; accept?: string },
  ): Promise<Response> {
    const response = await fetch(`${this.apiUrl}${pathAndQuery}`, {
      ...(send ? { method: send.method, body: JSON.stringify(send.body) } : {}),
      headers: {
        accept: send?.accept ?? "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "MoonAgentic",
        ...(send ? { "content-type": "application/json" } : {}),
      },
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    if (response.status === 401) {
      const body = await asJson(response);
      throw new Unauthorized(
        "La connexion GitHub n'est plus valable.",
        sanitizeDetail(body.message),
      );
    }
    if (!response.ok) {
      const body = await asJson(response);
      // A refused pull request says why in `errors`, under a bare « Validation Failed ».
      const why = [
        typeof body.message === "string" ? body.message : "",
        ...(Array.isArray(body.errors)
          ? body.errors.map((e: unknown) =>
              typeof e === "object" &&
              e !== null &&
              typeof (e as { message?: unknown }).message === "string"
                ? (e as { message: string }).message
                : "",
            )
          : []),
      ].filter(Boolean);
      throw new Error(
        `GitHub a répondu ${response.status}${why.length ? ` : ${why.join(" ; ")}` : ""}.`,
      );
    }
    return response;
  }

  private async signedIn(): Promise<{ token: string; loginGen: number }> {
    const token = await this.currentToken();
    if (!token) throw this.notSignedIn();
    return { token, loginGen: this.loginGeneration };
  }

  /** Not signed in, or the sign-in kept here could not be read just now. */
  private notSignedIn(): Error {
    return new Error(
      this.readError
        ? `La connexion GitHub gardée n'a pas pu être relue (${this.readError}). Réessaie dans un instant.`
        : "MoonAgentic n'est pas connecté à GitHub.",
    );
  }

  /**
   * Runs one GitHub API call with the current token, transparently refreshing and retrying once
   * on 401 when GitHub gave a refresh token, or confirming the refusal on `/user` otherwise.
   */
  private async withToken<T>(where: string, run: (token: string) => Promise<T>): Promise<T> {
    const { token, loginGen } = await this.signedIn();
    try {
      return await run(token);
    } catch (error) {
      if (!(error instanceof Unauthorized)) throw error;
      const fresh = await this.recoverFromUnauthorized(error, token, loginGen, where);
      try {
        return await run(fresh);
      } catch (retryError) {
        return this.refused(retryError, fresh, loginGen, where);
      }
    }
  }

  /**
   * One request to GitHub's REST API with this account: `body` sent as JSON when given. What
   * GitHub answered, read as JSON.
   */
  async rest(method: string, pathAndQuery: string, body?: unknown): Promise<unknown> {
    return this.withToken(`${method} ${githubPath(pathAndQuery)}`, async (token) => {
      const response = await this.api(
        pathAndQuery,
        token,
        body === undefined && method === "GET" ? undefined : { method, body: body ?? {} },
      );
      return await response.json();
    });
  }

  /**
   * One GraphQL request with this account; its `data`. GitHub answers a question it cannot
   * answer with 200 and `errors`: the first one is thrown, its `type` kept (NOT_FOUND, say).
   */
  async graphql(query: string, variables: Record<string, unknown>): Promise<unknown> {
    const body = await this.withToken("POST /graphql", async (token) =>
      asJson(
        await this.api("/graphql", token, {
          method: "POST",
          body: { query, variables },
          accept: "application/vnd.github.merge-info-preview+json",
        }),
      ),
    );
    const errors = Array.isArray(body.errors) ? (body.errors as Record<string, unknown>[]) : [];
    if (errors.length) {
      const first = errors[0] ?? {};
      throw new GithubQueryError(
        typeof first.message === "string" ? first.message : "GitHub a refusé la requête.",
        typeof first.type === "string" ? first.type : undefined,
      );
    }
    return body.data;
  }

  /**
   * Exchanges the current `refresh_token` for a fresh pair, strictly one request at a time
   * because GitHub invalidates each refresh token upon use. Never clears the vault on transient
   * network or server errors.
   */
  private async refresh(
    forAccessToken: string,
    loginGen: number,
    reason: string,
  ): Promise<RefreshOutcome> {
    if (this.loginGeneration !== loginGen) return { kind: "stale" };
    if (!this.session) return { kind: "none" };
    if (this.session.accessToken !== forAccessToken) {
      return { kind: "refreshed", token: this.session.accessToken };
    }
    if (!this.session.refreshToken) return { kind: "none" };

    if (this.refreshing) {
      const outcome = await this.refreshing;
      if (this.loginGeneration !== loginGen) return { kind: "stale" };
      if (this.session && this.session.accessToken !== forAccessToken) {
        return { kind: "refreshed", token: this.session.accessToken };
      }
      return outcome;
    }

    const current = this.session;
    const gen = this.generation;
    const tracked: Promise<RefreshOutcome> = (async (): Promise<RefreshOutcome> => {
      let body: Record<string, unknown>;
      try {
        body = await this.post("/login/oauth/access_token", {
          client_id: this.clientId,
          grant_type: "refresh_token",
          refresh_token: current.refreshToken!,
        });
      } catch (error) {
        if (this.loginGeneration !== loginGen) return { kind: "stale" };
        this.log(`renouvellement du jeton impossible (${message(error)}) : connexion gardée`);
        return {
          kind: "transient",
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }

      if (this.generation !== gen || this.loginGeneration !== loginGen) {
        return { kind: "stale" };
      }

      if (typeof body.access_token === "string" && body.access_token) {
        const next = tokenFromResponse(body, this.now(), current.refreshToken);
        // Keep the rotated token in RAM right away: GitHub has already invalidated the old pair.
        this.generation++;
        this.session = next;
        try {
          await this.vault.write(encodeStored(next));
          this.vaultDirty = false;
          this.log(`jeton renouvelé automatiquement (${reason})${expirySummary(next, this.now())}`);
        } catch (writeError) {
          this.vaultDirty = true;
          this.log(
            `jeton renouvelé automatiquement (${reason}), mais le coffre (${this.vault.kind}) n'a pas pu être écrit : ${message(writeError)} (nouvel essai au prochain usage)`,
          );
        }
        return { kind: "refreshed", token: next.accessToken };
      }

      const code = typeof body.error === "string" ? body.error : undefined;
      if (code && PERMANENT_REFRESH_ERRORS.has(code)) {
        const detail = sanitizeDetail(body.error_description);
        await this.forget(
          current.accessToken,
          `GitHub a refusé le renouvellement (${code}) après ${reason}${detail ? ` (${detail})` : ""}`,
        );
        return {
          kind: "revoked",
          error: new Unauthorized("La connexion GitHub n'est plus valable.", detail ?? code),
        };
      }

      this.log(
        code
          ? `renouvellement du jeton refusé (${code}) : connexion gardée`
          : "renouvellement du jeton sans réponse exploitable : connexion gardée",
      );
      return {
        kind: "transient",
        error: new Error(
          code
            ? `GitHub a refusé le renouvellement (${code}).`
            : "GitHub n'a pas renvoyé de nouveau jeton.",
        ),
      };
    })().finally(() => {
      if (this.refreshing === tracked) this.refreshing = undefined;
    });

    this.refreshing = tracked;
    return tracked;
  }

  /**
   * Attempts a refresh on 401 before deciding whether the sign-in is truly gone. Returns the
   * fresh access token to retry once with, or throws once handled.
   */
  private async recoverFromUnauthorized(
    error: Unauthorized,
    token: string,
    loginGen: number,
    where: string,
  ): Promise<string> {
    if (this.loginGeneration !== loginGen) {
      this.logStaleRefusal(where);
      throw error;
    }
    const outcome = await this.refresh(token, loginGen, `401 sur ${where}`);
    switch (outcome.kind) {
      case "refreshed":
        return outcome.token;
      case "revoked":
        throw outcome.error;
      case "stale":
        this.logStaleRefusal(where);
        throw error;
      case "transient":
        throw new Error(
          "Impossible de renouveler la connexion GitHub pour l'instant. La connexion est gardée : réessaie.",
        );
      case "none":
        return this.refused(error, token, loginGen, where);
    }
  }

  private logStaleRefusal(where: string) {
    if (this.session) {
      this.log(
        `GitHub a refusé le jeton (401) sur ${where} ; c'était un ancien jeton, la connexion actuelle est gardée`,
      );
    }
  }

  /**
   * A token GitHub refuses (401) is forgotten, so the user is asked to sign in again; but only
   * once GitHub says no a second time, a few seconds later, on `/user`: a single 401 on one
   * request (an outage on GitHub's side, one endpoint answering oddly) no longer signs out.
   * A token refused after a newer sign-in replaced it leaves the newer one alone.
   */
  private async refused(
    error: unknown,
    token: string,
    loginGen: number,
    where: string,
  ): Promise<never> {
    if (!(error instanceof Unauthorized)) throw error;
    if (this.loginGeneration !== loginGen || this.session?.accessToken !== token) {
      this.logStaleRefusal(where);
      throw error;
    }
    const confirmed = await this.stillRefused(token);
    if (confirmed.state === "stale") {
      this.logStaleRefusal(where);
      throw error;
    }
    if (confirmed.state === "refused") {
      const detail = confirmed.detail ?? error.detail;
      await this.forget(
        token,
        `GitHub a refusé le jeton (401) sur ${where}, puis encore sur /user${detail ? ` (${detail})` : ""}`,
      );
      throw error;
    }
    this.log(
      confirmed.state === "accepted"
        ? `GitHub a répondu 401 sur ${where} mais accepte le jeton sur /user : connexion gardée`
        : `GitHub a répondu 401 sur ${where}, puis n'a pas pu être joint : connexion gardée`,
    );
    throw new Error("GitHub a refusé la requête (401). La connexion est gardée : réessaie.");
  }

  /** Asks `/user` again after a pause, shared across concurrent 401s for the same token. */
  private stillRefused(token: string): Promise<ConfirmResult> {
    if (this.confirming?.token === token) return this.confirming.promise;
    const entry: { token: string; promise: Promise<ConfirmResult> } = {
      token,
      promise: (async (): Promise<ConfirmResult> => {
        if (this.confirmRefusalMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.confirmRefusalMs).unref?.());
        }
        if (this.session?.accessToken !== token) return { state: "stale" };
        try {
          await this.api("/user", token);
          return { state: "accepted" };
        } catch (error) {
          if (this.session?.accessToken !== token) return { state: "stale" };
          return error instanceof Unauthorized
            ? { state: "refused", detail: error.detail }
            : { state: "unreachable" };
        }
      })().finally(() => {
        if (this.confirming === entry) this.confirming = undefined;
      }),
    };
    this.confirming = entry;
    return entry.promise;
  }

  /** Forgets `token`, unless a sign-in or sign-out already replaced it. */
  private async forget(token: string, why: string) {
    if (this.session?.accessToken !== token) {
      // Already forgotten by a request refused at the same time, or signed out: nothing to say.
      if (this.session) {
        this.log(`${why} ; c'était un ancien jeton, la connexion actuelle est gardée`);
      }
      return;
    }
    this.generation++;
    this.loginGeneration++;
    this.session = null;
    this.vaultDirty = false;
    this.login = undefined;
    this.checkedAt = 0;
    try {
      await this.vault.clear();
      this.log(`connexion effacée : ${why}`);
      this.onSignedOut?.(why, false);
    } catch (clearError) {
      this.log(`connexion oubliée : ${why} (coffre non vidé : ${message(clearError)})`);
    }
  }

  private async fetchUser(token: string): Promise<{ login: string }> {
    const body = await asJson(await this.api("/user", token));
    if (typeof body.login !== "string") throw new Error("GitHub n'a pas donné le compte.");
    if (body.login !== this.login || this.unreachable) {
      this.log(
        `compte @${body.login} confirmé par GitHub${this.unreachable ? " (de nouveau joignable)" : ""}`,
      );
    }
    this.unreachable = false;
    this.login = body.login;
    this.userId = typeof body.id === "number" ? body.id : undefined;
    this.profileName =
      typeof body.name === "string" && body.name.trim() ? body.name.trim() : undefined;
    this.checkedAt = this.now();
    return { login: body.login };
  }

  private handleUnreachableAccount(error: unknown): { login: string } {
    if (!this.unreachable) {
      this.log(
        `GitHub injoignable pour confirmer le compte : ${message(error)} (connexion gardée)`,
      );
    }
    this.unreachable = true;
    if (this.login) return { login: this.login };
    throw error;
  }

  /**
   * The signed-in account, confirmed by GitHub every few minutes; undefined when MoonAgentic is
   * not signed in. Offline, the account last confirmed still counts: only GitHub saying no
   * signs the user out.
   */
  async account(): Promise<{ login: string } | undefined> {
    const token = await this.currentToken();
    if (!token) {
      // A vault that could not be read is not a sign-out: say so, and read it again next time.
      if (this.readError) throw this.notSignedIn();
      return undefined;
    }
    const loginGen = this.loginGeneration;
    if (this.login && this.now() - this.checkedAt < RECHECK_MS) return { login: this.login };
    try {
      return await this.fetchUser(token);
    } catch (error) {
      if (!(error instanceof Unauthorized)) return this.handleUnreachableAccount(error);
      const fresh = await this.recoverFromUnauthorized(error, token, loginGen, "GET /user");
      try {
        return await this.fetchUser(fresh);
      } catch (retryError) {
        if (!(retryError instanceof Unauthorized)) return this.handleUnreachableAccount(retryError);
        return this.refused(retryError, fresh, loginGen, "GET /user");
      }
    }
  }

  /**
   * Who signs a commit made with this account, for a computer where git was never told: the
   * name on its GitHub profile, else its login, and the address GitHub keeps for it, which
   * shows none of the user's own and ties the commit to the account. Undefined when
   * MoonAgentic is not signed in, or GitHub has not said who the account is yet.
   */
  async identity(): Promise<{ name: string; email: string } | undefined> {
    const account = await this.account();
    if (!account || this.userId === undefined) return undefined;
    return {
      name: this.profileName ?? account.login,
      email: `${this.userId}+${account.login}@users.noreply.github.com`,
    };
  }

  /** The repositories the account can reach, last pushed first. */
  async repos(): Promise<GithubRepo[]> {
    return this.withToken("GET /user/repos", async (token) => {
      const repos: GithubRepo[] = [];
      for (let page = 1; repos.length < MAX_REPOS; page++) {
        const response = await this.api(
          `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`,
          token,
        );
        const list = (await response.json()) as {
          full_name: string;
          private: boolean;
          description: string | null;
          pushed_at: string | null;
        }[];
        for (const r of list) {
          repos.push({
            fullName: r.full_name,
            private: r.private,
            ...(r.description ? { description: r.description } : {}),
            ...(r.pushed_at ? { pushedAt: Date.parse(r.pushed_at) } : {}),
          });
        }
        if (list.length < 100 || !/rel="next"/.test(response.headers.get("link") ?? "")) break;
      }
      return repos.slice(0, MAX_REPOS);
    });
  }

  private async post(pathname: string, body: Record<string, string>) {
    const response = await fetch(`${this.webUrl}${pathname}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "MoonAgentic",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    const json = await asJson(response);
    if (!response.ok && !json.error) {
      throw new Error(`GitHub a répondu ${response.status} à la connexion.`);
    }
    return json;
  }

  /**
   * Starts a sign-in, or gives back the one still waiting, so a phone and a computer asking at
   * once see the same code. GitHub is then asked every few seconds whether the user said yes.
   */
  async startLogin(): Promise<GithubDeviceCode> {
    if (!this.clientId) throw new Error("Cette version de MoonAgentic n'a pas d'appli GitHub.");
    const waiting = this.flow;
    if (waiting && waiting.expiresAt > this.now() + 30_000) return publicCode(waiting);
    this.starting ??= this.newLogin().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async newLogin(): Promise<GithubDeviceCode> {
    this.stopFlow();
    const body = await this.post("/login/device/code", { client_id: this.clientId, scope: SCOPES });
    if (typeof body.device_code !== "string" || typeof body.user_code !== "string") {
      throw new Error(
        body.error === "device_flow_disabled"
          ? "La connexion par code n'est pas activée sur l'appli GitHub de MoonAgentic."
          : `GitHub a refusé la connexion${typeof body.error_description === "string" ? ` : ${body.error_description}` : "."}`,
      );
    }
    const flow: Flow = {
      deviceCode: body.device_code,
      userCode: body.user_code,
      verificationUri:
        typeof body.verification_uri === "string"
          ? body.verification_uri
          : `${this.webUrl}/login/device`,
      expiresAt: this.now() + (Number(body.expires_in) || 900) * 1000,
    };
    this.flow = flow;
    this.poll(flow, (Number(body.interval) || 5) * 1000);
    return publicCode(flow);
  }

  /** Asks GitHub again after `delayMs`, then every `intervalMs`. */
  private poll(flow: Flow, intervalMs: number, delayMs = intervalMs) {
    flow.timer = setTimeout(() => void this.check(flow, intervalMs), delayMs);
    flow.timer.unref?.();
  }

  private finish(flow: Flow, result: LoginResult, expiry = "") {
    if (this.flow !== flow) return;
    this.flow = undefined;
    this.log(
      result.state === "done"
        ? `connecté${result.login ? ` en tant que @${result.login}` : ""}, jeton gardé dans le coffre (${this.vault.kind})${expiry}`
        : result.state === "failed"
          ? `connexion échouée : ${result.error}`
          : "connexion annulée",
    );
    this.onLogin(result);
  }

  private async check(flow: Flow, intervalMs: number) {
    if (this.flow !== flow) return;
    if (this.now() > flow.expiresAt) {
      this.finish(flow, { state: "failed", error: "Le code a expiré. Recommence la connexion." });
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = await this.post("/login/oauth/access_token", {
        client_id: this.clientId,
        device_code: flow.deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      });
    } catch {
      // The network went away for a moment: ask again a bit later.
      if (this.flow === flow) this.poll(flow, intervalMs, Math.min(intervalMs * 2, 60_000));
      return;
    }
    if (this.flow !== flow) return;
    if (typeof body.access_token === "string") {
      try {
        const stored = tokenFromResponse(body, this.now());
        await this.vault.write(encodeStored(stored));
        this.generation++;
        this.loginGeneration++;
        this.session = stored;
        this.vaultDirty = false;
        this.readError = undefined;
        this.login = undefined;
        this.checkedAt = 0;
        // Signed in even if GitHub cannot say who right now: the status asks again later.
        const account = await this.account().catch(() => undefined);
        this.finish(
          flow,
          { state: "done", login: account?.login ?? "" },
          expirySummary(stored, this.now()),
        );
      } catch (error) {
        this.finish(flow, {
          state: "failed",
          error: `La connexion n'a pas pu être gardée : ${error instanceof Error ? error.message : String(error)}`,
        });
      }
      return;
    }
    switch (body.error) {
      case "authorization_pending":
        this.poll(flow, intervalMs);
        return;
      case "slow_down":
        this.poll(flow, (Number(body.interval) || intervalMs / 1000 + 5) * 1000);
        return;
      case "access_denied":
        this.finish(flow, { state: "failed", error: "Connexion refusée sur GitHub." });
        return;
      case "expired_token":
        this.finish(flow, { state: "failed", error: "Le code a expiré. Recommence la connexion." });
        return;
      default:
        this.finish(flow, {
          state: "failed",
          error: `GitHub a refusé la connexion${typeof body.error_description === "string" ? ` : ${body.error_description}` : "."}`,
        });
    }
  }

  private stopFlow() {
    if (this.flow?.timer) clearTimeout(this.flow.timer);
    this.flow = undefined;
  }

  cancelLogin() {
    const flow = this.flow;
    if (!flow) return;
    clearTimeout(flow.timer);
    this.finish(flow, { state: "cancelled" });
  }

  /** Forgets the token here. It stays valid on GitHub until the user revokes the app there. */
  async logout() {
    this.stopFlow();
    this.generation++;
    this.loginGeneration++;
    this.session = null;
    this.vaultDirty = false;
    this.readError = undefined;
    this.login = undefined;
    this.checkedAt = 0;
    try {
      await this.vault.clear();
    } catch (error) {
      // Signed out here, but the system's vault still holds the token: the next start would
      // sign in with it again. The user is told, never « done ».
      this.log(`déconnecté à la demande, mais coffre non vidé : ${message(error)}`);
      throw new Error(
        `Le coffre du système n'a pas effacé le jeton GitHub (${message(error)}) : déverrouille-le puis recommence, sinon la connexion reviendra au prochain démarrage.`,
        { cause: error },
      );
    }
    this.log("déconnecté à la demande, depuis l'app");
    this.onSignedOut?.("déconnecté depuis l'app", true);
  }

  /**
   * Environment that makes one git command sign in to github.com with this account, without a
   * word on its command line (where other programs could read it) or in the user's settings:
   * for github.com only, git's own helpers (Git Credential Manager) are set aside for MoonAgentic's
   * helper, which reads the token from the environment. Other hosts keep the user's helpers.
   * Empty when MoonAgentic is not signed in.
   */
  gitEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
    const token = this.cachedToken();
    if (!token) return {};
    const count = Number(env.GIT_CONFIG_COUNT) || 0;
    const key = "credential.https://github.com.helper";
    return {
      MOONAGENTIC_GITHUB_TOKEN: token,
      GIT_CONFIG_COUNT: String(count + 2),
      // An empty helper empties the list git built so far, for github.com only.
      [`GIT_CONFIG_KEY_${count}`]: key,
      [`GIT_CONFIG_VALUE_${count}`]: "",
      [`GIT_CONFIG_KEY_${count + 1}`]: key,
      [`GIT_CONFIG_VALUE_${count + 1}`]:
        '!f() { test "$1" = get && echo username=x-access-token && echo "password=$MOONAGENTIC_GITHUB_TOKEN"; }; f',
    };
  }

  /** Environment for the user's `gh`, so it acts as this account too. */
  ghEnv(): Record<string, string> {
    const token = this.cachedToken();
    return token ? { GH_TOKEN: token } : {};
  }
}

function publicCode(flow: Flow): GithubDeviceCode {
  return {
    userCode: flow.userCode,
    verificationUri: flow.verificationUri,
    expiresAt: flow.expiresAt,
  };
}

let current: GithubAccount | undefined;

/** The account the running server uses; none in tests unless one is set. */
export function githubAccount(): GithubAccount | undefined {
  return current;
}

export function setGithubAccount(account: GithubAccount | undefined) {
  current = account;
}
