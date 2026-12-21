import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  type ClientMessage,
  MAX_RESTORE_FILES,
  type RestoreFile,
  type RestorePreview,
  type RestoreSource,
  type Workspace,
} from "@moonagentic/protocol";
import {
  currentBranch,
  git,
  restoreSelectedPaths,
  workingTrees,
  workingBytes,
  keepWorkingBytes,
} from "../git.ts";
import { undoneRef } from "./helpers.ts";
import type { RestoreHost } from "./restore.ts";

const bytesRef = (id: string, at: number) => `refs/moonagentic/${id}/bytes-${at}`;
const indexRef = (id: string, at: number) => `refs/moonagentic/${id}/index-${at}`;
const oid = /^[a-f0-9]{40,64}$/;
function validFile(file: string) {
  return (
    !!file &&
    !file.includes("\uFFFD") &&
    !path.isAbsolute(file) &&
    !file.split(/[\\/]/).some((s) => s === ".." || s === "." || s.toLowerCase() === ".git")
  );
}
async function entries(dir: string, tree: string) {
  if (!oid.test(tree)) throw new Error("Point de retour invalide.");
  const files = new Map<string, string>();
  for (const line of (await git(dir, ["ls-tree", "-r", "-z", tree])).split("\0")) {
    if (!line) continue;
    const hit = /^(\d+) (?:blob|commit) ([a-f0-9]+)\t(.+)$/s.exec(line);
    if (!hit || !validFile(hit[3]!))
      throw new Error("Un nom de fichier ne peut pas être représenté dans l’aperçu.");
    files.set(hit[3]!, hit[1] + ":" + hit[2]);
  }
  return files;
}
function directoryOnlyHasTracked(
  dir: string,
  rel: string,
  disk: ReadonlyMap<string, string>,
  goalFiles: ReadonlyMap<string, string>,
): boolean {
  const full = path.join(dir, rel);
  const items = readdirSync(full);
  if (!items.length) return false;
  for (const name of items) {
    const childRel = rel + "/" + name;
    const childInfo = lstatSync(path.join(full, name), { throwIfNoEntry: false });
    if (!childInfo || childInfo.isSymbolicLink()) return false;
    if (childInfo.isDirectory()) {
      if (!directoryOnlyHasTracked(dir, childRel, disk, goalFiles)) return false;
    } else if (!disk.has(childRel) || goalFiles.has(childRel)) {
      return false;
    }
  }
  return true;
}
function ensureAvailable(
  dir: string,
  file: string,
  disk: ReadonlyMap<string, string>,
  goalFiles: ReadonlyMap<string, string>,
) {
  // An ignored file is outside the saved tree. Never overwrite one or
  // traverse a symlink in a parent directory to put a tracked file back.
  // A tracked file or directory being removed by this restore may change type.
  const parts = file.split("/");
  let here = dir;
  let rel = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    here = path.join(here, part);
    rel = rel ? rel + "/" + part : part;
    const info = lstatSync(here, { throwIfNoEntry: false });
    if (!info) break;
    const blocked = () => {
      throw new Error(
        "Un fichier ignoré ou un dossier bloque le retour de " +
          file +
          ". Mets-le à l’abri avant de réessayer.",
      );
    };
    if (info.isSymbolicLink()) blocked();
    if (i < parts.length - 1) {
      if (!info.isDirectory()) {
        if (!(disk.has(rel) && !goalFiles.has(rel))) blocked();
        break;
      }
    } else {
      if (!info.isDirectory()) blocked();
      const prefix = rel + "/";
      const hasTracked = [...disk.keys()].some((k) => k.startsWith(prefix));
      if (!hasTracked || !directoryOnlyHasTracked(dir, rel, disk, goalFiles)) blocked();
    }
  }
}
const stale = () =>
  new Error("Le point de retour, les fichiers ou l’index ont changé. Actualise l’aperçu.");
