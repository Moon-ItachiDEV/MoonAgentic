import type { Project } from "@moonagentic/protocol";
import { useState } from "react";
import { readTheme } from "../theme.ts";
import { type Library, type Profile, groupsOf, simulate } from "./archive.ts";

export function ProfileText({
  library,
  profile,
  projects,
}: {
  library: Library;
  profile?: Profile;
  projects: Project[];
}) {
  const [index, show] = useState(0);
  const copy = library.copies[index]!;
  const count = library.copies.length;
  const current = profile && copy.group && profile.links[copy.group];
  const reference = current
    ? projects.find((p) => p.id === current && !p.locked && !p.archived)?.name
    : undefined;
  const theme = profile?.useAppearance ? library.theme : undefined;
  const color =
    theme === "dark"
      ? { background: "#171719", color: "#f5f5f5" }
      : theme === "light"
        ? { background: "#fff", color: "#202024" }
        : undefined;
  return (
    <section className="detail-card">
      <h4>
        Lecture seule · {count} {count === 1 ? "fil" : "fils"}
      </h4>
      <p>
        {library.version
          ? `Format ${library.version} · empreintes SHA-256 vérifiées`
          : "Ancien export · CRC uniquement. Lecture possible, import désactivé."}
      </p>
      <p>
        {library.version >= 2 ? "Groupes de projets inclus." : "Sans références de projets."}{" "}
        {library.theme ? "Thème inclus." : "Sans réglages."} Les sessions d’agents, pièces jointes,
        droits et clés ne sont pas restaurés.
      </p>
      <details>
        <summary>Empreinte du fichier ZIP</summary>
        <code style={{ overflowWrap: "anywhere" }}>{library.digest}</code>
      </details>
      {count > 1 && (
        <label>
          Discussion sauvegardée
          <select value={index} onChange={(e) => show(Number(e.target.value))}>
            {library.copies.map((c, i) => (
              <option value={i} key={i}>
                Fil {i + 1}
                {c.group ? " · Groupe " + c.group : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      {copy.group && (
        <strong>
          Groupe {copy.group}
          {current ? " · " + (reference ?? "projet indisponible") : ""}
        </strong>
      )}
      <pre
        tabIndex={0}
        aria-label="Contenu en lecture seule"
        style={{
          ...color,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          maxHeight: "35dvh",
          overflow: "auto",
          padding: 10,
          borderRadius: 8,
        }}
      >
        {copy.text}
      </pre>
    </section>
  );
}

export function Passphrase({
  phrase,
  set,
  creating = false,
}: {
  phrase: string;
  set: (p: string) => void;
  creating?: boolean;
}) {
  return (
    <label>
      Phrase de lecture{creating ? " · 12 caractères minimum" : ""}
      <input
        type="password"
        autoComplete={creating ? "new-password" : "off"}
        maxLength={256}
        value={phrase}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
}

export function ImportPlan({
  library,
  projects,
  busy,
  submit,
}: {
  library: Library;
  projects: Project[];
  busy: boolean;
  submit: (p: Profile, phrase: string) => void;
}) {
  const [links, link] = useState<Record<string, string>>({});
  const [useAppearance, choose] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [phrase, set] = useState("");
  const [group, select] = useState(groupsOf(library)[0]);
  const result = simulate(library, links, projects, useAppearance, readTheme());
  const groups = groupsOf(library);
  if (!library.version) return null;
  return (
    <section className="detail-card">
      <h4>Préparer un nouveau profil</h4>
      <p>
        Les références sont des repères locaux. Elles n’ajoutent aucun fil aux projets et
        n’autorisent aucun accès. Tu peux conserver les groupes sans les relier.
      </p>
      {group !== undefined && (
        <>
          <label>
            Groupe à relier
            <select value={group} disabled={busy} onChange={(e) => select(Number(e.target.value))}>
              {groups.map((g) => (
                <option key={g} value={g}>
                  Groupe {g}
                  {links[g] ? " · relié" : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            Référence sur ce poste
            <select
              value={links[group] ?? ""}
              disabled={busy}
              onChange={(e) => {
                link({ ...links, [group]: e.target.value });
                setReviewed(false);
              }}
            >
              <option value="">Aucune</option>
              {projects
                .filter((p) => !p.locked && !p.archived)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
        </>
      )}
      {library.theme && (
        <label className="check-line">
          <input
            type="checkbox"
            checked={useAppearance}
            disabled={busy}
            onChange={(e) => {
              choose(e.target.checked);
              setReviewed(false);
            }}
          />
          Appliquer le thème{" "}
          {library.theme === "dark" ? "sombre" : library.theme === "light" ? "clair" : "système"} à
          la copie
        </label>
      )}
      <button className="b2 soft press" disabled={busy} onClick={() => setReviewed(true)}>
        Simuler l’import
      </button>
      {reviewed && (
        <>
          <div role="status">
            <strong>
              Simulation · {result.count} {result.count === 1 ? "fil" : "fils"} à ajouter au profil
              vierge
            </strong>
            <p>
              Groupes sans lien · {result.unbound}. Conflits de destination · {result.clashes}.
              Projets indisponibles · {result.missing}.
            </p>
            {!!result.clashes && <p>Choisis un projet distinct pour chaque groupe relié.</p>}
            {result.themeConflict && (
              <p>Le thème est différent. Le réglage actuel de l’application reste inchangé.</p>
            )}
            <p>Aucun original remplacé. Aucun appel à un agent.</p>
          </div>
          {result.ready && (
            <>
              <p>
                La copie reste chiffrée dans le stockage de ce navigateur jusqu’à sa suppression.
                Conserve ta phrase de lecture. Elle ne peut pas être récupérée.
              </p>
              <Passphrase phrase={phrase} set={set} creating />
              <button
                className="b2 ink press"
                disabled={busy || phrase.trim().length < 12}
                onClick={() => submit({ library, links, useAppearance }, phrase)}
              >
                Importer dans un profil vierge
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
