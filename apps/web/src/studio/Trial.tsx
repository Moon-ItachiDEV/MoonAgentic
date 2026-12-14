import { useState } from "react";
import { newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
import {
  type Board,
  type Ballot,
  type Trial,
  type Frame,
  createTrial,
  cast,
  shuffle,
  tally,
  format,
  comparable,
} from "./board.ts";
import { Picture } from "./Picture.tsx";

interface Props {
  board: Board;
  save: (board: Board) => Promise<void>;
  busy: boolean;
}
const label = (index: number) => "Variante " + String.fromCharCode(65 + index);
function BallotForm({
  trial,
  frames,
  submit,
  cancel,
}: {
  trial: Trial;
  frames: Frame[];
  submit: (v: Ballot) => Promise<void>;
  cancel: () => void;
}) {
  const [order] = useState(() => shuffle(trial.frames));
  const [who, identify] = useState("");
  const [answers, setAnswers] = useState<string[]>(() => Array(trial.criteria.length + 1).fill(""));
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [index, show] = useState(0);
  const frame = frames.find((f) => f.id === order[index])!;
  return (
    <Sheet open tall title="Comparaison à l’aveugle" onClose={cancel}>
      <div className="detail-page">
        <p>
          {frame.width} × {frame.height} · {frame.theme}
        </p>
        <label>
          Pseudonyme
          <input value={who} maxLength={70} onChange={(e) => identify(e.target.value)} />
        </label>
        <ol>
          {trial.criteria.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
        <div className="detail-actions">
          {order.map((_, i) => (
            <button
              className="b2 soft press"
              key={i}
              aria-pressed={i === index}
              onClick={() => show(i)}
            >
              {label(i)}
            </button>
          ))}
        </div>
        <Picture png={frame.png} alt={label(index)} />
        {[...trial.criteria, "Préférence générale"].map((item, i) => (
          <label key={i}>
            {item}
            <select
              value={answers[i]}
              onChange={(e) => setAnswers(answers.with(i, e.target.value))}
            >
              <option value="">Choisir</option>
              {order.map((_, k) => (
                <option key={k} value={k + 1}>
                  {label(k)}
                </option>
              ))}
              <option value="skip">Abstention</option>
            </select>
          </label>
        ))}
        {error && <p role="alert">{error}</p>}
        <button
          className="b2 ink press"
          disabled={busy || !who.trim() || answers.some((a) => !a)}
          onClick={async () => {
            const picks = answers.map((a) => (a === "skip" ? null : order[Number(a) - 1]!));
            const winner = picks.pop() ?? null;
            setBusy(true);
            try {
              await submit({ who: who.trim(), at: Date.now(), order, picks, winner });
            } catch (e) {
              setError(e instanceof Error ? e.message : "Enregistrement impossible.");
              setBusy(false);
            }
          }}
        >
          Enregistrer mon avis
        </button>
      </div>
    </Sheet>
  );
}
export function Trials({ board, save, busy }: Props) {
  const [id, select] = useState(board.trials.at(-1)?.id ?? "");
  const trial = board.trials.find((t) => t.id === id);
  const [choosing, pick] = useState<string[]>([]);
  const [text, change] = useState(""),
    [error, setError] = useState("");
  const [blind, hide] = useState(false),
    [summary, reveal] = useState(false);
  const [winner, prefer] = useState(""),
    [note, write] = useState("");
  const frame = (id: string) => board.frames.find((f) => f.id === id)!;
  const name = (id: string | null) =>
    id
      ? frame(id).name + " · " + frame(id).version + " · " + frame(id).digest.slice(0, 8)
      : "Abstention";
  const put = (t: Trial) =>
    save({ ...board, trials: board.trials.map((other) => (t.id === other.id ? t : other)) });
  function open(key: string) {
    select(key);
    hide(false);
    reveal(false);
    prefer("");
    write("");
    setError("");
  }
  return (
    <>
      <p>
        Deux à quatre captures, présentées dans un ordre aléatoire sur cet appareil. Vérifie que le
        contenu visible ne révèle pas l’auteur.
      </p>
      <label>
        Session
        <select value={id} onChange={(e) => open(e.target.value)}>
          <option value="">Nouvelle comparaison</option>
          {board.trials.map((t, i) => (
            <option key={t.id} value={t.id}>
              Session {i + 1} · {t.votes.length} avis
            </option>
          ))}
        </select>
      </label>
      {!trial ? (
        <>
          {board.frames.map((f) => (
            <label className="check-line" key={f.id}>
              <input
                type="checkbox"
                checked={choosing.includes(f.id)}
                disabled={
                  !choosing.includes(f.id) &&
                  (choosing.length === 4 || !!(choosing[0] && !comparable(frame(choosing[0]), f)))
                }
                onChange={(e) =>
                  pick(e.target.checked ? [...choosing, f.id] : choosing.filter((k) => k !== f.id))
                }
              />
              <span>
                {name(f.id)}
                <br />
                <small>{format(f)}</small>
              </span>
            </label>
          ))}
          <label>
            Tâches et critères, un par ligne
            <textarea value={text} maxLength={3000} onChange={(e) => change(e.target.value)} />
          </label>
          <button
            className="b2 ink press"
            disabled={busy || choosing.length < 2 || !text.trim()}
            onClick={async () => {
              try {
                const t = createTrial(newId(), choosing.map(frame), text.split("\n"));
                await save({ ...board, trials: [...board.trials, t] });
                open(t.id);
                pick([]);
                change("");
              } catch (e) {
                setError(e instanceof Error ? e.message : "Création impossible.");
              }
            }}
          >
            Fixer les critères
          </button>
        </>
      ) : (
        <>
          <p>{format(frame(trial.frames[0]!))}</p>
          <ol>
            {trial.criteria.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
          {!trial.decision && (
            <button
              className="b2 ink press"
              disabled={busy}
              onClick={() => {
                reveal(false);
                hide(true);
              }}
            >
              Commencer un avis
            </button>
          )}
          {blind && (
            <BallotForm
              trial={trial}
              frames={board.frames}
              cancel={() => hide(false)}
              submit={async (vote) => {
                await put(cast(trial, vote));
                hide(false);
              }}
            />
          )}
          <button
            className="b2 soft press"
            disabled={!trial.votes.length}
            onClick={() => reveal(!summary)}
          >
            {summary ? "Masquer les résultats" : "Révéler la synthèse"} · {trial.votes.length} avis
          </button>
          {summary && (
            <>
              <small>Ce panel guide une itération. Il ne représente pas une étude de marché.</small>
              {tally(trial).map((question, i) => (
                <article key={i} className="detail-card">
                  <h4>
                    {question.label}
                    {question.disputed ? " · désaccord" : ""}
                  </h4>
                  {question.counts.map((c) => (
                    <p key={c.frame}>
                      {name(c.frame)} · {c.votes}
                    </p>
                  ))}
                  <small>Abstentions · {question.abstentions}</small>
                </article>
              ))}
              {trial.votes.map((v) => (
                <details key={v.who} className="detail-card">
                  <summary>
                    {v.who} · {new Date(v.at).toLocaleString()}
                  </summary>
                  {v.order.map((key, i) => (
                    <p key={key}>
                      {label(i)} · {name(key)}
                    </p>
                  ))}
                  {v.picks.map((key, i) => (
                    <p key={i}>
                      {trial.criteria[i]} · {name(key)}
                    </p>
                  ))}
                  <p>Préférence · {name(v.winner)}</p>
                </details>
              ))}
              {trial.decision ? (
                <article className="detail-card">
                  <h4>Décision · {name(trial.decision.frame)}</h4>
                  <p>{trial.decision.note}</p>
                </article>
              ) : (
                <>
                  <label>
                    Version retenue
                    <select value={winner} onChange={(e) => prefer(e.target.value)}>
                      <option value="">Choisir</option>
                      {trial.frames.map((key) => (
                        <option key={key} value={key}>
                          {name(key)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Note de décision
                    <textarea
                      maxLength={2000}
                      value={note}
                      onChange={(e) => write(e.target.value)}
                    />
                  </label>
                  <button
                    className="b2 ink press"
                    disabled={busy || !winner || !note.trim()}
                    onClick={async () => {
                      try {
                        await put({
                          ...trial,
                          decision: { frame: winner, note: note.trim(), at: Date.now() },
                        });
                      } catch (e) {
                        setError(String(e));
                      }
                    }}
                  >
                    Enregistrer la décision et terminer
                  </button>
                </>
              )}
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
