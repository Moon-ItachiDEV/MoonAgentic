import { useLocale } from "../i18n/locale.ts";
import { tr } from "../i18n/text.ts";
import { startText } from "../i18n/messages/start.ts";
import { useState, useRef } from "react";
import type { AgentInfo, FirstRunResult, Project } from "@moonagentic/protocol";
import { connection, newId } from "../connection.ts";
import { Sheet } from "../v2/Sheet.tsx";
import { Workshop } from "./Workshop.tsx";

function steps() {
  return [
    ["folder", startText("folder"), startText("folderHint")],
    ["access", startText("rights"), startText("rightsHint")],
    ["agent", startText("agent"), startText("agentHint")],
    ["session", startText("session"), startText("sessionHint")],
  ] as const;
}
type Step = ReturnType<typeof steps>[number][0];
const explanations = {
  ok: "verified",
  "no-project": "noProject",
  missing: "missing",
  "not-directory": "file",
  unreadable: "unreadable",
  "read-only": "readOnly",
  "no-agent": "noAgent",
  unavailable: "unavailable",
  "sign-in": "login",
  "session-failed": "failed",
  consent: "consent",
  offline: "offline",
} as const satisfies Record<FirstRunResult | "offline", string>;
type Results = Partial<Record<Step, FirstRunResult | "offline">>;
export function safeSummary(results: Results) {
  return [
    startText("summary"),
    ...steps().map(([id, label]) => {
      const code = results[id];
      return (
        label +
        " · " +
        (code && Object.hasOwn(explanations, code)
          ? startText(explanations[code])
          : startText("unchecked"))
      );
    }),
  ].join("\n");
}
interface Props {
  projects: Project[];
  agents: AgentInfo[];
  onClose: () => void;
  onAgents: () => void;
  onNewProject: () => void;
}

function Setup({ projects, agents, onAgents, onNewProject }: Props) {
  const [chosenProject, pickProject] = useState(projects.find((p) => !p.locked)?.id);
  const [chosenAgent, pickAgent] = useState(agents.find((a) => a.available)?.id ?? agents[0]?.id);
  const [results, set] = useState<Results>({});
  const [busy, working] = useState<Step>();
  const [confirm, approve] = useState(false);
  const [copied, mark] = useState<"copied" | "manual" | "">("");
  const lock = useRef(false);
  const project = projects.find((p) => !p.locked && p.id === chosenProject);
  const agent = agents.find((a) => a.id === chosenAgent);
  const reset = (kind: "project" | "agent") => {
    mark("");
    approve(false);
    set((r) =>
      kind === "project"
        ? { agent: r.agent, session: r.session }
        : { folder: r.folder, access: r.access },
    );
  };
  const run = async (step: Step) => {
    if (lock.current) return;
    if (step === "session" && !confirm) {
      approve(true);
      return;
    }
    lock.current = true;
    working(step);
    mark("");
    approve(false);
    try {
      const { result } = await connection.ask({
        type: "first.check",
        step,
        requestId: newId(),
        ...(step === "folder" || step === "access"
          ? { projectId: project?.id }
          : { agentId: agent?.id }),
        ...(step === "session" ? { confirmSession: true } : {}),
      });
      set((r) => ({ ...r, [step]: result }));
    } catch {
      set((r) => ({ ...r, [step]: "offline" }));
    } finally {
      lock.current = false;
      working(undefined);
    }
  };
  const current: Results = {
    ...results,
    ...(project ? {} : { folder: "no-project", access: "no-project" }),
    ...(agent ? {} : { agent: "no-agent", session: "no-agent" }),
  };
  const summary = safeSummary(current);
  return (
    <>
      <section className="detail-card">
        <h4>{startText("setup")}</h4>
        <label>
          {startText("projectLabel")}
          <select
            disabled={!!busy}
            value={project?.id ?? ""}
            onChange={(e) => {
              pickProject(e.target.value);
              reset("project");
            }}
          >
            <option value="">{startText("chooseProject")}</option>
            {projects
              .filter((p) => !p.locked)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          {startText("agentLabel")}
          <select
            disabled={!!busy}
            value={agent?.id ?? ""}
            onChange={(e) => {
              pickAgent(e.target.value);
              reset("agent");
            }}
          >
            <option value="">{startText("chooseAgent")}</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.available ? "" : startText("agentUnavailable")}
              </option>
            ))}
          </select>
        </label>
        <div className="detail-actions">
          <button className="b2 soft press" disabled={!!busy} onClick={onNewProject}>
            {startText("newFolder")}
          </button>
          <button className="b2 soft press" disabled={!!busy} onClick={onAgents}>
            {startText("connections")}
          </button>
        </div>
      </section>
      {steps().map(([id, label, why]) => {
        const code = current[id];
        return (
          <section className="detail-card" key={id} aria-label={label}>
            <h4>{label}</h4>
            <small>{why}</small>
            <p role="status">
              {busy === id
                ? startText("checking")
                : code
                  ? startText(explanations[code])
                  : startText("unchecked")}
            </p>
            {id === "session" && confirm ? (
              <div>
                <p>
                  {startText("launch")} {agent?.name} {startText("launchHint")}
                </p>
                <div className="detail-actions">
                  <button className="b2 soft press" onClick={() => approve(false)}>
                    {tr("cancel")}
                  </button>
                  <button
                    className="b2 ink press"
                    disabled={!agent || !!busy}
                    onClick={() => void run("session")}
                  >
                    {startText("test")}
                  </button>
                </div>
              </div>
            ) : (
              <button
                className="b2 soft press"
                disabled={!!busy || (id === "folder" || id === "access" ? !project : !agent)}
                onClick={() => void run(id)}
              >
                {code ? startText("retry") : startText("verify")} · {label}
              </button>
            )}
          </section>
        );
      })}
      <section className="detail-card">
        <h4>{startText("report")}</h4>
        <small>{startText("redact")}</small>
        <pre className="practice-code">{summary}</pre>
        <button
          className="b2 soft press"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(summary);
              mark("copied");
            } catch {
              mark("manual");
            }
          }}
        >
          {tr("copyDiagnostic")}
        </button>
        <p role="status">{copied && startText(copied)}</p>
      </section>
    </>
  );
}

export function GettingStarted(props: Props) {
  useLocale();
  const [checking, show] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  return (
    <Sheet open tall onClose={props.onClose} title={startText("title")}>
      <div className="detail-page" ref={page}>
        <div className="detail-actions" role="group" aria-label={startText("section")}>
          <button
            className={checking ? "b2 soft press" : "b2 ink press"}
            aria-pressed={!checking}
            onClick={() => show(false)}
          >
            {startText("demo")}
          </button>
          <button
            className={checking ? "b2 ink press" : "b2 soft press"}
            aria-pressed={checking}
            onClick={() => show(true)}
          >
            {startText("config")}
          </button>
        </div>
        <div hidden={checking}>
          <div className="practice-stack">
            <Workshop />
          </div>
        </div>
        <div hidden={!checking}>
          <div className="practice-stack">
            <Setup {...props} />
          </div>
        </div>
        {checking && (
          <button
            className="b2 ink press"
            onClick={() => {
              show(false);
              page.current?.scrollTo(0, 0);
            }}
          >
            {startText("try")}
          </button>
        )}
      </div>
    </Sheet>
  );
}
