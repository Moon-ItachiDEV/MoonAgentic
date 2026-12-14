import { zip, type ZipFile } from "../data-export.ts";
import { hash } from "../preparation/file-store.ts";
import { mask, scan } from "../sharing/mask.ts";
import type { Theme } from "../theme.ts";
import { check, decode, readZip, MAX_ARCHIVE, MAX_THREADS } from "./zip.ts";
export type Edition = 1 | 2 | 3;
const inventory = "inventaire.json",
  index = "fils.json";
const utf8 = new TextEncoder();
const file = (path: string, source: string) => ({ path, data: utf8.encode(source) });
const fingerprint = (content: Uint8Array) => hash(content.slice().buffer);
export interface Copy {
  text: string;
  group?: number;
}
export interface Library {
  version: Edition | 0;
  digest: string;
  copies: Copy[];
  theme?: Theme;
}
export interface Profile {
  library: Library;
  links: Record<string, string>;
  useAppearance: boolean;
}
type Data = Record<string, unknown>;
const record = (o: unknown): o is Data => !!o && typeof o === "object" && !Array.isArray(o);
const validSHA = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const validGroup = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= MAX_THREADS;
function parse(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decode(bytes));
  } catch {
    throw new Error("Index ou inventaire illisible.");
  }
}
export function privateCopy(text: string, ownToken?: string | null) {
  const cleaned = ownToken ? text.replaceAll(ownToken, "[masqué]") : text;
  return mask(cleaned, scan(cleaned));
}
export function numbered(threads: { projectId: string; text: string }[], token?: string | null) {
  const groups = new Map<string, number>();
  return threads.map(({ projectId, text }) => {
    if (!groups.has(projectId)) groups.set(projectId, groups.size + 1);
    return { group: groups.get(projectId)!, text: privateCopy(text, token) };
  });
}
export async function makeBackup(
  copies: readonly Copy[],
  version: Edition,
  theme: Theme,
  signal?: AbortSignal,
  token?: string | null,
) {
  check(
    copies.length > 0 && copies.length <= MAX_THREADS,
    "Une sauvegarde peut contenir de 1 à 2 000 fils.",
  );
  const files: ZipFile[] = [];
  const entries: { file: string; group?: number }[] = [];
  let size = 0;
  for (const [i, c] of copies.entries()) {
    if (i % 16 === 0) await new Promise((r) => setTimeout(r, 0));
    signal?.throwIfAborted();
    const path = "discussion-" + (i + 1) + ".md";
    check(version === 1 || validGroup(c.group));
    const next = file(path, privateCopy(c.text, token));
    size += next.data.length;
    check(size < MAX_ARCHIVE, "Cette sauvegarde dépasse 64 Mio.");
    files.push(next);
    entries.push({ file: path, ...(version > 1 ? { group: c.group } : {}) });
  }
  files.push(
    file(index, JSON.stringify({ version, entries, ...(version === 3 ? { theme } : {}) })),
  );
  const manifest: { path: string; size: number; sha256: string }[] = [];
  for (const { path, data } of files) {
    signal?.throwIfAborted();
    manifest.push({ path, size: data.length, sha256: await fingerprint(data) });
  }
  const bytes = zip([
    ...files,
    file(inventory, JSON.stringify({ format: "MoonAgentic", version, files: manifest }, null, 2)),
  ]);
  check(bytes.length <= MAX_ARCHIVE, "Cette sauvegarde dépasse 64 Mio.");
  return { bytes, digest: await fingerprint(bytes) };
}
/** A version describes the data actually included. Older Markdown exports have only
 * a CRC and are previewable, never treated as SHA-verified. */
export async function inspectBackup(
  bytes: Uint8Array<ArrayBuffer>,
  signal?: AbortSignal,
  onProgress?: (n: number, total: number) => void,
  expected?: string,
): Promise<Library> {
  const files = await readZip(bytes, signal);
  const manifest = files.get(inventory),
    list = files.get(index);
  check(list, "Index fils.json absent.");
  let version: Library["version"] = 0;
  if (manifest) {
    const m = parse(manifest);
    check(record(m) && m.format === "MoonAgentic" && Array.isArray(m.files));
    check(
      m.version === 1 || m.version === 2 || m.version === 3,
      "Version de sauvegarde inconnue. Utilise une version compatible de MoonAgentic.",
    );
    version = m.version;
    files.delete(inventory);
    const pending = new Set(files.keys()),
      changed: string[] = [];
    check(m.files.length <= MAX_THREADS + 1);
    for (const entry of m.files) {
      signal?.throwIfAborted();
      check(
        record(entry) &&
          typeof entry.path === "string" &&
          entry.path.length <= 1024 &&
          validSHA(entry.sha256),
      );
      const data = files.get(entry.path);
      if (
        !pending.delete(entry.path) ||
        !data ||
        entry.size !== data.length ||
        (await fingerprint(data)) !== entry.sha256
      )
        changed.push(entry.path);
    }
    changed.push(...pending);
    check(
      !changed.length,
      "Fichiers absents, modifiés ou supplémentaires (SHA-256) · " + changed.join(" · "),
    );
  }
  const digest = await fingerprint(bytes);
  if (expected)
    check(
      digest === expected.trim().toLowerCase(),
      "L’empreinte globale diffère. Aucune copie ouverte.",
    );
  const raw = parse(list);
  const entries =
    record(raw) && version && raw.version === version ? raw.entries : !version ? raw : undefined;
  check(
    Array.isArray(entries) &&
      entries.length >= 1 &&
      entries.length <= MAX_THREADS &&
      entries.length + 1 === files.size,
    "L’index ne correspond pas au contenu du ZIP.",
  );
  let theme: Theme | undefined;
  if (version === 3) {
    check(
      record(raw) && (raw.theme === "dark" || raw.theme === "light" || raw.theme === "system"),
      "Thème de la sauvegarde invalide.",
    );
    theme = raw.theme;
  }
  const copies: Copy[] = [];
  for (const [i, entry] of entries.entries()) {
    if (i % 16 === 0) {
      onProgress?.(i, entries.length);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    signal?.throwIfAborted();
    check(record(entry) && typeof entry.file === "string" && entry.file.endsWith(".md"));
    check(!version || entry.file === "discussion-" + (i + 1) + ".md");
    const data = files.get(entry.file);
    check(data, "Discussion absente ou répétée.");
    files.delete(entry.file);
    const text = decode(data);
    if (version >= 2) {
      check(validGroup(entry.group), "Référence de projet incohérente.");
      copies.push({ text, group: entry.group });
    } else copies.push({ text });
  }
  onProgress?.(entries.length, entries.length);
  signal?.throwIfAborted();
  return { version, copies, digest, ...(theme ? { theme } : {}) };
}
export const groupsOf = (library: Library) =>
  Array.from(new Set(library.copies.flatMap((c) => (c.group ? [c.group] : []))));
export function simulate(
  library: Library,
  links: Record<string, string>,
  projects: readonly { id: string; locked?: boolean; archived?: boolean }[],
  useAppearance: boolean,
  theme: Theme,
) {
  const groups = groupsOf(library);
  const selected = groups.map((g) => links[g]).filter((v): v is string => !!v);
  const missing = selected.filter(
    (v) => !projects.some((p) => p.id === v && !p.locked && !p.archived),
  ).length;
  const clashes = selected.length - new Set(selected).size;
  return {
    count: library.copies.length,
    missing,
    clashes,
    unbound: groups.length - selected.length,
    themeConflict: !!library.theme && useAppearance && library.theme !== theme,
    ready: library.version !== 0 && !missing && !clashes,
  };
}
