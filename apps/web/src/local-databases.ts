// The databases this device keeps, named apart from the code that fills them. Once its access
// is removed they are erased without loading another part of the app: the host may already be
// updated, or its network cut, and that part would never come.
export const MEDIA_DB = "moonagentic.local-media";
export const STUDIO_DB = "moonagentic.artifact-studio";
export const PROFILES_DB = "moonagentic.read-only-profiles";

/** Says that `MEDIA_DB` may hold files, so that opening the app reads it only then. */
export const HAS_PENDING_KEY = "moonagentic.hasPendingMedia";

const erase = (name: string): Promise<boolean> =>
  new Promise((resolve) => {
    // Another window still reading it only delays the answer.
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve(true);
    request.onerror = () => resolve(false);
  });

/** Erases them all. False when this device refused for one: its data may still be there. */
export async function eraseLocalDatabases(): Promise<boolean> {
  if (typeof indexedDB === "undefined") return true;
  const erased = await Promise.all(
    [MEDIA_DB, STUDIO_DB, PROFILES_DB].map((name) => erase(name).catch(() => false)),
  );
  return erased.every(Boolean);
}