async function copiesOf(dir: string, id: string) {
  const prefix = `refs/moonagentic/${id}/undone-`;
  const refs = await git(dir, ["for-each-ref", "--format=%(refname)", `refs/moonagentic/${id}/`]);
  return refs
    .split(/\r?\n/)
    .filter((s) => s.startsWith(prefix))
    .map((s) => Number(s.slice(prefix.length)))
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => b - a);
}
type Target = { target: string; nextIndex: string; source: RestoreSource; raw?: string };
async function goal(
  host: RestoreHost,
  id: string,
  dir: string,
  copies: number[],
  headTree: string,
  source?: RestoreSource,
): Promise<Target | undefined> {
  if (!source) {
    if (!copies[0]) return;
    source = { kind: "copy", at: copies[0] };
  }
  if (source.kind === "turn") {
    const item = host.store.getItem(id, source.itemId);
    if (item?.kind !== "user" || !item.checkpoint)
      throw new Error("Ce message n’a plus de point de retour.");
    return { target: item.checkpoint, nextIndex: headTree, source };
  }
  const at = source.at;
  if (!copies.includes(at)) throw new Error("Cette copie n’existe plus.");
  const resolve = (ref: string) =>
    git(dir, ["rev-parse", "--verify", ref + "^{tree}"]).then((s) => s.trim());
  // Old backups contain the working files only. Keep the index untouched.
  const target = await resolve(undoneRef(id, at));
  const nextIndex = await resolve(indexRef(id, at)).catch(() => "");
  // A legacy copy may have no index or raw snapshot. Never silently downgrade a
  // newer one if a ref disappeared or was retargeted outside this process.
  const scope = scopes(host, id)[at];
  const saved = scope?.find((key) => key.startsWith("snapshot:"));
  const raw = await resolve(bytesRef(id, at)).catch(() => "");
  if (saved && saved !== snapshotKey(target, nextIndex, raw))
    throw new Error("La copie de récupération est incomplète ou a changé.");
  return { target, nextIndex, source, raw };
}
function scopes(host: RestoreHost, id: string) {
  return host.store.recordSetting(
    "recoveryPaths:" + id,
    (v): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string"),
  );
}
const snapshotKey = (work: string, index: string, bytes = "") =>
  `snapshot:${work}:${index}:${bytes}`;
