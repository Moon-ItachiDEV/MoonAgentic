import type { RepairCase, ReleaseSummary } from "@moonagentic/protocol/delivery";
import { useState } from "react";
import { connection, newId } from "../connection.ts";
import { assemble, type Evidence, type Change } from "./planner.ts";
import { Link, Synthesis } from "./Record.tsx";

const empty = { sha: "", url: "", when: "" };
function TestRecord({
  title,
  value,
  onEdit,
}: {
  title: string;
  value: Evidence;
  onEdit: (v: Evidence) => void;
}) {
  return (
    <section className="detail-card">
      <h4>{title}</h4>
      <label>
        Révision dans le journal
        <input
          autoCapitalize="off"
          placeholder="SHA complet"
          value={value.sha}
          onChange={(e) => onEdit({ ...value, sha: e.target.value })}
        />
      </label>
      <label>
        Journal du test
        <input
          type="url"
          placeholder="https://…"
          value={value.url}
          onChange={(e) => onEdit({ ...value, url: e.target.value })}
        />
      </label>
      <label>
        Heure locale du test
        <input
          type="datetime-local"
          step="1"
          value={value.when}
          onChange={(e) => onEdit({ ...value, when: e.target.value })}
        />
      </label>
    </section>
  );
}
function EvidenceForm({
  issue,
  change,
  projectId,
}: {
  issue: RepairCase;
  change?: Change;
  projectId?: string;
}) {
  const [before, setBefore] = useState(empty),
    [after, setAfter] = useState(empty);
  const [test, setTest] = useState(""),
    [repro, setRepro] = useState("");
  const [number, setNumber] = useState(""),
    [tag, setTag] = useState("");
  const [release, setRelease] = useState<ReleaseSummary>();
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const verify = async () => {
    if (!projectId || !change?.merge) return;
    setBusy(true);
    setError("");
    setRelease(undefined);
    try {
      const { record } = await connection.ask({
        type: "project.delivery",
        projectId,
        requestId: newId(),
        query: { view: "release", number: Number(number), tag, includes: change.merge },
      });
      if (record.view !== "release" || record.repo.toLowerCase() !== issue.repo.toLowerCase())
        throw new Error("Dépôt différent.");
      setRelease(record);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Livraison inaccessible.");
    } finally {
      setBusy(false);
    }
  };
  const { gaps, summary } = assemble(issue, change, { before, after, test, repro }, release);
  return (
    <>
      {change && (
        <>
          <section className="detail-card">
            <Link url={change.url}>Examiner le changement</Link>
            <p>Base · {change.base || "inconnue"}</p>
            <p>Changement · {change.head || "inconnu"}</p>
            <p>
              Dernier commit ·{" "}
              {change.changedAt ? new Date(change.changedAt).toLocaleString() : "date inconnue"}
            </p>
            <p>Fusion · {change.merge || "inconnue"}</p>
            <label>
              Reproduction sur la base
              <textarea value={repro} onChange={(e) => setRepro(e.target.value)} />
            </label>
            <label>
              Nom du même test avant et après
              <input value={test} onChange={(e) => setTest(e.target.value)} />
            </label>
            <small>
              Journaux renseignés manuellement. Vérifie leur contenu. Les révisions et les dates
              sont comparées ici.
            </small>
          </section>
          <TestRecord title="Avant · test en échec" value={before} onEdit={setBefore} />
          <TestRecord title="Après · test réussi" value={after} onEdit={setAfter} />
          {projectId && change.merge && (
            <section className="detail-card">
              <h4>Comparer la fusion avec un tag</h4>
              <label>
                PR de livraison
                <input
                  disabled={busy}
                  inputMode="numeric"
                  value={number}
                  onChange={(e) => {
                    setNumber(e.target.value);
                    setRelease(undefined);
                  }}
                />
              </label>
              <label>
                Tag publié
                <input
                  disabled={busy}
                  value={tag}
                  onChange={(e) => {
                    setTag(e.target.value.trim());
                    setRelease(undefined);
                  }}
                />
              </label>
              <button
                className="b2 soft press"
                disabled={busy || !tag || !/^[1-9]\d{0,8}$/.test(number)}
                onClick={verify}
              >
                {busy ? "Vérification…" : "Vérifier la livraison"}
              </button>
              {error && <p role="alert">{error}</p>}
              {release && (
                <p>
                  {release.includes === change.merge ? "Fusion incluse" : "Inclusion non confirmée"}{" "}
                  · {release.commit ?? "tag absent"}
                </p>
              )}
            </section>
          )}
        </>
      )}
      <article className="detail-card" aria-live="polite">
        {gaps.length ? (
          <>
            <h4>Preuves manquantes · {gaps.length}</h4>
            <ul>
              {gaps.map((gap) => (
                <li key={gap}>{gap}</li>
              ))}
            </ul>
          </>
        ) : (
          <h4>Dossier renseigné · à relire</h4>
        )}
      </article>
      <small>La synthèse est recalculée si tu modifies les preuves.</small>
      <Synthesis text={summary} key={summary} />
    </>
  );
}
export function Repair({ issue, projectId }: { issue: RepairCase; projectId?: string }) {
  const [url, setUrl] = useState("");
  const change = issue.changes.find((c) => c.url === url);
  return (
    <>
      <details className="detail-card">
        <summary>
          {issue.closed
            ? "Issue close le " + new Date(issue.closed).toLocaleString()
            : "Issue ouverte ou clôture inconnue"}
        </summary>
        <pre>{issue.body}</pre>
      </details>
      <label>
        Changement à associer
        <select value={url} onChange={(e) => setUrl(e.target.value)}>
          <option value="">Aucune association confirmée</option>
          {issue.changes.map((c) => (
            <option key={c.url} value={c.url}>
              {c.number ? "#" + c.number + " · " + c.title : c.head}
            </option>
          ))}
        </select>
      </label>
      <small>
        {issue.changes.length
          ? "Suggestions issues de l’historique GitHub."
          : "Aucun changement lié dans le relevé."}{" "}
        Sélection temporaire, sans modification de l’issue.
      </small>
      <EvidenceForm key={url} issue={issue} projectId={projectId} change={change} />
    </>
  );
}
