// What the bots' pages ask the server for, kept between the pages that show it.
import type { BotRoutine } from "@moonagentic/protocol";
import { useEffect, useSyncExternalStore } from "react";
import { connection, newId } from "../connection.ts";

/* ---------- Routines: asked once per change, shared by the profile and the routines' pages ---------- */

export interface RoutinesNow {
  routines?: BotRoutine[];
  /** Why they could not be read. */
  error?: string;
  /** The change of the bot's routines they were read at. */
  rev: number;
  loading: boolean;
}

const routines = new Map<string, RoutinesNow & { pending?: symbol }>();
const routineListeners = new Set<() => void>();
const changed = () => {
  for (const l of routineListeners) l();
};
const subscribeRoutines = (l: () => void) => {
  routineListeners.add(l);
  return () => void routineListeners.delete(l);
};

export function loadRoutines(botId: string, rev: number): Promise<void> {
  const was = routines.get(botId);
  // A manual refresh can supersede an earlier read of the very same revision.
  const pending = Symbol();
  routines.set(botId, { ...was, rev, loading: true, pending });
  changed();
  return connection
    .whenOpen()
    .then(() => connection.ask({ type: "bot.routines", requestId: newId(), botId }))
    .then(
      (reply) => {
        if (routines.get(botId)?.pending !== pending) return;
        routines.set(botId, {
          routines: reply.routines,
          ...(reply.error ? { error: reply.error } : {}),
          rev,
          loading: false,
        });
        changed();
      },
      (error: unknown) => {
        if (routines.get(botId)?.pending !== pending) return;
        const now = routines.get(botId);
        routines.set(botId, {
          ...(now?.routines ? { routines: now.routines } : {}),
          error: error instanceof Error ? error.message : String(error),
          rev,
          loading: false,
        });
        changed();
      },
    );
}

/** A bot's routines, read again each time the server says they changed (`rev`). */
export function useRoutines(botId: string | undefined, rev: number): RoutinesNow | undefined {
  const now = useSyncExternalStore(subscribeRoutines, () =>
    botId ? routines.get(botId) : undefined,
  );
  useEffect(() => {
    if (!botId) return;
    const was = routines.get(botId);
    if (was && was.rev === rev && (was.loading || was.routines)) return;
    void loadRoutines(botId, rev);
  }, [botId, rev]);
  return now;
}

/** A simulation takes a snapshot. Reading it never starts a refresh. */
export function cachedRoutines(botId: string, rev: number) {
  const result = routines.get(botId);
  return result && result.rev === rev && !result.loading && !result.error
    ? result.routines
    : undefined;
}
/** Turns a routine on or off: shown at once, put back if the server refuses. */
export function setRoutineActive(
  botId: string,
  routineId: string,
  active: boolean,
  expected?: string,
): void {
  const was = routines.get(botId);
  const original = was?.routines?.find((r) => r.id === routineId);
  const tentative = original && { ...original, active };
  function replace(from: BotRoutine, to: BotRoutine) {
    const now = routines.get(botId);
    if (!now?.routines?.includes(from)) return;
    routines.set(botId, { ...now, routines: now.routines.map((r) => (r === from ? to : r)) });
    changed();
  }
  if (original && tentative) replace(original, tentative);
  connection
    .ask({ type: "bot.routineActive", requestId: newId(), botId, routineId, active, expected })
    .catch((error: unknown) => {
      // Only roll back our own optimistic row, never a later read or toggle.
      if (original && tentative) replace(tentative, original);
      connection.notify(error instanceof Error ? error.message : String(error));
    });
}

/** Takes a routine out of what is shown, once the server deleted it. */
export function dropRoutine(botId: string, routineId: string): void {
  const now = routines.get(botId);
  if (!now?.routines) return;
  routines.set(botId, { ...now, routines: now.routines.filter((r) => r.id !== routineId) });
  changed();
}

/* ---------- What a page asks of a bot's conversation as it opens it ---------- */

/** Text put in the field, ready to finish (« Crée une routine : »), or its search opened. */
export interface ComposeWish {
  text?: string;
  search?: boolean;
}

const wishes = new Map<string, ComposeWish>();
const wishListeners = new Set<() => void>();

/** Asks the bot's conversation for its field filled, or its search: now if it is shown. */
export function askCompose(botId: string, wish: ComposeWish): void {
  wishes.set(botId, wish);
  for (const l of wishListeners) l();
}

/** What was asked of this conversation, once: the page that takes it does it. */
export function takeCompose(botId: string): ComposeWish | undefined {
  const wish = wishes.get(botId);
  wishes.delete(botId);
  return wish;
}

export function onCompose(listener: () => void): () => void {
  wishListeners.add(listener);
  return () => void wishListeners.delete(listener);
}

/* ---------- Files sent to a bot: in its folder, under « Reçus » ---------- */

export interface SentFile {
  /** Relative to the bot's folder, with `/`: what its message names. */
  path: string;
  name: string;
  size: number;
}

/** Sends a file to the bot's folder. Rejects with what to tell the user. */
export async function sendFileToBot(
  botId: string,
  file: File,
  signal?: AbortSignal,
): Promise<SentFile> {
  let response: Response;
  try {
    response = await fetch(`/api/bots/${encodeURIComponent(botId)}/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${connection.getToken()}`,
        "content-type": file.type || "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name || "fichier"),
      },
      body: file,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(`Pas de connexion : « ${file.name} » n'est pas parti.`);
  }
  const body = (await response.json().catch(() => null)) as
    (Partial<SentFile> & { message?: string }) | null;
  if (!response.ok || !body?.path) {
    throw new Error(
      body?.message ?? `« ${file.name} » n'a pas pu être envoyé (${response.status}).`,
    );
  }
  return { path: body.path, name: body.name ?? file.name, size: body.size ?? file.size };
}

/** The line that tells the bot where the files it was sent are. */
export function filesLine(paths: readonly string[]): string {
  if (!paths.length) return "";
  const many = paths.length > 1;
  return `Fichier${many ? "s" : ""} joint${many ? "s" : ""} : ${paths.join(", ")}`;
}