const pathKey = (file: string) => createHash("sha256").update(file).digest("hex");
async function inspect(host: RestoreHost, id: string, ws: Workspace, requested?: RestoreSource) {
  const dir = ws.path;
  const [branch, revision, copies] = await Promise.all([
    currentBranch(dir),
    git(dir, ["rev-parse", "HEAD", "HEAD^{tree}"]),
    copiesOf(dir, id),
  ]);
  if (branch !== ws.branch)
    throw new Error("La branche du dossier a changé. Reviens sur la branche du fil.");
  const [head, tree] = revision.trim().split(/\r?\n/);
  if (!head || !tree) throw new Error("Aucun commit de référence.");
  const wanted = await goal(host, id, dir, copies, tree, requested);
  if (!wanted) return { copies };
  const { work, index } = await workingTrees(dir);
  const { target, source } = wanted;
  const nextIndex = wanted.nextIndex || index;
  const cache = new Map<string, Promise<Map<string, string>>>();
  const list = (key: string) => {
    let files = cache.get(key);
    if (!files) {
      files = entries(dir, key);
      cache.set(key, files);
    }
    return files;
  };
  const [base, disk, stage, goalFiles, goalIndex, stats, names] = await Promise.all([
    list(tree),
    list(work),
    list(index),
    list(target),
    list(nextIndex),
    git(dir, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--numstat",
      "--no-renames",
      "-z",
      work,
      target,
    ]),
    git(dir, [
      "-c",
      "diff.renames=true",
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--name-status",
      "--find-renames",
      "-z",
      work,
      target,
    ]),
  ]);
  const binary = new Set(
    stats
      .split("\0")
      .filter((s) => s.startsWith("-\t-\t"))
      .map((s) => s.slice(4)),
  );
  const moves = new Map<string, string>();
  const parts = names.split("\0");
  for (let i = 0; i < parts.length;) {
    const change = parts[i++]!;
    const from = parts[i++];
    if (change.startsWith("R") && from) moves.set(parts[i++]!, from);
    else if (change.startsWith("C") && from) i++;
  }
  const files: RestoreFile[] = [];
  // Undo only the paths the original operation touched. In particular a
  // restored .gitignore can expose an unrelated, previously ignored file.
  const allowed = source.kind === "copy" ? scopes(host, id)[source.at] : undefined;
  const scope = allowed ? new Set(allowed) : undefined;
  const unfiltered = wanted.raw ? await list(wanted.raw) : new Map<string, string>();
  const all = new Set([...disk.keys(), ...goalFiles.keys(), ...stage.keys(), ...goalIndex.keys()]);
  for (const file of all) {
    const current = disk.get(file) ?? null,
      proposed = goalFiles.get(file) ?? null;
    const staged = stage.get(file) ?? null,
      after = goalIndex.get(file) ?? null;
    if (current === proposed && staged === after && !unfiltered.has(file)) continue;
    if (scope && !scope.has(pathKey(file))) continue;
    if (source.kind === "copy" && !scope && !proposed) continue;
    if ([current, proposed, staged, after].some((f) => f?.startsWith("160000:")))
      throw new Error("Un sous-module a changé. Rétablis-le séparément avant ce retour.");
    if (!current && proposed) ensureAvailable(dir, file, disk, goalFiles);
    const from = moves.get(file);
    files.push({
      path: file,
      ...(from ? { from } : {}),
      current,
      proposed,
      staged,
      nextIndex: after,
      local: current !== staged,
      inIndex: staged !== (base.get(file) ?? null),
      binary: binary.has(file),
    });
  }
  const bytes = await workingBytes(
    dir,
    files.filter((f) => /^100(?:644|755):/.test(f.current ?? "")).map((f) => f.path),
  );
  const exact: [string, string][] = [];
  const now = new Map(bytes);
  const changes = files.filter((f) => {
    const goal = unfiltered.get(f.path);
    if (!goal || !f.proposed) return true;
    // Show physical blob ids on recovery so a change of line endings alone
    // remains selectable, without misreporting a normal checkout as staged.
    const blob = goal.split(":")[1]!;
    exact.push([f.path, blob]);
    f.proposed = f.proposed.split(":")[0] + ":" + blob;
    if (f.current && now.has(f.path)) f.current = f.current.split(":")[0] + ":" + now.get(f.path);
    return f.current !== f.proposed || f.staged !== f.nextIndex;
  });
  const expected = createHash("sha256")
    .update(
      JSON.stringify([
        id,
        source,
        dir,
        head,
        branch,
        index,
        work,
        target,
        nextIndex,
        bytes,
        wanted.raw,
      ]),
    )
    .digest("hex");
  return {
    copies,
    source,
    files: changes,
    expected,
    work,
    index,
    target,
    nextIndex,
    head,
    bytes,
    exact,
    disk,
    goalFiles,
  };
}

export async function previewRestore(
  host: RestoreHost,
  threadId: string,
  source?: RestoreSource,
): Promise<RestorePreview> {
  const thread = host.requireLiveThread(threadId);
  if (!thread.workspace?.base || !["idle", "error"].includes(thread.status))
    throw new Error("Attends la fin du tour dans la copie de travail.");
  const plan = await inspect(host, threadId, thread.workspace, source);
  if (!plan.source) return { copies: plan.copies, files: [] };
  // Going back to a message takes every file with it: only their list is cut short here.
  const omitted = plan.files.length - MAX_RESTORE_FILES;
  return {
    copies: plan.copies,
    source: plan.source,
    files: plan.files.slice(0, MAX_RESTORE_FILES),
    ...(omitted > 0 ? { omitted } : {}),
    expected: plan.expected,
  };
}
/** All recovery refs are kept before changing any path. No ref is
 * pushed or displayed as a message. The thread's normal cleanup owns them. */
