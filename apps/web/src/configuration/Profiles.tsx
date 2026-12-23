import type { AgentInfo, ProjectSetup, RouteKind, ServerMessage } from "@moonagentic/protocol";
import {
  available,
  CONVENTIONS,
  parseProfile,
  portableProfile,
  routeLabel,
  type ProjectProfile,
  type Convention,
  type Routes,
  type Substitutions,
} from "@moonagentic/protocol/project-profile";
import { useState } from "react";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";

type Preview = Extract<ServerMessage, { type: "profilePreview" }>;
type Props = {
  projectId: string;
  setup: ProjectSetup;
  own: Routes;
  agents: AgentInfo[];
  onChange: (current: Preview) => void;
};
function save(raw: string) {
  const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "profil-moonagentic.json";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export function ProjectProfiles(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="b2 soft press" onClick={() => setOpen(true)}>
        Profils de projet
      </button>
      {open && <Profiles {...props} key={props.projectId} close={() => setOpen(false)} />}
    </>
  );
}

function Profiles(props: Props & { close: () => void }) {
  const source = portableProfile(props.own, props.setup);
  const [raw, setRaw] = useState("");
  const [choices, setChoices] = useState<Substitutions>({});
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = (text: string) => {
    setRaw(text);
    setChoices({});
    setPreview(undefined);
    setError("");
  };
  let profile: ProjectProfile | undefined;
  let invalid: string | undefined;
  if (raw.trim()) {
    try {
      profile = parseProfile(raw);
    } catch (e) {
      invalid = (e as Error).message;
    }
  }
  const options = props.agents
    .filter((a) => a.available)
    .flatMap((a) => [
      { agentId: a.id },
      ...(a.models ?? []).map((m) => ({ agentId: a.id, model: m.id })),
    ]);
  async function check(expected?: string) {
    if (!profile || busy) return;
    setBusy(true);
    setError("");
    try {
      const answer = await connection.ask({
        type: "project.profile",
        projectId: props.projectId,
        requestId: newId(),
        profile: JSON.stringify(profile),
        choices,
        ...(expected ? { expected } : {}),
      });
      setPreview(answer);
      if (answer.applied) props.onChange(answer);
    } catch (e) {
      setError((e as Error).message);
      setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }
  const choose = (role: RouteKind, index: string) => {
    const next = { ...choices };
    delete next[role];
    if (index) next[role] = options[Number(index)] ?? null;
    setChoices(next);
    setPreview(undefined);
  };
  const changed =
    preview && (preview.changes.routes.length > 0 || preview.changes.added.length > 0);
  return (
    <Sheet open tall onClose={props.close} title="Profils de projet">
      <div className="detail-page">
        <p>
          Les rôles par type de travail et les conventions choisies sont réutilisables. Les skills
          et commandes sont des références à vérifier sur place. Aucune commande ne sera exécutée.
        </p>
        <ExportProfile key={JSON.stringify(source)} source={source} />
        <h3>Importer</h3>
        <label>
          Ouvrir un profil
          <input
            type="file"
            accept=".json,application/json"
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              e.target.value = "";
              try {
                if (file.size > 64000) throw new Error();
                load(await file.text());
              } catch {
                load("");
                setError("Profil trop long ou illisible.");
              }
            }}
          />
        </label>
        <label>
          Ou coller le JSON du profil
          <textarea
            rows={4}
            maxLength={32000}
            spellCheck={false}
            autoCorrect="off"
            disabled={busy}
            value={raw}
            onChange={(e) => load(e.target.value)}
          />
        </label>
        {invalid && <p role="alert">{invalid}</p>}
        {profile && (
          <>
            <p>
              Dossier, accès, variables privées, connecteurs, mémoires et options locales restent à
              configurer séparément.
            </p>
            {profile.roles.map(({ role, agentId, model }) => (
              <label key={role} className="detail-card">
                <strong>
                  {role} · {agentId ?? "Agent local"} {model}
                </strong>
                {!available(agentId, model, props.agents) && (
                  <span>Indisponible ou inconnu · substitution possible</span>
                )}
                <select
                  disabled={busy}
                  aria-label={"Substitution " + role}
                  value={
                    !Object.hasOwn(choices, role)
                      ? ""
                      : choices[role] === null
                        ? "-1"
                        : String(
                            options.findIndex(
                              (o) => JSON.stringify(o) === JSON.stringify(choices[role]),
                            ),
                          )
                  }
                  onChange={(e) => choose(role, e.target.value)}
                >
                  <option value="">Selon le profil si disponible</option>
                  <option value="-1">Conserver le réglage local</option>
                  {options.map((o, i) => (
                    <option value={i} key={i}>
                      {routeLabel(o)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <button type="button" className="b2 soft press" disabled={busy} onClick={() => check()}>
              Voir les différences
            </button>
            {preview && (
              <section className="detail-card" aria-live="polite">
                <h3>
                  {preview.applied
                    ? "Profil appliqué"
                    : changed
                      ? "Modifications proposées"
                      : "Aucune modification"}
                </h3>
                {preview.changes.routes.map((r) => (
                  <p key={r.role}>
                    {r.role} · {r.before} → {r.after}
                    {r.resetsOptions ? " · réinitialise les options de ce rôle" : ""}
                  </p>
                ))}
                {preview.changes.added.length > 0 && (
                  <>
                    <h4>Ajout en fin de AGENTS.md</h4>
                    <pre>{preview.changes.added.map((text) => "+ - " + text).join("\n")}</pre>
                  </>
                )}
                {preview.changes.skipped.map((s) => (
                  <p key={s}>Ignoré · {s}</p>
                ))}
                {profile.skills.map((s) => (
                  <p key={"s" + s}>
                    Skill {s} ·{" "}
                    {preview.missingSkills.includes(s) ? "absente du projet" : "déjà présente"}
                  </p>
                ))}
                {profile.commands.map((s) => (
                  <p key={"c" + s}>
                    Commande /{s} ·{" "}
                    {preview.missingCommands.includes(s) ? "absente du projet" : "déjà présente"}
                  </p>
                ))}
                {!preview.applied && changed && (
                  <button
                    type="button"
                    className="b2 ink press"
                    disabled={busy}
                    onClick={() => check(preview.fingerprint)}
                  >
                    Appliquer ces changements
                  </button>
                )}
              </section>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button type="button" className="b2 soft press" onClick={props.close}>
          Retour au projet
        </button>
      </div>
    </Sheet>
  );
}
function ExportProfile({ source }: { source: ProjectProfile }) {
  const [out, setOut] = useState<ProjectProfile>(() => ({
    ...source,
    skills: [],
    commands: [],
    conventions: source.conventions.filter((k) => k !== "en" || !source.conventions.includes("fr")),
  }));
  const json = JSON.stringify(out, null, 2);
  return (
    <details className="detail-card">
      <summary>Composer un profil à exporter</summary>
      <p>
        Seuls les noms publics sélectionnés et les conventions du catalogue sont partagés. Une
        valeur nulle désigne un réglage à choisir sur la machine cible.
      </p>
      {(Object.entries(CONVENTIONS) as [Convention, string][]).map(([key, text]) => (
        <label key={key} className="check-line">
          <input
            type="checkbox"
            checked={out.conventions.includes(key)}
            onChange={(e) => {
              const keys = out.conventions.filter(
                (k) =>
                  k !== key &&
                  !(
                    e.target.checked &&
                    ((key === "fr" && k === "en") || (key === "en" && k === "fr"))
                  ),
              );
              setOut({ ...out, conventions: e.target.checked ? [...keys, key] : keys });
            }}
          />
          {text}
        </label>
      ))}
      {(["skills", "commands"] as const).map((field) =>
        source[field].map((name) => (
          <label className="check-line" key={field + name}>
            <input
              type="checkbox"
              checked={out[field].includes(name)}
              onChange={(e) =>
                setOut({
                  ...out,
                  [field]: e.target.checked
                    ? [...out[field], name]
                    : out[field].filter((n) => n !== name),
                })
              }
            />
            {field === "skills" ? "Skill" : "Commande"} · {name}
          </label>
        )),
      )}
      <h4>Fichier intégral à partager</h4>
      <pre>{json}</pre>
      <button type="button" className="b2 soft press" onClick={() => save(json)}>
        Télécharger le profil JSON
      </button>
    </details>
  );
}
