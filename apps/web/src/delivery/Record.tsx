import type { BranchGraph, ControlLine, ReleaseSummary } from "@moonagentic/protocol/delivery";
import { useState, type ReactNode } from "react";
import { planMerges, releaseState } from "./planner.ts";
export function Link({ url, children }: { url: string; children: ReactNode }) {
  return (
    <a className="detail-link" target="_blank" rel="noopener noreferrer" href={url}>
      {children}
    </a>
  );
}
export function Synthesis({ text }: { text: string }) {
  const [edit, setEdit] = useState(text);
  const [note, setNote] = useState("");
  return (
    <section className="detail-card">
      <label>
        Synthèse modifiable
        <textarea
          value={edit}
          rows={8}
          onChange={(e) => {
            setEdit(e.target.value);
            setNote("");
          }}
        />
      </label>
      <div className="detail-actions">
        <button
          className="b2 ink press"
          disabled={!edit.trim()}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(edit);
              setNote("Copiée");
            } catch {
              setNote("Sélectionne le texte pour le copier.");
            }
          }}
        >
          Copier la synthèse
        </button>
        <button
          className="b2 soft press"
          disabled={text === edit}
          onClick={() => {
            setEdit(text);
            setNote("");
          }}
        >
          Revenir au relevé
        </button>
      </div>
      <small role="status">{note || "Brouillon temporaire. Aucune publication."}</small>
    </section>
  );
}
export function Branches({
  data,
  onCheck,
}: {
  data: BranchGraph;
  onCheck: (n: number, head: string) => void;
}) {
  const plan = planMerges(data);
  return (
    <>
      <div className="detail-card">
        {plan.cycles.length ? (
          <>
            <h3>Cycle · suggestions suspendues</h3>
            {plan.cycles.map((line, i) => (
              <p key={i}>{line.map((n) => "#" + n).join(" → ")}</p>
            ))}
          </>
        ) : plan.suspend ? (
          <h3>Carte incomplète ou incohérente · suggestions suspendues</h3>
        ) : plan.next.length ? (
          <>
            <h3>À examiner en premier · #{plan.next[0]!.number}</h3>
            {plan.next.length > 1 && (
              <p>
                Autres possibilités indépendantes ·{" "}
                {plan.next
                  .slice(1)
                  .map((n) => "#" + n.number)
                  .join(", ")}
              </p>
            )}
          </>
        ) : (
          <p>{data.open.length ? "Aucune PR indépendante prête." : "Aucune PR ouverte."}</p>
        )}
        <small>
          Ordre proposé selon les liens connus. Actualise après une fusion. Les fichiers communs
          indiquent un risque de conflit.
        </small>
        <details>
          <summary>Déclarer un lien</summary>Dans la description GitHub de la PR, sur une ligne
          séparée, écris <code>Dépend de #12, #18</code>. Les fusions hors des 60 dernières PR
          fusionnées restent à vérifier.
        </details>
      </div>
      {plan.order.map((p) => (
        <article key={p.number} className="detail-card">
          <h4>
            <Link url={p.url}>
              #{p.number} · {p.title}
            </Link>
          </h4>
          <p>
            {p.branch} → {p.base}
            {p.fork ? " · dépôt externe" : ""}
          </p>
          {p.blocked && <b>{p.blocked}</b>}
          {plan.links.get(p.number)?.map((e) => (
            <p key={e.kind + e.number}>
              {e.kind === "declared" ? "Dépendance déclarée" : "Branche empilée"} · #{e.number} ·{" "}
              {e.unknown ? "état inconnu" : e.merged ? "fusion confirmée" : "à fusionner d’abord"}
            </p>
          ))}
          {[...(plan.risks.get(p.number) ?? [])].map(([n, paths]) => (
            <details key={n}>
              <summary>
                Risque avec #{n} · {paths.length} en commun
              </summary>
              <pre>{paths.join("\n")}</pre>
            </details>
          ))}
          {!!p.omitted && <small>Comparaison partielle · {p.omitted} fichiers hors relevé</small>}
          <button className="b2 soft press" onClick={() => onCheck(p.number, p.head)}>
            Contrôles de #{p.number}
          </button>
        </article>
      ))}
    </>
  );
}
const status = {
  unknown: "Inconnu",
  waiting: "En cours",
  success: "Réussi",
  failure: "Échec",
  skipped: "Ignoré",
};
const rule = { unknown: "Obligation inconnue", required: "Obligatoire", optional: "Facultatif" };
export function Checks({ checks, head }: { checks: ControlLine[]; head?: string }) {
  if (!checks.length) return <p>Contrôles inconnus · aucune tentative disponible.</p>;
  return (
    <>
      {checks.map((c, i) => (
        <article key={i} className="detail-card">
          <h4>
            {c.name} · {status[c.head && c.head === head ? c.status : "unknown"]}
          </h4>
          <span>
            {rule[c.obligation]}
            {c.provider ? " · " + c.provider : ""}
          </span>
          <code>{c.head || "Révision inconnue"}</code>
          <small>
            {c.attempt ? "Essai " + c.attempt : "Essai inconnu"}
            {c.at ? " · " + new Date(c.at).toLocaleString() : ""}
          </small>
          {c.url ? <Link url={c.url}>Voir le journal</Link> : <small>Journal indisponible</small>}
        </article>
      ))}
    </>
  );
}
export function Release({ data }: { data: ReleaseSummary }) {
  const { gaps, platforms } = releaseState(data);
  const summary = [
    data.tag + " · " + data.title,
    data.url,
    data.commit || "Tag sans révision confirmée",
    gaps.length ? "À vérifier · " + gaps.join(" / ") : "Installateurs disponibles",
    ...platforms.flatMap((p) =>
      p.files.map(
        (f) => p.label + " · " + f.name + " · " + f.url + (f.digest ? " · " + f.digest : ""),
      ),
    ),
    data.body,
  ]
    .filter(Boolean)
    .join("\n\n");
  return (
    <>
      <section className="detail-card">
        <h3>
          {data.tag} · {gaps.length ? "À vérifier" : "Livraison complète"}
        </h3>
        <p>Branche · {data.head}</p>
        <p>
          Fusion · {data.merge || "inconnue"}{" "}
          {data.merged && new Date(data.merged).toLocaleString()}
        </p>
        <p>Tag · {data.commit || "introuvable"}</p>
        {data.page && (
          <Link url={data.page}>
            {data.published
              ? "Publication du " + new Date(data.published).toLocaleString()
              : "Page de version"}
          </Link>
        )}
        {!!gaps.length && (
          <ul>
            {gaps.map((gap) => (
              <li key={gap}>{gap}</li>
            ))}
          </ul>
        )}
      </section>
      {platforms.map((p) => (
        <article className="detail-card" key={p.label}>
          <h4>
            {p.label} · {p.files.length ? "fichier répertorié" : "absent"}
          </h4>
          {p.files.map((f) => (
            <div key={f.url}>
              <Link url={f.url}>{f.name}</Link> · {f.size.toLocaleString()} octets
              <br />
              <small>{f.digest ?? "Empreinte inconnue"}</small>
            </div>
          ))}
        </article>
      ))}
      <small>
        Empreintes déclarées par GitHub. Les fichiers n’ont pas été téléchargés pour vérification.
      </small>
      <details>
        <summary>Contrôles du tag · {data.checks.length}</summary>
        <Checks head={data.commit} checks={data.checks} />
      </details>
      <Synthesis text={summary} />
    </>
  );
}
