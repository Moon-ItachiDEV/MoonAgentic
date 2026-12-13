/** Data only. This module is used identically by the editor and by the GitHub
 * preview. No evaluation, provider, tool registry or filesystem in the runner. */
type Value = string | number | boolean | null;
type Row = Record<string, Value>;
export interface SkillExample {
  version: string | number;
  input: Row;
  mock: { outil: string; retour: Value | Row };
  expected: Row;
}
export interface SkillContract {
  inputs: string[];
  tool?: string;
  outputs: Record<string, string>;
}
export interface SkillTrial {
  installed?: SkillContract;
  candidate?: SkillContract;
  examples?: SkillExample[];
  invalidExamples?: true;
}
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const privateValue =
  /(?:password|mot.de.passe|secret|api[_-]?key|authorization|token|bearer\s|(?:gh[pousr]|github_pat)_|sk-|-----begin|https?:\/\/|[\\/]|[\r\n`])/i;
const name = (s: unknown): s is string =>
  typeof s === "string" &&
  /^[\p{L}_][\p{L}\d_-]{0,47}$/u.test(s) &&
  !privateValue.test(s) &&
  !["__proto__", "constructor", "prototype"].includes(s);
const scalar = (value: unknown): value is Value =>
  value === null ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value)) ||
  (typeof value === "string" && value.length <= 180 && !privateValue.test(value));
function row(value: unknown): value is Row {
  if (!isObject(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= 20 && entries.every(([k, v]) => name(k) && scalar(v));
}
export function readExamples(text: string): SkillExample[] {
  const invalid = new Error(
    "Attendu de 1 à 50 exemples JSON, avec version, input, mock (outil, retour) et expected. Utilise des valeurs simples et fictives, sans adresse, commande ni secret.",
  );
  if (text.length > 32000) throw invalid;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid;
  }
  const list: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  if (!list.length || list.length > 50) throw invalid;
  return list.map((item) => {
    if (
      !isObject(item) ||
      !scalar(item.version) ||
      !(
        (typeof item.version === "string" && item.version.trim()) ||
        typeof item.version === "number"
      ) ||
      !row(item.input) ||
      !isObject(item.mock) ||
      !name(item.mock.outil) ||
      !(scalar(item.mock.retour) || row(item.mock.retour)) ||
      !row(item.expected) ||
      !Object.keys(item.expected).length
    )
      throw invalid;
    // Keep only the public data, even when a sidecar has additional metadata.
    return {
      version: item.version as string | number,
      input: item.input,
      mock: { outil: item.mock.outil, retour: item.mock.retour },
      expected: item.expected,
    };
  });
}
const examplesBlock =
  /^(?:```|~~~)moonagentic-examples[ \t]*\r?\n([\s\S]*?)^(?:```|~~~)[ \t]*\r?$/m;
export function withExamples(markdown: string, examples: SkillExample[]) {
  const block = "~~~moonagentic-examples\n" + JSON.stringify(examples, null, 2) + "\n~~~";
  return examplesBlock.test(markdown)
    ? markdown.replace(examplesBlock, () => block)
    : markdown.trimEnd() + "\n\n" + block + "\n";
}
export function skillExamples(
  markdown: string,
  sidecar?: string,
): Pick<SkillTrial, "examples" | "invalidExamples"> {
  const raw = examplesBlock.exec(markdown)?.[1] ?? sidecar;
  if (raw === undefined)
    return /^(?:```|~~~)moonagentic-examples/m.test(markdown) ? { invalidExamples: true } : {};
  try {
    return { examples: readExamples(raw) };
  } catch {
    return { invalidExamples: true };
  }
}
/** A tiny projection grammar. Ambiguous prose must never imply compatibility. */
export function readContract(markdown: string): SkillContract | undefined {
  const marker = /^(?:```|~~~)moonagentic-contract[ \t]*\r?$/gm;
  const blocks = markdown.match(marker);
  if (!blocks) {
    const labels = [
      ...markdown.matchAll(
        /^[ \t]*Répondre avec la clé [`"']?([\p{L}_][\p{L}\d_-]*)[`"']?[ \t]*[.!]?[ \t]*\r?$/gimu,
      ),
    ];
    const key = labels[0]?.[1];
    if (labels.length === 1 && name(key)) return { inputs: [], outputs: { [key]: "mock.retour" } };
    return;
  }
  if (blocks.length !== 1) return;
  try {
    const raw = markdown.split(marker)[1]?.split(/^(?:```|~~~)[ \t]*\r?$/m);
    if (!raw?.[0] || raw.length < 2) return;
    const c: unknown = JSON.parse(raw[0]);
    if (
      !isObject(c) ||
      Object.keys(c).some((k) => !["inputs", "tool", "outputs"].includes(k)) ||
      !Array.isArray(c.inputs) ||
      c.inputs.length > 20 ||
      !c.inputs.every(name) ||
      !name(c.tool) ||
      !isObject(c.outputs)
    )
      return;
    const entries = Object.entries(c.outputs);
    if (!entries.length || entries.length > 20) return;
    for (const [key, value] of entries) {
      if (!name(key) || typeof value !== "string") return;
      if (
        value !== "mock.retour" &&
        !(
          (value.startsWith("input.") &&
            name(value.slice(6)) &&
            c.inputs.includes(value.slice(6))) ||
          (value.startsWith("mock.retour.") && name(value.slice(12)))
        )
      )
        return;
    }
    return { inputs: c.inputs, tool: c.tool, outputs: c.outputs as Record<string, string> };
  } catch {
    return;
  }
}
export function simulateSkill(c: SkillContract | undefined, example: SkillExample) {
  if (!c) return { status: "unknown", detail: "Aucun contrat interprétable" };
  const fail = (detail: string) => ({ status: "fail", detail });
  if (c.tool && c.tool !== example.mock.outil) return fail("Outil simulé manquant · " + c.tool);
  const missing = c.inputs.filter((key) => !Object.hasOwn(example.input, key));
  if (missing.length) return fail("Entrées manquantes · " + missing.join(", "));
  const output: Row = Object.create(null);
  for (const [k, selector] of Object.entries(c.outputs)) {
    const mock = example.mock.retour;
    const value =
      selector === "mock.retour"
        ? mock
        : selector.startsWith("input.")
          ? example.input[selector.slice(6)]
          : isObject(mock)
            ? mock[selector.slice(12)]
            : undefined;
    if (!scalar(value)) return fail("Valeur simulée absente ou complexe · " + selector);
    output[k] = value;
  }
  const matches =
    Object.keys(output).length === Object.keys(example.expected).length &&
    Object.entries(output).every(
      ([k, v]) => Object.hasOwn(example.expected, k) && v === example.expected[k],
    );
  return { status: matches ? "pass" : "fail", detail: JSON.stringify(output) };
}
export function replaySkill(trial: SkillTrial, examples: SkillExample[]) {
  return examples.map((example) => {
    const before = simulateSkill(trial.installed, example);
    const after = simulateSkill(trial.candidate, example);
    return {
      example,
      before,
      after,
      breaking: before.status === "pass" && after.status === "fail",
    };
  });
}