export async function protect(
  host: RestoreHost,
  id: string,
  ws: Workspace,
  source: RestoreSource,
  expected: string,
  paths?: string[],
) {
  const plan = await inspect(host, id, ws, source);
  if (!plan.expected || plan.expected !== expected) throw stale();
  const at = Math.max(Date.now(), (plan.copies[0] ?? 0) + 1);
  const affected = paths ?? plan.files.map((f) => f.path);
  const known = new Map(plan.files.map((f) => [f.path, f]));
  if (!affected.every((file) => known.has(file))) throw stale();
  const selected = new Set(affected);
  // A full return takes along whatever a folder replaces: only a selection can miss some.
  for (const file of paths ?? []) {
    const f = known.get(file);
    if (!f || f.current || !f.proposed || !plan.disk || !plan.goalFiles) continue;
    const parts = f.path.split("/");
    let prefix = "";
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? prefix + "/" + parts[i]! : parts[i]!;
      if (plan.disk.has(prefix) && !plan.goalFiles.has(prefix) && !selected.has(prefix)) {
        throw new Error(
          "Sélectionne aussi les fichiers remplacés par ce dossier pour restaurer " + f.path + ".",
        );
      }
    }
    const dirPrefix = f.path + "/";
    for (const existing of plan.disk.keys()) {
      if (
        existing.startsWith(dirPrefix) &&
        !plan.goalFiles.has(existing) &&
        !selected.has(existing)
      )
        throw new Error(
          "Sélectionne aussi les fichiers remplacés par ce dossier pour restaurer " + f.path + ".",
        );
    }
  }
  const prevScopes = scopes(host, id);
  const bytes = await keepWorkingBytes(
    ws.path,
    bytesRef(id, at),
    plan.bytes.filter(([file]) => selected.has(file)),
  );
  const rollback = async () => {
    host.store.setSetting("recoveryPaths:" + id, prevScopes);
    await git(ws.path, ["update-ref", "-d", undoneRef(id, at)]).catch(() => undefined);
    await git(ws.path, ["update-ref", "-d", indexRef(id, at)]).catch(() => undefined);
    await git(ws.path, ["update-ref", "-d", bytesRef(id, at)]).catch(() => undefined);
  };
  try {
    await git(ws.path, ["update-ref", indexRef(id, at), plan.index, ""]);
    host.store.setSetting("recoveryPaths:" + id, {
      ...prevScopes,
      [at]: [snapshotKey(plan.work, plan.index, bytes), ...affected.map(pathKey)],
    });
    await git(ws.path, ["update-ref", undoneRef(id, at), plan.work, ""]);
    const now = await workingTrees(ws.path);
    if (
      now.work !== plan.work ||
      now.index !== plan.index ||
      (await currentBranch(ws.path)) !== ws.branch ||
      (await git(ws.path, ["rev-parse", "HEAD"])).trim() !== plan.head
    )
      throw stale();
  } catch (error) {
    await rollback();
    throw error;
  }
  return plan;
}
export async function restoreFiles(
  host: RestoreHost,
  message: Extract<ClientMessage, { type: "thread.restoreFiles" }>,
) {
  const { threadId: id, source, paths, expected } = message;
  const ws = host.requireLiveThread(id).workspace;
  if (!ws?.base) throw new Error("Ce fil n’a pas de copie isolée.");
  await host.exclusive(id, "Attends la fin de la restauration.", async () => {
    await host.parkSession(id);
    const plan = await protect(host, id, ws, source, expected, paths);
    const picked = new Set(paths);
    const selected = plan.files.filter((f) => picked.has(f.path));
    if (selected.length !== picked.size || !selected.length) throw stale();
    const work = selected.filter((f) => f.current !== f.proposed).map((f) => f.path);
    // A selected turn restores only working files. Reinstating a recovery
    // copy can also restore its original staging on the selected paths.
    const index =
      source.kind === "copy"
        ? selected.filter((f) => f.staged !== f.nextIndex).map((f) => f.path)
        : [];
    if (!work.length && !index.length) throw new Error("Rien à restaurer dans cette sélection.");
    await host.forgetSession(id);
    await restoreSelectedPaths(ws.path, plan, work, index);
  });
}
