import { startText } from "../i18n/messages/start.ts";
import { useState, useRef, useEffect } from "react";

const original = "export const reponse = 41;";
const fixed = "export const reponse = 42;";
/** Intentionally no connection, storage, filesystem, clipboard or command APIs. */
export function Workshop() {
  const names = [startText("sendStep"), startText("rejectStep"), startText("readStep")];
  const [step, advance] = useState(0);
  const [draft, change] = useState("");
  const [prompt, submit] = useState("");
  const [answer, choose] = useState<"wrong" | "explain" | "">("");
  const [file, write] = useState(original);
  const [erased, cleared] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const initial = useRef(true);
  useEffect(() => {
    if (initial.current) {
      initial.current = false;
      return;
    }
    title.current?.focus();
  }, [step, erased]);
  const reset = (n: number) => {
    advance(n);
    choose("");
    write(original);
    if (!n) {
      change("");
      submit("");
    }
  };
  if (erased)
    return (
      <section className="detail-card">
        <h4 tabIndex={-1} ref={title}>
          {startText("erased")}
        </h4>
        <p role="status">{startText("erasedHint")}</p>
        <button className="b2 soft press" onClick={() => cleared(false)}>
          {startText("recreate")}
        </button>
      </section>
    );
  return (
    <>
      <section className="detail-card">
        <strong>{startText("sandbox")}</strong>
        <p>{startText("memory")}</p>
        <ol className="practice-steps">
          {names.map((label, i) => (
            <li key={i} aria-current={step === i ? "step" : undefined}>
              {step > i ? (
                <button className="detail-link" onClick={() => reset(i)}>
                  {startText("replay")} {label}
                </button>
              ) : (
                label
              )}
            </li>
          ))}
        </ol>
      </section>
      <section className="detail-card">
        <h4 tabIndex={-1} ref={title}>
          {step < 3 ? startText("progress", step + 1, names[step]) : startText("done")}
        </h4>
        {step === 0 && (
          <>
            <p>{startText("exercise")}</p>
            <pre className="practice-code">
              <code>{original}</code>
            </pre>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!draft.trim()) return;
                submit(draft.trim());
                change("");
                advance(1);
              }}
            >
              <label>
                {startText("input")}
                <textarea
                  value={draft}
                  maxLength={500}
                  placeholder={startText("example")}
                  onChange={(e) => change(e.target.value)}
                />
              </label>
              <button className="b2 ink press" disabled={!draft.trim()} type="submit">
                {startText("submit")}
              </button>
            </form>
          </>
        )}
        {step === 1 && (
          <>
            <p>
              {startText("user")} {prompt}
            </p>
            <p>
              <strong>{startText("simulated")}</strong> {startText("question")}
            </p>
            <p>{startText("hint")}</p>
            <div className="detail-actions">
              <button
                className="b2 ink press"
                onClick={() => {
                  choose("");
                  advance(2);
                }}
              >
                {startText("decline")}
              </button>
              <button className="b2 soft press" onClick={() => choose("explain")}>
                {startText("help")}
              </button>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <p>
              <strong>{startText("simulated")}</strong> {startText("refused")}
            </p>
            <pre className="practice-code">
              <code>
                − {original}
                {"\n"}+ {fixed}
              </code>
            </pre>
            <p>{startText("review")}</p>
            <div className="detail-actions">
              <button className="b2 soft press" onClick={() => choose("wrong")}>
                41
              </button>
              <button
                className="b2 soft press"
                onClick={() => {
                  choose("");
                  write(fixed);
                  advance(3);
                }}
              >
                42
              </button>
            </div>
          </>
        )}
        {step === 3 && (
          <>
            <p>{startText("success")}</p>
            <pre className="practice-code">
              <code>{file}</code>
            </pre>
          </>
        )}
        {answer && <p role="status">{startText(answer)}</p>}
      </section>
      <button
        className="b2 soft press"
        onClick={() => {
          reset(0);
          cleared(true);
        }}
      >
        {startText("erase")}
      </button>
    </>
  );
}
