import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";

const FILE_LIMIT = 8;
const SIZE_LIMIT = 8 * 1024 * 1024;
const TEXT_LIMIT = 45000;
const outside = "Fichier hors du projet choisi. Sélectionne son projet ou retire-le.";
const changed = "Sélection modifiée ou expirée. Rouvre l’aperçu.";
export interface NativeOffer {
  id: string;
  source: "files" | "text";
  count: number;
  until: number;
}
type Selection = NativeOffer & { files: string[]; text: string; error?: string };

const inside = (base: string, file: string) => {
  const relative = path.relative(base, file);
  if (
    !relative ||
    path.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(".." + path.sep)
  )
    throw Error(outside);
  return relative.split(path.sep).join("/");
};
const safePath = (file: string) =>
  path.isAbsolute(file) && !/^[/\\]{2}/.test(file) && !/[\0\r\n]/.test(file);
function imageType(b: Buffer) {
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP")
    return "image/webp";
}
async function fromDisk(file: string, dir: string, remaining: number) {
  if (!safePath(file) || !safePath(dir)) throw Error(outside);
  const relative = inside(dir, file);
  if (
    /(^|\/)(\.git|\.env(?:\..*)?|\.ssh|\.gnupg|\.npmrc|id_rsa)(\/|$)|\.(key|pem|pfx)$/i.test(
      relative,
    ) ||
    relative.includes(":")
  )
    throw Error("Fichier privé ou chemin non pris en charge.");
  const root = await realpath(dir);
  const target = await realpath(file);
  inside(root, target);
  if (path.relative(path.join(root, relative), target) !== "") throw Error(outside);
  const first = await lstat(target);
  if (!first.isFile() || first.nlink !== 1) throw Error("Choisis un fichier local simple.");
  if (first.size > remaining) throw Error("Limite de 8 Mio pour la sélection.");
  const handle = await open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const fresh = await handle.stat();
    if (
      !fresh.isFile() ||
      fresh.dev !== first.dev ||
      fresh.ino !== first.ino ||
      fresh.size !== first.size ||
      (await realpath(file)) !== target
    )
      throw Error(changed);
    const bytes = Buffer.alloc(fresh.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!read.bytesRead) throw Error(changed);
      offset += read.bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== fresh.size || after.mtimeMs !== fresh.mtimeMs || after.nlink !== 1)
      throw Error(changed);
    return { relative, bytes };
  } finally {
    await handle.close();
  }
}

/** Only an explicit native action creates this slot. The renderer gets an opaque id,
 * never an API that can read a path or poll the clipboard. */
export class NativeDraft {
  private entry?: Selection;
  private timer?: ReturnType<typeof setTimeout>;
  private put(files: string[], text: string, source: NativeOffer["source"], error?: string) {
    this.clear();
    const id = randomUUID();
    this.entry = {
      id,
      files,
      text,
      source,
      count: source === "text" ? 1 : files.length,
      until: Date.now() + 300000,
      error,
    };
    this.timer = setTimeout(() => this.clear(id), 300000);
    this.timer.unref();
    return this.offer()!;
  }
  text(value: string) {
    const valid = !!value.trim() && value.length <= TEXT_LIMIT && !value.includes("\0");
    return this.put(
      [],
      valid ? value : "",
      "text",
      valid ? undefined : "Choisis un texte de 1 à 45 000 caractères.",
    );
  }
  files(paths: string[]) {
    const valid =
      paths.length > 0 &&
      paths.length <= FILE_LIMIT &&
      paths.every((p) => p.length <= 32768 && safePath(p));
    return this.put(
      valid ? [...new Set(paths)] : [],
      "",
      "files",
      valid ? undefined : "Choisis de un à huit fichiers locaux.",
    );
  }
  clear(id?: string) {
    if (id && this.entry?.id !== id) return;
    clearTimeout(this.timer);
    this.entry = undefined;
  }
  offer(): NativeOffer | undefined {
    const e = this.entry;
    if (e && e.until > Date.now())
      return { id: e.id, source: e.source, count: e.count, until: e.until };
  }
  async inspect(
    id: string,
    projectId: string,
    resolve: (id: string) => Promise<string | undefined>,
    expected?: string,
  ) {
    const entry = this.entry;
    if (!entry || this.offer()?.id !== id) return { error: changed };
    if (entry.error) return { error: entry.error };
    try {
      const root = await resolve(projectId);
      if (!root) throw Error("Projet verrouillé ou indisponible.");
      const hash = createHash("sha256").update(JSON.stringify([id, root, projectId, entry.text]));
      const parts: string[] = [];
      const files: { name: string; type: string; size: number; image?: Uint8Array }[] = [];
      let remaining = SIZE_LIMIT;
      for (const file of entry.files) {
        const { relative, bytes } = await fromDisk(file, root, remaining);
        remaining -= bytes.length;
        hash.update(JSON.stringify([relative, bytes.length])).update(bytes);
        const type = imageType(bytes);
        if (type)
          files.push({ name: relative, type, size: bytes.length, image: Uint8Array.from(bytes) });
        else {
          if (bytes.includes(0))
            throw Error("Format pris en charge · texte UTF-8 ou image PNG, JPEG, WebP.");
          let body: string;
          try {
            body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          } catch {
            throw Error("Le texte doit être enregistré en UTF-8.");
          }
          files.push({ name: relative, type: "text/plain", size: bytes.length });
          parts.push("Fichier · " + relative + "\n" + body);
        }
      }
      const text = entry.text || parts.join("\n\n");
      if (text.length > TEXT_LIMIT)
        throw Error("Limite de 45 000 caractères pour le texte. Choisis un extrait.");
      const fingerprint = hash.digest("hex");
      if (
        (expected !== undefined && expected !== fingerprint) ||
        (await resolve(projectId)) !== root ||
        this.offer()?.id !== id
      )
        throw Error(changed);
      return { text, files, fingerprint };
    } catch (e) {
      return {
        error:
          e instanceof Error && !("code" in e)
            ? e.message
            : "Lecture impossible. Vérifie le fichier et ses droits.",
      };
    }
  }
}
export function sharedPaths(argv: string[], packaged: boolean) {
  const marker = argv.indexOf("--share");
  const paths =
    marker >= 0
      ? argv.slice(marker + 1)
      : packaged
        ? argv.slice(1).filter((a) => !a.startsWith("-") && safePath(a))
        : [];
  return paths.length ? paths : undefined;
}
