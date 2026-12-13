import { stamp } from "../i18n/locale.ts";
import type { MemoryOverview, ProjectSetup } from "@moonagentic/protocol";
import { useState, useMemo } from "react";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { localRules, potentialConflicts, withoutRule, difference, type Rule } from "./rules.ts";

export function ConfirmInstructions(props: {
  before: string;
  after: string;
  enabled: boolean;
  busy: boolean;
  save: () => Promise<void>;
  error?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="ppbt sm on"
        type="button"
        disabled={!props.enabled || props.busy}
        onClick={() => setOpen(true)}
      >
        Enregistrer
      </button>
      {open && (
        <Sheet open onClose={() => setOpen(false)} title="Valider les consignes">
          <div className="detail-page">
            <p>Cette modification de AGENTS.md sera visible dans le dépôt.</p>
            <pre>{difference(props.before, props.after)}</pre>
            {props.error && <p role="alert">{props.error}</p>}
            <button
              type="button"
              className="b2 ink press"
              disabled={!props.enabled || props.busy}
              onClick={props.save}
            >
              Confirmer la modification
            </button>
            <button
              type="button"
              className="b2 soft press"
              disabled={props.busy}
              onClick={() => setOpen(false)}
            >
              Revenir au texte
            </button>
          </div>
        </Sheet>
      )}
    </>
  );
}

function Origin({ rule }: { rule: Rule }) {
  return (
    <>
      <h4>{rule.text}</h4>
      <small>
        {rule.title} · {rule.scope} · {rule.at ? stamp(rule.at) : "Date de révision inconnue"}
      </small>
      {rule.quote && <pre>{rule.quote}</pre>}
    </>
  );
}

type Snapshot = { setup: ProjectSetup; memory: MemoryOverview };
export function RuleReview({
  projectId,
  refresh,
}: {
  projectId: string;
  refresh: (setup: ProjectSetup) => void;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Snapshot>();
  const [dismissed, setDismissed] = useState(new Set<string>());
  const [pending, setPending] = useState<Rule>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [count, show] = useState(40);
  const all = useMemo(
    () => (data ? localRules(projectId, data.setup, data.memory) : []),
    [data, projectId],
  );
  const { pairs, truncated } = useMemo(() => potentialConflicts(all), [all]);
  const visible = pairs.filter((p) => !dismissed.has(p.key));
  const rules = all.filter((r) =>
    (r.text + " " + r.scope + " " + r.title).toLowerCase().includes(filter.toLowerCase().trim()),
  );
  const setup = () => connection.ask({ type: "project.setup", projectId, requestId: newId() });
  const read = async () => {
    setBusy(true);
    setError("");
    setData(undefined);
    setPending(undefined);
    show(40);
    try {
      const [project, reply] = await Promise.all([
        setup(),
        connection.ask({ type: "memory.list", requestId: newId() }),
      ]);
      setData({ setup: project.setup, memory: reply.memory });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  async function remove(rule: Rule) {
    if (!data || busy) return;
    setBusy(true);
    setError("");
    try {
      if (rule.line !== undefined) {
        const expected = data.setup.rules.text;
        const project = await connection.ask({
          type: "project.saveRules",
          requestId: newId(),
          projectId,
          text: withoutRule(expected, rule),
          expected,
        });
        refresh(project.setup);
        setData({ ...data, setup: project.setup });
      } else if (rule.canForget) {
        const reply = await connection.ask({
          type: "memory.forget",
          requestId: newId(),
          entryId: rule.id,
        });
        setData({ ...data, memory: reply.memory });
        // A subsequent read may fail even when the removal was recorded.
        setPending(undefined);
        refresh((await setup()).setup);
      }
      setPending(undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const origin = (r: Rule) => (
    <section className="detail-card" key={r.id}>
      <Origin rule={r} />
      {(r.canForget || r.line !== undefined) && (
        <button
          type="button"
          className="detail-link"
          disabled={busy}
          onClick={() => {
            setPending(r);
            setError("");
          }}
        >
          Examiner le retrait
        </button>
      )}
    </section>
  );
  return (
    <>
      <button
        className="b2 soft press"
        type="button"
        disabled={busy}
        onClick={() => {
          setOpen(true);
          void read();
        }}
      >
        Examiner les règles du projet
      </button>
      {open && (
        <Sheet
          open
          tall
          onClose={() => setOpen(false)}
          title="Origine des règles"
          sub="Mémoire et AGENTS.md"
        >
          <div className="detail-page">
            {busy && <p role="status">Lecture en cours…</p>}
            {error && <p role="alert">{error}</p>}
            {pending && data ? (
              <>
                <h3>Retirer cette règle</h3>
                <section className="detail-card">
                  <Origin rule={pending} />
                </section>
                {pending.line !== undefined ? (
                  <>
                    <p>Modification des consignes partagées du dépôt</p>
                    <pre>
                      {difference(
                        data.setup.rules.text,
                        withoutRule(data.setup.rules.text, pending),
                      )}
                    </pre>
                  </>
                ) : (
                  <p>
                    Cette note sera oubliée pour le périmètre « {pending.scope} ». Les conversations
                    déjà commencées peuvent en garder une copie.
                  </p>
                )}
                <button
                  type="button"
                  className="b2 ink press"
                  disabled={busy}
                  onClick={() => remove(pending)}
                >
                  Confirmer le retrait
                </button>
                <button
                  type="button"
                  className="b2 soft press"
                  disabled={busy}
                  onClick={() => setPending(undefined)}
                >
                  Annuler
                </button>
              </>
            ) : (
              data && (
                <>
                  <p>
                    Les préférences générales, notes du projet et lignes de AGENTS.md sont comparées
                    localement. Les oppositions de format, de langue ou de consigne restent des
                    hypothèses. Les dates du dépôt sont celles du fichier.
                  </p>
                  {data.setup.rules.tooBig && (
                    <p role="alert">AGENTS.md est trop volumineux pour cette comparaison.</p>
                  )}
                  <h3 role="status">{visible.length} contradiction(s) possible(s)</h3>
                  {truncated && <p>Seules les 200 premières paires sont analysées.</p>}
                  {visible.slice(0, count).map(({ a, b, key, reason }) => (
                    <details key={key} className="detail-card">
                      <summary>{reason}</summary>
                      <p>
                        Quelle règle conserver ? Examine le retrait de l’autre ou écarte cette
                        hypothèse.
                      </p>
                      {origin(a)}
                      {origin(b)}
                      <button
                        type="button"
                        className="b2 soft press"
                        onClick={() => setDismissed(new Set([...dismissed, key]))}
                      >
                        Écarter cette hypothèse
                      </button>
                    </details>
                  ))}
                  {dismissed.size > 0 && (
                    <button
                      type="button"
                      className="detail-link"
                      onClick={() => setDismissed(new Set())}
                    >
                      Revoir les hypothèses écartées ici
                    </button>
                  )}
                  <h3>{all.length} règles et notes</h3>
                  <label>
                    Rechercher une règle
                    <input
                      type="search"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    />
                  </label>
                  {rules.slice(0, count).map(origin)}
                  {(rules.length > count || visible.length > count) && (
                    <button
                      type="button"
                      className="b2 soft press"
                      onClick={() => show((n) => n + 40)}
                    >
                      Afficher la suite
                    </button>
                  )}
                </>
              )
            )}
            <button type="button" className="b2 soft press" disabled={busy} onClick={read}>
              Relire les sources
            </button>
          </div>
        </Sheet>
      )}
    </>
  );
}
