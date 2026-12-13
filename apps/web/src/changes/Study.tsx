import type { ReviewFile } from "@moonagentic/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Review } from "../state.ts";
import { blocks, organize, type Block, type Row } from "./blocks.ts";
import { readReport, example, lineState, type Report, type Data } from "./evidence.ts";
type Filter = "all" | "left" | "gap" | "failed";
interface Jump {
  path: string;
  row: number;
}
export function useStudy(review: Review | undefined, threadId: string, open: boolean) {
  const [report, setReport] = useState<Report>();
  const [focus, setFocus] = useState<string>();
  const [jump, setJump] = useState<Jump>();
  const [active, show] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [overrides, edit] = useState(new Map<string, string>());
  const [read, mark] = useState(new Set<string>());
  const revision = review?.revision;
  const valid = revision && report?.revision === revision ? report : undefined;
  const list = useMemo(
    () => (review?.files.length && (active || valid) ? blocks(review.files, valid) : []),
    [review?.files, valid, active],
  );
  useEffect(() => {
    setReport(undefined);
    setJump(undefined);
    setFocus(undefined);
    setFilter("all");
    edit(new Map());
    mark(new Set());
  }, [threadId, open, revision, revision ? undefined : review]);
  useEffect(() => {
    if (!open) show(false);
  }, [open]);
  function inspect(path?: string, row?: number) {
    setFocus(
      path === undefined
        ? undefined
        : list.find(
            (b) =>
              b.path === path &&
              (row === undefined || b.row === row || b.after.some((r) => r.row === row)),
          )?.id,
    );
    show(true);
  }
  return {
    report: valid,
    setReport,
    list,
    revision,
    filter,
    setFilter,
    read,
    mark,
    overrides,
    edit,
    inspect,
    active,
    show,
    focus,
    setFocus,
    jump,
    setJump,
  };
}
type Study = ReturnType<typeof useStudy>;
function Results({ tests }: { tests: Data["runs"] }) {
  const [limit, more] = useState(40);
  return (
    <ul>
      {tests.slice(0, limit).map((t, i) => (
        <li key={i}>
          <b>{t.status === "failed" ? "Échec" : t.status === "passed" ? "Réussi" : "Ignoré"}</b> ·{" "}
          {t.name}
          {t.file && <p>{t.file}</p>}
          {t.message && <pre>{t.message}</pre>}
        </li>
      ))}
      {limit < tests.length && (
        <li>
          <button className="detail-link" onClick={() => more(limit + 40)}>
            Résultats suivants
          </button>
        </li>
      )}
    </ul>
  );
}
function Import({ s }: { s: Study }) {
  const [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  if (!s.revision)
    return (
      <p>
        Copie de travail · révision Git non confirmée. L’import de couverture est désactivé tant que
        la copie diffère du commit.
      </p>
    );
  const revision = s.revision;
  async function read(file: File) {
    const n = ++serial.current;
    setError("");
    setLoading(true);
    s.setReport(undefined);
    try {
      if (file.size > 12 * 1024 * 1024) throw new Error("Limite de 12 Mio par rapport.");
      const report = readReport(JSON.parse(await file.text()), revision);
      if (n === serial.current) s.setReport(report);
    } catch (e) {
      if (n === serial.current)
        setError(
          e instanceof Error && !(e instanceof SyntaxError) ? e.message : "Fichier JSON illisible.",
        );
    } finally {
      if (n === serial.current) setLoading(false);
    }
  }
  return (
    <div className="detail-card">
      <code>{revision}</code>
      <label>
        Rapport de tests et couverture
        <input
          type="file"
          accept=".json,application/json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void read(f);
          }}
        />
      </label>
      {loading && <p role="status">Lecture en cours…</p>}
      {error && <p role="alert">{error}</p>}
      {s.report && (
        <>
          <p>
            {s.report.tests.filter((t) => t.status !== "skipped").length} tests exécutés ·{" "}
            {s.report.covered ? "Couverture par ligne" : "Couverture absente"}
          </p>
          <small>
            Relevé local pour les lignes ajoutées. Une ligne exécutée peut contenir un défaut.
          </small>
          {!!s.report.tests.length && (
            <details>
              <summary>Tous les résultats · {s.report.tests.length}</summary>
              <Results tests={s.report.tests} />
            </details>
          )}
        </>
      )}
      <details>
        <summary>Format du rapport local</summary>
        <p>
          Le champ revision doit identifier le commit testé. Chemins relatifs au dépôt. Le champ
          coverage accepte aussi le texte LCOV avec chemins relatifs. Les résultats peuvent être
          importés sans couverture, ou inversement.
        </p>
        <pre>{example(revision)}</pre>
      </details>
    </div>
  );
}
function Lines({
  rows,
  after,
  onRaw,
}: {
  rows: Row[];
  after?: boolean;
  onRaw: (n: number) => void;
}) {
  if (!rows.length) return null;
  return (
    <section>
      <h4>{after ? "Après" : "Avant"}</h4>
      {rows.map((r) => (
        <button key={r.row} className="study-row" onClick={() => onRaw(r.row)}>
          <span>{after ? r.line.new : r.line.old}</span>
          <code>{r.line.text || " "}</code>
          {after && (
            <small>
              {lineState(r.data)}
              {r.data?.hits !== undefined ? " · " + r.data.hits + " passages" : ""}
            </small>
          )}
        </button>
      ))}
    </section>
  );
}
function description(b: Block) {
  if (!b.after.length)
    return b.before.length ? "Suppression · couverture inconnue" : "Diff sans lignes";
  return [
    b.failed ? "Échec" : undefined,
    b.missed ? b.missed + " sans couverture" : "Lignes couvertes",
    b.partial ? "Diff partiel" : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}
export function StudyView({
  s,
  onRaw,
  files,
  omitted,
}: {
  s: Study;
  onRaw: (jump: Jump) => void;
  files: ReviewFile[];
  omitted?: number;
}) {
  const { list, read, overrides, filter } = s;
  const groups = useMemo(
    () => organize(list, overrides, read, filter),
    [list, overrides, read, filter],
  );
  const sequence = useMemo(() => [...groups.values()].flat(), [groups]);
  const focus = list.find((b) => b.id === s.focus);
  const index = sequence.findIndex((b) => b.id === focus?.id);
  const top = useRef<HTMLDivElement>(null);
  const revisit = useRef<string | undefined>(undefined);
  function select(id?: string) {
    if (id) revisit.current = id;
    s.setFocus(id);
  }
  useEffect(() => {
    const box = top.current;
    if (!box) return;
    const back =
      !focus &&
      revisit.current &&
      [...box.querySelectorAll<HTMLElement>("[data-block]")].find(
        (el) => el.dataset.block === revisit.current,
      );
    if (back) {
      back.scrollIntoView({ block: "center" });
      back.focus({ preventScroll: true });
    } else box.scrollTop = 0;
  }, [focus]);
  const testFor = (file: string) => {
    const choices = list.filter((b) => b.path === file);
    // Prefer a changed test whose name matches the report; otherwise label the excerpt.
    return (
      choices.find((b) => focus?.tests.some((t) => t.file === file && b.symbol === t.name)) ??
      choices[0]
    );
  };
  return (
    <div className="detail-page" ref={top}>
      {focus ? (
        <>
          <div className="detail-actions">
            <button className="b2 soft press" onClick={() => select()}>
              Tous les blocs
            </button>
            <button
              className="b2 soft press"
              disabled={index <= 0}
              onClick={() => select(sequence[index - 1]?.id)}
            >
              Précédent
            </button>
            <button
              className="b2 soft press"
              disabled={index < 0 || index >= sequence.length - 1}
              onClick={() => select(sequence[index + 1]?.id)}
            >
              Suivant
            </button>
          </div>
          <small>{s.revision || "Copie de travail"}</small>
          <section className="detail-card">
            <h3>{focus.symbol}</h3>
            <p>{focus.path}</p>
            <code>{focus.header}</code>
            <p>{description(focus)}</p>
            {!!focus.tests.length && <Results tests={focus.tests} />}
            {focus.testPaths.map((path) => {
              const found = testFor(path);
              const kind = focus.tests.some((t) => t.file === path)
                ? "Test associé"
                : "Test possible";
              return found ? (
                <section key={path}>
                  <button className="detail-link" onClick={() => select(found.id)}>
                    {kind} · {path}
                  </button>
                  {found.after.length > 0 && (
                    <>
                      <small>Extrait du test · {found.header}</small>
                      <pre>
                        {found.after
                          .slice(0, 6)
                          .map((r) => r.line.new + "  " + r.line.text.slice(0, 500))
                          .join("\n")}
                      </pre>
                    </>
                  )}
                </section>
              ) : (
                <small key={path}>
                  {kind} hors diff · {path}
                </small>
              );
            })}
            <label>
              Intention du bloc
              <input
                value={overrides.get(focus.id) ?? focus.group}
                maxLength={140}
                onChange={(e) => s.edit(new Map(overrides).set(focus.id, e.target.value))}
              />
            </label>
            <div className="detail-actions">
              <button
                className="b2 ink press"
                onClick={() => {
                  const next = new Set(read);
                  if (next.has(focus.id)) next.delete(focus.id);
                  else next.add(focus.id);
                  s.mark(next);
                  if (filter === "left") select(sequence[index + 1]?.id);
                }}
              >
                {read.has(focus.id) ? "Remettre à relire" : "Marquer comme lu"}
              </button>
              <button className="b2 soft press" onClick={() => onRaw(focus)}>
                Diff brut
              </button>
            </div>
          </section>
          <Lines rows={focus.before} onRaw={(row) => onRaw({ path: focus.path, row })} />
          <Lines rows={focus.after} after onRaw={(row) => onRaw({ path: focus.path, row })} />
        </>
      ) : (
        <>
          <Import key={s.revision} s={s} />
          <h3>
            {list.length - read.size} blocs à relire · {files.length} fichiers
          </h3>
          <small>
            Suggestions par nom de fichier et test associé. Ouvre un bloc pour réviser son
            intention. Ta progression reste dans cette revue.
          </small>
          {!!omitted && <p>{omitted} fichiers hors de ce relevé.</p>}
          <label>
            Afficher les blocs
            <select value={filter} onChange={(e) => s.setFilter(e.target.value as Filter)}>
              <option value="all">Tous</option>
              <option value="left">À relire</option>
              <option value="gap">Couverture manquante ou partielle</option>
              <option value="failed">Avec échec</option>
            </select>
          </label>
          {!sequence.length && <p>Aucun bloc pour ce filtre.</p>}
          {[...groups].map(([label, group]) => (
            <section className="detail-card" key={label}>
              <h4>{label}</h4>
              {group.map((b) => (
                <button
                  key={b.id}
                  data-block={b.id}
                  className="study-block"
                  onClick={() => select(b.id)}
                >
                  <b>
                    {read.has(b.id) ? "Lu · " : ""}
                    {b.symbol}
                  </b>{" "}
                  · {b.path}
                  <small>{b.header}</small>
                  <span>{description(b)}</span>
                </button>
              ))}
            </section>
          ))}
        </>
      )}
    </div>
  );
}
export function EvidenceBadge({ data, inspect }: { data?: Data; inspect: () => void }) {
  return (
    <button className="study-badge" onClick={inspect}>
      {lineState(data)}
      {data?.runs.length
        ? " · " + data.runs.length + (data.runs.length === 1 ? " test" : " tests")
        : ""}
    </button>
  );
}
