import { said } from "../i18n/messages/shared.ts";
import { profilesText } from "../i18n/messages/profiles.ts";
import { tr } from "../i18n/text.ts";
import { useState } from "react";
import {
  formatExamples,
  MAX_EXAMPLE_TEXT,
  readContract,
  skillExamples,
  readExamples,
  replaySkill,
  withExamples,
  type SkillTrial,
} from "@moonagentic/protocol/skill-contract";
import { Sheet } from "../v2/Sheet.tsx";

const demo = {
  version: 1,
  input: { nombre: 2 },
  mock: { outil: "double", retour: 4 },
  expected: { resultat: 4 },
};
const contract = { inputs: ["nombre"], tool: "double", outputs: { resultat: "mock.retour" } };

export function DraftBench(props: {
  installed: string;
  draft: string;
  setDraft: (markdown: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="b2 soft press" type="button" onClick={() => setOpen(true)}>
        {profilesText("testSkillOffline")}
      </button>
      {open && (
        <SkillBench
          onClose={() => setOpen(false)}
          trial={{
            installed: readContract(props.installed),
            candidate: readContract(props.draft),
            ...skillExamples(props.installed),
          }}
          draftExamples={skillExamples(props.draft)}
          versions={profilesText("savedDraft")}
          onAttach={(raw) => {
            props.setDraft(withExamples(props.draft, readExamples(raw)));
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

export function SkillBench(props: {
  trial: SkillTrial;
  versions: string;
  draftExamples?: ReturnType<typeof skillExamples>;
  onClose: () => void;
  onAttach?: (raw: string) => void;
  onApply?: () => void;
  busy?: boolean;
  error?: string;
}) {
  const { trial } = props;
  // An installed set remains the reference. Only a local editor may also
  // recover examples just attached to its own draft, never a remote update.
  const installed = trial.examples && formatExamples(trial.examples);
  const draft = props.draftExamples?.examples && formatExamples(props.draftExamples.examples);
  const [raw, setRaw] = useState(installed ?? (trial.invalidExamples ? "" : (draft ?? "")));
  const [accept, setAccept] = useState(false);
  const [report, setReport] = useState<ReturnType<typeof replaySkill>>();
  const [issue, setIssue] = useState("");
  const setExamples = (text: string) => {
    setRaw(text);
    setAccept(false);
    setIssue("");
    setReport(undefined);
  };
  function run() {
    try {
      setReport(replaySkill(trial, readExamples(raw)));
      setIssue("");
    } catch (e) {
      setIssue(said((e as Error).message));
      setReport(undefined);
    }
    setAccept(false);
  }
  const warning =
    !report || report.some((row) => row.before.status !== "pass" || row.after.status !== "pass");
  const status = (s: string) =>
    s === "pass"
      ? profilesText("compliant")
      : s === "fail"
        ? profilesText("gap")
        : tr("compareModelsUnknown");
  return (
    <Sheet
      open
      tall
      onClose={props.onClose}
      title={profilesText("skillTestBench")}
      sub={props.versions}
    >
      <div className="detail-page">
        <p>{profilesText("localSimulationDeclaredInputsOutputs")}</p>
        {(
          [
            [profilesText("before2"), trial.installed],
            [profilesText("after2"), trial.candidate],
          ] as const
        ).map(([label, c]) => (
          <section className="detail-card" key={label}>
            <h4>{label}</h4>
            {c ? (
              <pre>{JSON.stringify(c, null, 2)}</pre>
            ) : (
              <p>{profilesText("contractMissingAmbiguousCompatibilityUnknown")}</p>
            )}
          </section>
        ))}
        <details>
          <summary>{profilesText("declareContractExamples")}</summary>
          <p>{profilesText("skillMdOutputFieldsCan")}</p>
          <pre>{"~~~moonagentic-contract\n" + JSON.stringify(contract, null, 2) + "\n~~~"}</pre>
          <p>{profilesText("examplesComeInstalledMoonagenticExamples")}</p>
        </details>
        {trial.invalidExamples && (
          <p role="alert">{profilesText("installedExamplesUnreadableSensitiveCheck")}</p>
        )}
        {props.draftExamples?.invalidExamples && (
          <p role="alert">{profilesText("draftsExamplesCantReadCheck")}</p>
        )}
        {draft && draft !== installed && (
          <p>
            {raw === draft
              ? profilesText("examplesLocalDraft")
              : profilesText("draftContainsOtherExamples")}
          </p>
        )}
        <label>
          {profilesText("jsonExamplesFictitiousDataOnly")}
          <textarea
            rows={7}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            maxLength={MAX_EXAMPLE_TEXT}
            value={raw}
            onChange={(e) => setExamples(e.target.value)}
          />
        </label>
        <div className="detail-actions">
          {installed && installed !== raw && (
            <button type="button" className="b2 soft press" onClick={() => setExamples(installed)}>
              {profilesText("useInstalledExamplesAgain")}
            </button>
          )}
          {draft && draft !== installed && draft !== raw && (
            <button type="button" className="b2 soft press" onClick={() => setExamples(draft)}>
              {profilesText("loadDraftsExamples")}
            </button>
          )}
          {!raw && (
            <button
              type="button"
              className="b2 soft press"
              onClick={() => setExamples(JSON.stringify([demo], null, 2))}
            >
              {profilesText("loadFictitiousExample")}
            </button>
          )}
          <button type="button" className="b2 ink press" disabled={!raw.trim()} onClick={run}>
            {profilesText("simulateWithoutSending")}
          </button>
        </div>
        {issue && <p role="alert">{issue}</p>}
        {report && (
          <>
            <h3 role="status">
              {profilesText(
                "breakSOutCompliantAfter",
                report.filter((x) => x.breaking).length,
                report.length,
                report.filter((x) => x.after.status === "pass").length,
              )}
            </h3>
            {report.map(({ example, before, after, breaking }, i) => (
              <article className="detail-card" key={i}>
                <h4>
                  {profilesText(
                    "trialV",
                    i + 1,
                    example.version,
                    example.mock.outil,
                    breaking ? " · Incompatible" : "",
                  )}
                </h4>
                <p>
                  {profilesText("inputs", JSON.stringify(example.input))}
                  <br />
                  {profilesText("fictitiousReturn", JSON.stringify(example.mock.retour))}
                  <br />
                  {tr("benchExpectation", JSON.stringify(example.expected))}
                </p>
                <p>{profilesText("before3", status(before.status), said(before.detail))}</p>
                <p>{profilesText("after3", status(after.status), said(after.detail))}</p>
              </article>
            ))}
            {props.onAttach && (
              <button
                type="button"
                className="b2 soft press"
                onClick={() => {
                  try {
                    props.onAttach?.(raw);
                  } catch (e) {
                    setIssue(said((e as Error).message));
                  }
                }}
              >
                {profilesText("attachExamplesDraft")}
              </button>
            )}
          </>
        )}
        {props.onApply && (
          <>
            <p>{profilesText("installingFetchesRepositoryAgainReplaces")}</p>
            {warning && (
              <label className="check-line">
                <input
                  type="checkbox"
                  checked={accept}
                  onChange={(e) => setAccept(e.target.checked)}
                />
                {profilesText("iAgreeInstallDespiteGaps")}
              </label>
            )}
            {props.error && <p role="alert">{said(props.error)}</p>}
            <button
              type="button"
              className="b2 ink press"
              disabled={props.busy || (!!raw.trim() && !report) || (warning && !accept)}
              onClick={props.onApply}
            >
              {profilesText("installRevision")}
            </button>
          </>
        )}
        <button
          type="button"
          className="b2 soft press"
          disabled={props.busy}
          onClick={props.onClose}
        >
          {tr("back")}
        </button>
      </div>
    </Sheet>
  );
}
