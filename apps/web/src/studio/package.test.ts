import { it, expect } from "vitest";
import { safeCopy } from "./package.ts";

it.each([
  '"C:\\Projets privés\\Équipe Lyon\\Maquette confidentielle.html"',
  '"/Users/Jeanne Martin/Dossier équipe/Guide interne.pdf"',
  "« /home/author/Plan stratégique/Note interne.txt »",
  "'\\\\serveur\\Partage privé\\Rapport financier.docx'",
  "`/mnt/data/Étude confidentielle.pdf`",
  '"~/Archives 2026/Bilan interne.pdf"',
])("keeps the public sentence without disclosing quoted paths containing spaces (%s)", (file) => {
  const publicCopy = safeCopy("Voir " + file + " puis comparer les cartes.");
  expect(publicCopy).toMatch(/^Voir .*masqu.* puis comparer les cartes\.$/);
  expect(publicCopy).not.toMatch(
    /Jeanne|privés?|interne|Lyon|confidentielle|stratégique|financier|2026|serveur|\.html|\.docx|\.pdf|\.txt/i,
  );
});

it("masks sensitive text after normalizing directional marks and does not change ordinary prose", () => {
  const publicCopy = safeCopy("Note\njeton to\u202eken=secret-local\nhttps://example.invalid");
  expect(publicCopy).not.toMatch(/secret-local|example|https|token=/);
  expect(safeCopy("Note claire\nDeuxième ligne.")).toBe("Note claire\nDeuxième ligne.");
});

it("keeps the date a capture is named after, and figures written with a slash", () => {
  for (const text of [
    "Copie du 21/12/2026 20:32:05",
    "Copy from 12/21/2026, 8:32:05 PM",
    "Étape 1/2, puis 2/2.",
    "Retour du 03/01 (24/24)",
  ])
    expect(safeCopy(text)).toBe(text);
});

it.each(["/2026/12/21/", "releves/2026/12", "2026/12/21/bilan.pdf", "C:/12/21", "12/21/../prive"])(
  "still masks a folder named after a date (%s)",
  (path) => {
    expect(safeCopy(`Voir ${path} demain`)).toMatch(/^Voir \S*\[référence masquée\] demain$/);
  },
);
