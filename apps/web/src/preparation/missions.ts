import { preparationText } from "../i18n/messages/preparation.ts";
export const fieldTypes = ["texte", "branche", "chemin", "entier", "url", "date"] as const;
type Kind = (typeof fieldTypes)[number];
export type Field = { name: string; kind: Kind; required: boolean };
export type Template = {
  name: string;
  body: string;
  needs: string;
  exclude: string;
  result: string;
};
export type Version = Template & { id: string; version: number; saved: number };
/** The type as shown. In a mission the word stays the French one, so that a template can be shared. */
export function kindLabel(kind: Kind): string {
  switch (kind) {
    case "texte":
      return preparationText("typeText");
    case "branche":
      return preparationText("typeBranch");
    case "chemin":
      return preparationText("typePath");
    case "entier":
      return preparationText("typeWhole");
    default:
      return kind;
  }
}
const variable = /\{\{([\p{L}][\p{L}0-9_-]{0,40})(?::([a-z]+))?(\?)?\}\}/gu;
export function parseFields(t: Template) {
  const fields = new Map<string, Field>();
  const input = [t.body, t.needs, t.exclude, t.result].join("\n");
  let error = "";
  if (/\{\{|\}\}/.test(input.replace(variable, "")))
    error = preparationText("checkDoubleBracesFieldName");
  for (const match of input.matchAll(variable)) {
    const name = match[1]!,
      kind = (match[2] ?? "texte") as Kind;
    const required = !match[3];
    if (!fieldTypes.includes(kind)) error = preparationText("unknownType", name);
    const before = fields.get(name);
    if (before && (before.kind !== kind || before.required !== required))
      error = preparationText("useSameTypeSameRequirement", name);
    fields.set(name, { name, kind, required });
  }
  if (fields.size > 24) error = preparationText("limit24ParametersPerForm");
  return { fields: [...fields.values()], error };
}

export function fieldError(f: Field, raw: string) {
  const v = raw.trim();
  if (!v) return f.required ? preparationText("requiredValue") : "";
  if (v.length > 1000) return preparationText("limit1000Characters");
  switch (f.kind) {
    case "entier":
      return /^-?\d+$/.test(v) && Number.isSafeInteger(Number(v))
        ? ""
        : preparationText("enterValidWholeNumber");
    case "url": {
      try {
        const u = new URL(v);
        if (/^https?:$/.test(u.protocol) && !u.username && !u.password) return "";
      } catch {
        /* field feedback */
      }
      return preparationText("httpHttpsLinkWithoutCredentials");
    }
    case "date": {
      const d = new Date(v);
      return /^\d{4}-\d{2}-\d{2}$/.test(v) &&
        Number.isFinite(d.getTime()) &&
        d.toISOString().slice(0, 10) === v
        ? ""
        : preparationText("validDateYyyyMmDd");
    }
    case "branche":
      return /(?:^[./-]|[/.]$|\.\.|\.lock(?:\/|$)|\/\/|\/\.|@\{|^@$|[\s\\~^:?*[\]\p{Cc}])/u.test(v)
        ? preparationText("invalidBranchName")
        : "";
    case "chemin":
      return /(?:^([/\\]|[a-z]:)|(?:^|[/\\])\.\.(?:[/\\]|$)|\p{Cc})/iu.test(v)
        ? preparationText("pathRelativeProjectExpected")
        : "";
    default:
      return "";
  }
}

/** Exactly one interpolation pass. User data is quoted and never becomes the command prefix. */
export function resolveMission(template: Version, values: Record<string, string>) {
  const { fields, error } = parseFields(template);
  const errors = new Map<string, string>();
  const data = (key: string) => (Object.hasOwn(values, key) ? values[key]!.trim() : "");
  for (const field of fields) {
    const why = fieldError(field, data(field.name));
    if (why) errors.set(field.name, why);
  }
  const format = (s: string) =>
    s
      .trim()
      .replace(variable, (_, key: string) =>
        data(key) ? JSON.stringify(data(key)) : preparationText("notGiven"),
      );
  const problem =
    error ||
    (!template.name.trim()
      ? preparationText("nameMission")
      : !template.body.trim()
        ? preparationText("enterInstruction")
        : !template.result.trim()
          ? preparationText("enterExpectedDeliverable")
          : "");
  const text =
    problem || errors.size
      ? ""
      : [
          preparationText("missionV", template.name.trim(), template.version),
          format(template.body),
          template.needs.trim() && preparationText("prerequisites2") + format(template.needs),
          template.exclude.trim() && "Exclusions — " + format(template.exclude),
          preparationText("expectedDeliverable2") + format(template.result),
        ]
          .filter(Boolean)
          .join("\n\n");
  return { fields, errors, problem, text };
}
