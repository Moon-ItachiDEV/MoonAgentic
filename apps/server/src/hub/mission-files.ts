import { realpath } from "node:fs/promises";
import type { ClientMessage, FileAssignment, MissionFiles } from "@moonagentic/protocol";
import { observePaths } from "../git.ts";
import type { DispatchHost } from "./dispatch.ts";
import { section } from "./mission-notes.ts";

type Host = Pick<DispatchHost, "store" | "folderOf" | "lockedThread">;
type Request = Extract<ClientMessage, { type: "thread.missionFiles" }>;
const normalize = (p: string) => {
  const name = p.replaceAll("\\", "/").replace(/^\.\//, "");
  if (
    /^[a-z]:/i.test(name) ||
    [...name].some((c) => c.charCodeAt(0) < 32) ||
    name.split("/").some((part) => !part || part === ".." || part === ".")
  )
    throw new Error("Indique un chemin relatif au dossier du projet par ligne.");
  return name;
};
export async function missionFiles(
  host: Host,
  { threadId, other, change }: Request,
): Promise<MissionFiles> {
  const { store } = host;
  const project = store.projectOfThread(threadId);
  const inspect = (id: string) => {
    const t = store.getThread(id);
    if (!project || !t || t.archived || t.projectId !== project || host.lockedThread(id))
      throw new Error("Cette mission n’est plus disponible dans ce projet.");
    const source = t.worksIn ? store.getThread(t.worksIn) : t;
    if (!source || source.projectId !== project || host.lockedThread(source.id))
      throw new Error("Dossier inaccessible.");
    const folder = host.folderOf(project, id);
    return {
      id,
      folder,
      branch: source.workspace?.branch,
      base: source.workspace?.base ?? "HEAD",
      unprepared: Boolean(source.workspace && !source.workspace.base),
    };
  };
  if (threadId === other) throw new Error("Choisis deux missions différentes.");
  const pair = [inspect(threadId), inspect(other)];
  const at = Date.now();
  const found = await Promise.all(
    pair.map(async (t) => {
      const resolved = await realpath(t.folder).catch(() => undefined);
      if (resolved && !t.unprepared) {
        try {
          return { resolved, ...(await observePaths(t.folder, t.base)), unavailable: false };
        } catch {
          /* Offline or unversioned folder: show only declared paths. */
        }
      }
      return { resolved, changes: [], omitted: 0, unavailable: true };
    }),
  );
  const sides = store.transaction(() =>
    pair.map((t, i) => {
      if (JSON.stringify(inspect(t.id)) !== JSON.stringify(t))
        throw new Error("Le dossier a changé. Actualise la comparaison.");
      const saved = section<FileAssignment>(store, t.id, "files", {
        readOnly: false,
        paths: [],
        note: "",
      });
      let value = saved.value;
      let expected = saved.revision;
      if (change) {
        const edit = change[i]!;
        if (edit.id !== t.id) throw new Error("La sélection a changé. Vérifie les deux missions.");
        value = {
          paths: [...new Set(edit.paths.map(normalize))],
          readOnly: edit.readOnly,
          note: edit.note,
        };
        expected = saved.save(value, edit.expected);
      }
      const { changes, omitted, unavailable } = found[i]!;
      return { ...value, expected, id: t.id, branch: t.branch, changes, omitted, unavailable };
    }),
  );
  return { at, shared: found[0]!.resolved === found[1]!.resolved && !!found[0]!.resolved, sides };
}
