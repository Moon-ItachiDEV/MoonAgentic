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
export const MAX_EXAMPLE_TEXT = 32_000;

/** The editor and the embedded block must fit the same limit after a round trip. */
export function formatExamples(examples: SkillExample[]): string {
  const pretty = JSON.stringify(examples, null, 2);
  if (pretty.length <= MAX_EXAMPLE_TEXT) return pretty;
  const compact = JSON.stringify(examples);
  if (compact.length > MAX_EXAMPLE_TEXT)
    throw new Error("Les exemples dépassent 32 000 caractères une fois enregistrés.");
  return compact;
}

export function readExamples(text: string): SkillExample[] {
  const invalid = new Error(
    "Attendu de 1 à 50 exemples JSON, avec version, input, mock (outil, retour) et expected. Utilise des valeurs simples et fictives, sans adresse, commande ni secret.",
  );
  if (text.length > MAX_EXAMPLE_TEXT) throw invalid;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid;
  }
  const list: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  if (!list.length || list.length > 50) throw invalid;
  const examples = list.map((item) => {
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
  formatExamples(examples);
  return examples;
}

// A malformed declaration must not silently fall back to prose or to a sidecar.
// Parse both kinds alike so the runner and the editor never disagree on extent.
function block(markdown: string, kind: "contract" | "examples") {
  const markers = [
    ...markdown.matchAll(/^[ \t]{0,3}(`{3}|~{3})moonagentic-(examples|contract)\b([^\r\n]*)/gm),
  ].filter((match) => match[2] === kind);
  const marker = markers[0];
  if (!marker) return undefined;
  if (markers.length !== 1 || marker[3]?.trim()) return null;
  const start = marker.index;
  const inner = start + marker[0].length;
  const close = /^[ \t]{0,3}(`{3}|~{3})[ \t]*(?=\r?$)/gm;
  close.lastIndex = inner;
  const end = close.exec(markdown);
  if (!end || end[1] !== marker[1]) return null;
  return {
    start,
    end: end.index + end[0].length,
    content: markdown.slice(inner, end.index).trim(),
  };
}

export function withExamples(markdown: string, examples: SkillExample[]) {
  const existing = block(markdown, "examples");
  if (existing === null)
    throw new Error(
      "Corrige les balises moonagentic-examples en double ou incomplètes dans le brouillon.",
    );
  const text = "~~~moonagentic-examples\n" + formatExamples(examples) + "\n~~~";
  return existing
    ? markdown.slice(0, existing.start) + text + markdown.slice(existing.end)
    : markdown.trimEnd() + "\n\n" + text + "\n";
}
export function skillExamples(
  markdown: string,
  sidecar?: string,
): Pick<SkillTrial, "examples" | "invalidExamples"> {
  const embedded = block(markdown, "examples");
  if (embedded === null) return { invalidExamples: true };
  const raw = embedded?.content ?? sidecar;
  if (raw === undefined) return {};
  try {
    return { examples: readExamples(raw) };
  } catch {
    return { invalidExamples: true };
  }
}
/** A tiny projection grammar. Ambiguous prose must never imply compatibility. */
export function readContract(markdown: string): SkillContract | undefined {
  const declaration = block(markdown, "contract");
  if (declaration === null) return;
  if (!declaration) {
    const labels = [
      ...markdown.matchAll(
        /^[ \t]*Répondre avec la clé [`"']?([\p{L}_][\p{L}\d_-]*)[`"']?[ \t]*[.!]?[ \t]*\r?$/gimu,
      ),
    ];
    const key = labels[0]?.[1];
    if (labels.length === 1 && name(key)) return { inputs: [], outputs: { [key]: "mock.retour" } };
    return;
  }
  try {
    const c: unknown = JSON.parse(declaration.content);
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
