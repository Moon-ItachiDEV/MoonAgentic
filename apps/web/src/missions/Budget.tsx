import { region, stamp } from "../i18n/locale.ts";
import {
  missionScope,
  type MissionBudget,
  type MissionBudgetRule,
  type Thread,
} from "@moonagentic/protocol";
import { useState } from "react";
import { connection, newId } from "../connection.ts";
import { useMissionData } from "./useMissionData.ts";

const fmt = (n: number) => n.toLocaleString(region(), { maximumFractionDigits: 8 });
const date = (v: number) => stamp(v);
type Draft = Omit<MissionBudgetRule, "limit"> & { value: string };
type Change = { expected: string; rule: MissionBudgetRule | null };
const tag = (unit: string) => (unit === "tokens" ? "jetons" : unit);
export function Budget({ thread, threads }: { thread: Thread; threads: Thread[] }) {
  const source = threads.map((t) => [t.id, t.status, t.openedBy, t.parentId]).join("|");
  const { data, run, busy, error } = useMissionData<MissionBudget, Change>(
    async (change) =>
      (
        await connection.ask({
          type: "thread.missionBudget",
          threadId: thread.id,
          requestId: newId(),
          change,
        })
      ).budget,
    source,
  );
  const [edit, setEdit] = useState<Draft>();
  const [filter, search] = useState("");
  const [size, showMore] = useState(25);
  const [confirmation, setConfirmation] = useState("");
  const rule = data?.rule;
  const draft = edit ?? {
    value: rule ? String(rule.limit) : "",
    unit: rule?.unit ?? "tokens",
    include: rule?.include ?? [],
    exclude: rule?.exclude ?? [],
    descendants: rule?.descendants ?? true,
  };
  const scope = missionScope(threads, thread.id, draft);
  const limit = Number(draft.value.replace(",", "."));
  const valid =
    limit > 0 &&
    limit <= 1e15 &&
    (draft.unit !== "tokens" || Number.isInteger(limit)) &&
    draft.include.length <= 500 &&
    draft.exclude.length <= 500;
  function patch(delta: Partial<Draft>) {
    setEdit({ ...draft, ...delta });
    setConfirmation("");
  }
  const save = async (remove = false) => {
    if (!data) return;
    const { value: _value, ...pick } = draft;
    if (await run({ expected: data.revision, rule: remove ? null : { ...pick, limit } })) {
      setEdit(undefined);
      setConfirmation(remove ? "Budget retiré." : "Budget enregistré.");
    }
  };
  const candidates = threads.filter(
    (t) =>
      t.id !== thread.id && (t.title + " " + t.id).toLowerCase().includes(filter.toLowerCase()),
  );
  const used =
    rule?.unit === "tokens" && data?.records
      ? data.tokens
      : data?.costs.find((c) => c.currency === rule?.unit)?.amount;
  return (
    <>
      <section className="detail-card">
        <strong>Budget de la mission · {data?.ids.length ?? "…"} fil(s)</strong>
        <p>
          Depuis le début de la mission. Les agents communiquent leur usage en fin de tour, parfois
          avec retard. Les alertes à 80 % et 100 % ne suspendent aucun travail.
        </p>
        {data && (
          <>
            <p>
              Consulté le {date(data.at)} ·{" "}
              {data.last ? "Dernier relevé le " + date(data.last) : "Aucun relevé"}
            </p>
            <p>
              {data.records
                ? fmt(data.tokens) + " jetons · " + data.records + " relevés"
                : "Jetons inconnus"}
            </p>
            {data.costs.map((c) => (
              <span key={c.currency}>
                {fmt(c.amount)} {c.currency} · {c.records} relevé(s)
              </span>
            ))}
            <p>
              {data.records
                ? "Coûts connus pour " +
                  (data.records - data.unpriced) +
                  " / " +
                  data.records +
                  " relevés. "
                : ""}
              {(!data.records || !!data.unpriced) && "Des coûts sont inconnus."}
            </p>
            {rule && (
              <strong>
                Plafond suivi · {fmt(rule.limit)} {tag(rule.unit)} ·{" "}
                {used === undefined
                  ? "Consommation inconnue"
                  : fmt((100 * used) / rule.limit) + " % relevés"}
              </strong>
            )}
            {data.crossed.length > 0 && (
              <p role="status">
                Seuils atteints · {data.crossed.map((n) => n + " %").join(" et ")}
              </p>
            )}
            <details>
              <summary>Fils comptabilisés</summary>
              {threads
                .filter((t) => data.ids.includes(t.id))
                .map((t) => (
                  <p key={t.id}>
                    {t.title} · {t.id.slice(-6)}
                  </p>
                ))}
            </details>
          </>
        )}
        <button className="b2 soft press" type="button" disabled={busy} onClick={() => void run()}>
          Actualiser les relevés
        </button>
      </section>
      {error && <p role="alert">{error}</p>}
      {confirmation && <p role="status">{confirmation}</p>}
      <section className="detail-card">
        <strong>Définir l’enveloppe</strong>
        <label>
          Unité
          <select value={draft.unit} onChange={(e) => patch({ unit: e.target.value })}>
            {[
              ...new Set([
                "tokens",
                "EUR",
                "USD",
                draft.unit,
                ...(data?.costs.map((c) => c.currency) ?? []),
              ]),
            ].map((unit) => (
              <option key={unit} value={unit}>
                {tag(unit)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Plafond
          <input
            type="text"
            inputMode="decimal"
            maxLength={22}
            value={draft.value}
            onChange={(e) => patch({ value: e.target.value })}
          />
        </label>
        <label className="check-line">
          <input
            type="checkbox"
            checked={draft.descendants}
            onChange={(e) => patch({ descendants: e.target.checked })}
          />
          Inclure les délégations actuelles et futures
        </label>
        <p>
          {scope.length} fil(s) sélectionné(s) dont la mission principale. Chaque fil est compté une
          seule fois. Décocher un fil laisse ses sous-tâches sélectionnables.
        </p>
        <details>
          <summary>Modifier le périmètre</summary>
          <label>
            Rechercher un fil
            <input value={filter} onChange={(e) => search(e.target.value)} />
          </label>
          {candidates.slice(0, size).map((t) => (
            <label key={t.id} className="check-line">
              <input
                type="checkbox"
                checked={scope.includes(t.id)}
                onChange={(e) =>
                  patch({
                    include: e.target.checked
                      ? [...draft.include, t.id]
                      : draft.include.filter((id) => id !== t.id),
                    exclude: e.target.checked
                      ? draft.exclude.filter((id) => id !== t.id)
                      : [...draft.exclude, t.id],
                  })
                }
              />
              {t.title} · {t.id.slice(-6)}
            </label>
          ))}
          {candidates.length > size && (
            <button type="button" className="b2 soft press" onClick={() => showMore(size + 25)}>
              Voir plus de fils
            </button>
          )}
        </details>
        {!valid && !!draft.value && (
          <p>
            Indique un plafond positif, entier pour les jetons. Limite de 500 ajouts et 500
            exclusions.
          </p>
        )}
        <div className="detail-actions">
          <button
            type="button"
            className="b2 ink press"
            disabled={!data || !valid || busy}
            onClick={() => void save()}
          >
            Enregistrer le budget
          </button>
          {rule && (
            <button
              type="button"
              className="b2 soft press"
              disabled={busy}
              onClick={() => void save(true)}
            >
              Retirer le budget
            </button>
          )}
        </div>
      </section>
    </>
  );
}
