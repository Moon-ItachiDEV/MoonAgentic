import { useEffect, useRef, useState } from "react";
import { Sheet } from "../v2/Sheet.tsx";
import { tr } from "../i18n/text.ts";
import { reference } from "./corpus.ts";
import { example } from "./example.ts";
import { parseFile, maxBytes, InvalidExperiment, template, type Archive } from "./format.ts";
import { parseBudget, replay, trialPlan, type Replay } from "./replay.ts";
import { Report } from "./Report.tsx";
import { saveJson } from "./save.ts";

const reasons = {
  format: "benchError",
  size: "benchTooBig",
  revision: "benchChanged",
  matrix: "benchPartial",
  secure: "benchSecure",
  budget: "benchBudget",
} as const;
const reason = (error: unknown) =>
  error instanceof InvalidExperiment ? reasons[error.problem] : "benchError";
function Plan({ archive }: { archive: Archive }) {
  const [amount, limit] = useState("");
  const [currency, select] = useState("EUR");
  const [agreed, agree] = useState(false);
  const [failed, fail] = useState(false);
  const [busy, wait] = useState(false);
  const micros = parseBudget(amount);
  const calls =
    archive.corpus.missions.length * archive.corpus.repetitions * archive.variants.length;
  const valid = micros >= calls && micros <= 1e12;
  return (
    <details>
      <summary>{tr("benchOrders")}</summary>
      <form
        className="detail-card"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!agreed || !valid || busy) return;
          wait(true);
          try {
            saveJson("essai", await trialPlan(archive, { micros, currency, agreed }));
            agree(false);
            fail(false);
          } catch {
            fail(true);
          } finally {
            wait(false);
          }
        }}
      >
        <p>{tr("benchConsent")}</p>
        <b>{tr("benchCalls", calls)}</b>
        <label>
          {tr("benchAmount")}
          <input
            type="text"
            inputMode="decimal"
            value={amount}
            maxLength={14}
            onChange={(e) => {
              limit(e.target.value);
              agree(false);
            }}
          />
        </label>
        <label>
          {tr("benchMoney")}
          <select
            value={currency}
            onChange={(e) => {
              select(e.target.value);
              agree(false);
            }}
          >
            {["EUR", "USD", "CAD", "GBP", "CHF"].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <label className="check-line">
          <input
            type="checkbox"
            checked={agreed}
            disabled={!valid}
            onChange={(e) => agree(e.target.checked)}
          />
          {tr("benchAgree")}
        </label>
        {(failed || (amount && !valid)) && <p role="alert">{tr("benchBudget")}</p>}
        <button type="submit" className="b2 ink press" disabled={!valid || !agreed || busy}>
          {tr("benchBundle")}
        </button>
      </form>
    </details>
  );
}
async function load(file: File) {
  if (file.size > maxBytes) throw new InvalidExperiment("size");
  return parseFile(await file.text());
}

export default function Bench({ onClose }: { onClose: () => void }) {
  const [archive, setArchive] = useState<Archive>();
  const [error, setError] = useState<ReturnType<typeof reason>>();
  const [busy, wait] = useState(true);
  const [locked, lock] = useState(false);
  const [session, show] = useState<Replay>();
  const data = useRef<HTMLInputElement>(null);
  const corpus = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    void template(reference)
      .then(
        (f) => {
          if (active) setArchive(f);
        },
        (e) => {
          if (active) setError(reason(e));
        },
      )
      .finally(() => {
        if (active) wait(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const attempt = async (action: () => Promise<void>) => {
    wait(true);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(reason(e));
    } finally {
      wait(false);
    }
  };
  return (
    <Sheet
      open
      tall
      onClose={onClose}
      title={tr("benchTitle")}
      sub={tr("agents")}
      onBack={session ? () => show(undefined) : undefined}
    >
      <div className="detail-page bench-view" key={session ? "report" : "setup"}>
        {session ? (
          <Report session={session} reset={() => show(undefined)} />
        ) : (
          <>
            <p>{tr("benchLocal")}</p>
            <div className="detail-card">
              <strong>{tr("benchDemo")}</strong>
              <div className="detail-actions">
                <button
                  className="b2 ink press"
                  disabled={busy || !archive}
                  onClick={() => void attempt(async () => show(await replay(await example())))}
                >
                  {tr("benchTry")}
                </button>
                <button
                  className="b2 soft press"
                  disabled={busy || !archive}
                  onClick={() => void attempt(async () => saveJson("simulation", await example()))}
                >
                  {tr("benchExample")}
                </button>
              </div>
            </div>
            {error && <p role="alert">{tr(error)}</p>}
            {busy && <p role="status">{tr("preparing")}</p>}
            <input
              ref={data}
              type="file"
              accept=".json,application/json"
              hidden
              aria-label={tr("benchLoad")}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f)
                  void attempt(async () =>
                    show(await replay(await load(f), locked ? archive?.fingerprint : undefined)),
                  );
              }}
            />
            <button
              className="b2 ink press"
              disabled={busy || !archive}
              onClick={() => data.current?.click()}
            >
              {tr("benchLoad")}
            </button>
            <small>{tr("benchLimits")}</small>
            {archive && (
              <section className="detail-card">
                <h3>{tr("benchFreeze")}</h3>
                <p>{tr("benchHow")}</p>
                <strong>
                  {tr("benchCurrent", archive.corpus.missions.length, archive.corpus.repetitions)}
                </strong>
                <small>
                  {tr("benchFingerprint")} · <code>{archive.fingerprint}</code>
                </small>
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={locked}
                    onChange={(e) => lock(e.target.checked)}
                  />
                  {tr("benchPin")}
                </label>
                <div className="detail-actions">
                  <button
                    className="b2 soft press"
                    disabled={busy}
                    onClick={() => saveJson("missions", archive.corpus)}
                  >
                    {tr("benchTasks")}
                  </button>
                  <button
                    className="b2 soft press"
                    disabled={busy}
                    onClick={() => corpus.current?.click()}
                  >
                    {tr("benchDraft")}
                  </button>
                  <button
                    className="b2 ink press"
                    disabled={busy}
                    onClick={() => saveJson("traces", archive)}
                  >
                    {tr("benchBlank")}
                  </button>
                </div>
                <input
                  type="file"
                  ref={corpus}
                  hidden
                  aria-label={tr("benchDraft")}
                  accept=".json,application/json"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f)
                      void attempt(async () => {
                        setArchive(await template(await load(f)));
                        lock(true);
                      });
                  }}
                />
                <Plan key={archive.fingerprint} archive={archive} />
              </section>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
