import type { MissionFiles } from "@moonagentic/protocol";
// Shared changes belong to the folder. They do not prove which agent wrote them.
export function compareFiles({ sides, shared }: MissionFiles) {
  const [a, b] = sides;
  if (!a || !b) throw new Error("Deux missions sont nécessaires.");
  const partial = sides.some((s) => s.unavailable || s.omitted > 0);
  const directory = (p: string) => p.split("/").slice(0, -1).join("/");
  const paths = (side: typeof a) => [...new Set([...side.paths, ...(shared ? [] : side.changes)])];
  const left = paths(a),
    right = new Set(paths(b));
  const dirs = new Set([...right].map(directory));
  const common = left.filter((p) => right.has(p));
  const close = [...new Set(left.map(directory).filter((d) => dirs.has(d)))];
  const caseRisk = left.some((p) =>
    [...right].some((q) => p !== q && p.toLowerCase() === q.toLowerCase()),
  );
  const readOnly = a.readOnly || b.readOnly;
  const reason = readOnly
    ? "Lecture seule déclarée. Une écriture reste possible si le plan change."
    : common.length
      ? shared
        ? "Même fichier et dossier partagé. Les écritures peuvent se remplacer."
        : "Même chemin dans des dossiers séparés. Une fusion pourra nécessiter une résolution."
      : caseRisk
        ? "Certains noms ne diffèrent que par la casse. Selon le disque, ils peuvent désigner le même fichier."
        : close.length
          ? "Fichiers voisins. Vérifie les dépendances dans le même dossier."
          : !left.length || !right.size
            ? "Périmètre incomplet. Renseigne les chemins envisagés."
            : "Aucun chemin commun observé sur ce périmètre.";
  return { common, close, partial, caseRisk, reason };
}
