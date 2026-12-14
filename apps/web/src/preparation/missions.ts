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
const variable = /\{\{([\p{L}][\p{L}0-9_-]{0,40})(?::([a-z]+))?(\?)?\}\}/gu;
export function parseFields(t: Template) {
  const fields = new Map<string, Field>();
  const input = [t.body, t.needs, t.exclude, t.result].join("\n");
  let error = "";
  if (/\{\{|\}\}/.test(input.replace(variable, "")))
    error = "Vérifie les doubles accolades et le nom du champ.";
  for (const match of input.matchAll(variable)) {
    const name = match[1]!,
      kind = (match[2] ?? "texte") as Kind;
    const required = !match[3];
    if (!fieldTypes.includes(kind)) error = `Type inconnu pour « ${name} ».`;
    const before = fields.get(name);
    if (before && (before.kind !== kind || before.required !== required))
      error = `Utilise le même type et la même obligation pour « ${name} ».`;
    fields.set(name, { name, kind, required });
  }
  if (fields.size > 24) error = "Limite de 24 paramètres par formulaire.";
  return { fields: [...fields.values()], error };
}

export function fieldError(f: Field, raw: string) {
  const v = raw.trim();
  if (!v) return f.required ? "Valeur obligatoire." : "";
  if (v.length > 1000) return "Limite de 1 000 caractères.";
  switch (f.kind) {
    case "entier":
      return /^-?\d+$/.test(v) && Number.isSafeInteger(Number(v))
        ? ""
        : "Indique un entier valide.";
    case "url": {
      try {
        const u = new URL(v);
        if (/^https?:$/.test(u.protocol) && !u.username && !u.password) return "";
      } catch {
        /* field feedback */
      }
      return "Lien HTTP ou HTTPS sans identifiants.";
    }
    case "date": {
      const d = new Date(v);
      return /^\d{4}-\d{2}-\d{2}$/.test(v) &&
        Number.isFinite(d.getTime()) &&
        d.toISOString().slice(0, 10) === v
        ? ""
        : "Date valide au format AAAA-MM-JJ.";
    }
    case "branche":
      return /(?:^[./-]|[/.]$|\.\.|\.lock(?:\/|$)|\/\/|\/\.|@\{|^@$|[\s\\~^:?*[\]\p{Cc}])/u.test(v)
        ? "Nom de branche invalide."
        : "";
    case "chemin":
      return /(?:^([/\\]|[a-z]:)|(?:^|[/\\])\.\.(?:[/\\]|$)|\p{Cc})/iu.test(v)
        ? "Chemin relatif au projet attendu."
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
        data(key) ? JSON.stringify(data(key)) : "(non indiqué)",
      );
  const problem =
    error ||
    (!template.name.trim()
      ? "Nomme la mission."
      : !template.body.trim()
        ? "Indique la consigne."
        : !template.result.trim()
          ? "Indique le livrable attendu."
          : "");
  const text =
    problem || errors.size
      ? ""
      : [
          `Mission « ${template.name.trim()} » · v${template.version}`,
          format(template.body),
          template.needs.trim() && "Prérequis — " + format(template.needs),
          template.exclude.trim() && "Exclusions — " + format(template.exclude),
          "Livrable attendu — " + format(template.result),
        ]
          .filter(Boolean)
          .join("\n\n");
  return { fields, errors, problem, text };
}
