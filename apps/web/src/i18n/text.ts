import { readPref } from "../prefs.ts";
import { locale, number, type Language } from "./locale.ts";
import { catalog } from "./catalog.ts";

type Value = string | number | boolean | null | undefined;
export type Message = keyof typeof catalog;
type Fields<S extends string> = S extends `${string}{5}${string}`
  ? [Value, Value, Value, Value, Value]
  : S extends `${string}{4}${string}`
    ? [Value, Value, Value, Value]
    : S extends `${string}{3}${string}`
      ? [Value, Value, Value]
      : S extends `${string}{2}${string}`
        ? [Value, Value]
        : S extends `${string}{1}${string}`
          ? [Value]
          : [];

// Opt-in layout check. Only grow the literal part of a translated message.
// Never inspect rendered text, code, identifiers, model names or user data.
const pseudo = readPref("pseudo") === "1";
export function expand(s: string) {
  const size = Array.from(s.replace(/\{\d+\}/g, "")).length;
  if (!size) return s;
  return (
    s +
    " élargi"
      .repeat(Math.ceil((size * 0.4) / 7))
      .slice(0, Math.ceil(size * 0.4))
      .replace(/ $/, "·")
  );
}

export function formatMessage(s: string, fields: readonly Value[], grow = false) {
  return (grow ? expand(s) : s).replace(/\{(\d+)\}/g, (_, n: string) =>
    String(fields[Number(n) - 1] ?? ""),
  );
}
/** Keep feature-specific messages in the same chunk as the screen using them. */
export function translator<const T extends Record<string, readonly [string, string]>>(messages: T) {
  return <K extends keyof T & string>(key: K, ...fields: Fields<T[K][0]>): string =>
    formatMessage(messages[key]![locale().language === "fr" ? 0 : 1], fields, pseudo);
}
export const tr = translator(catalog);

type Plural = readonly [readonly [string, string], readonly [string, string]];
/** The same, for messages that have a singular and a plural: the number picks the form. */
export function chooser<const T extends Record<string, Plural>>(messages: T) {
  return <K extends keyof T & string>(key: K, n: number, ...fields: Fields<T[K][0][1]>): string => {
    const lang = locale().language;
    return formatMessage(messages[key]![lang === "fr" ? 0 : 1][form(lang, n)], fields, pseudo);
  };
}

export const plurals = {
  characters: [
    ["{1} caractère", "{1} caractères"],
    ["{1} character", "{1} characters"],
  ],
  decisionEntries: [
    ["{1} entrée", "{1} entrées"],
    ["{1} entry", "{1} entries"],
  ],
  decisionChanges: [
    ["{1} changement depuis lecture", "{1} changements depuis lecture"],
    ["{1} change since reading", "{1} changes since reading"],
  ],
  reviewFiles: [
    ["{1} fichier", "{1} fichiers"],
    ["{1} file", "{1} files"],
  ],
  reviewTests: [
    ["{1} test exécuté", "{1} tests exécutés"],
    ["{1} test run", "{1} tests run"],
  ],
  reviewHits: [
    ["{1} passage", "{1} passages"],
    ["{1} hit", "{1} hits"],
  ],
  reviewBlocks: [
    ["{1} bloc à relire", "{1} blocs à relire"],
    ["{1} block to review", "{1} blocks to review"],
  ],
  affectedFiles: [
    ["{1} fichier concerné", "{1} fichiers concernés"],
    ["{1} file affected", "{1} files affected"],
  ],
  unlistedFiles: [
    ["{1} autre fichier non listé", "{1} autres fichiers non listés"],
    ["{1} more file not listed", "{1} more files not listed"],
  ],
  reportSkipped: [
    ["{1} fichier hors de ce relevé.", "{1} fichiers hors de ce relevé."],
    ["{1} file missing from this report.", "{1} files missing from this report."],
  ],
  otherFiles: [
    ["{1} autre fichier non listé", "{1} autres fichiers non listés"],
    ["{1} other file omitted", "{1} other files omitted"],
  ],
  sections: [
    ["{1} section", "{1} sections"],
    ["{1} section", "{1} sections"],
  ],
  discussions: [
    ["{1} discussion", "{1} discussions"],
    ["{1} thread", "{1} threads"],
  ],
  columns: [
    ["{1} colonne", "{1} colonnes"],
    ["{1} column", "{1} columns"],
  ],
  rows: [
    ["{1} ligne", "{1} lignes"],
    ["{1} row", "{1} rows"],
  ],
  unread: [
    ["{1} message non lu", "{1} messages non lus"],
    ["{1} unread message", "{1} unread messages"],
  ],
  commits: [
    ["{1} commit", "{1} commits"],
    ["{1} commit", "{1} commits"],
  ],
  branches: [
    ["{1} branche", "{1} branches"],
    ["{1} branch", "{1} branches"],
  ],
  waitingForYou: [
    ["{1} t'attend", "{1} t'attendent"],
    ["{1} waiting for you", "{1} waiting for you"],
  ],
  addressed: [
    ["{1} réglée", "{1} réglées"],
    ["{1} resolved", "{1} resolved"],
  ],
  passedChecks: [
    ["{1} contrôle réussi", "{1} contrôles réussis"],
    ["{1} check passed", "{1} checks passed"],
  ],
  activeServers: [
    ["{1} actif", "{1} actifs"],
    ["{1} active", "{1} active"],
  ],
  activeRoutines: [
    ["{1} active", "{1} actives"],
    ["{1} active", "{1} active"],
  ],
  remaining: [
    ["{1} autre", "{1} autres"],
    ["{1} more", "{1} more"],
  ],
  remainingTasks: [
    ["{1} autre tâche", "{1} autres tâches"],
    ["{1} more task", "{1} more tasks"],
  ],
  tasks: [
    ["{1} tâche", "{1} tâches"],
    ["{1} task", "{1} tasks"],
  ],
  wait: [
    ["{1} t'attend", "{1} t'attendent"],
    ["{1} needs you", "{1} need you"],
  ],
  need: [
    ["{1} tâche t'attend", "{1} tâches t'attendent"],
    ["{1} task needs you", "{1} tasks need you"],
  ],
  progress: [
    ["{1} terminée sur {2}", "{1} terminées sur {2}"],
    ["{1} of {2} done", "{1} of {2} done"],
  ],
  hidden: [
    ["{1} message masqué", "{1} messages masqués"],
    ["{1} hidden message", "{1} hidden messages"],
  ],
  omitted: [
    ["{1} message masqué avant les plus récents", "{1} messages masqués avant les plus récents"],
    [
      "{1} hidden message before the latest replies",
      "{1} hidden messages before the latest replies",
    ],
  ],
  queued: [
    ["{1} message en file", "{1} messages en file"],
    ["{1} message queued", "{1} messages queued"],
  ],
  steps: [
    ["{1} étape", "{1} étapes"],
    ["{1} step", "{1} steps"],
  ],
  failures: [
    ["{1} échec", "{1} échecs"],
    ["{1} failure", "{1} failures"],
  ],
  lines: [
    ["{1} ligne de plus", "{1} lignes de plus"],
    ["{1} more line", "{1} more lines"],
  ],
  ready: [
    ["{1} prêt", "{1} prêts"],
    ["{1} ready", "{1} ready"],
  ],
  favorites: [
    ["{1} favori", "{1} favoris"],
    ["{1} favorite", "{1} favorites"],
  ],
  active: [
    ["{1} actif", "{1} actifs"],
    ["{1} active", "{1} active"],
  ],
  uses: [
    ["{1} fois", "{1} fois"],
    ["{1} time", "{1} times"],
  ],
  withChats: [
    [
      ", avec sa discussion et sa copie de travail",
      ", avec ses {1} discussions et leurs copies de travail",
    ],
    [
      ", including its conversation and working copy",
      ", including its {1} conversations and their working copies",
    ],
  ],
  records: [
    ["{1} relevé", "{1} relevés"],
    ["{1} record", "{1} records"],
  ],
  tokens: [
    ["{1} jeton", "{1} jetons"],
    ["{1} token", "{1} tokens"],
  ],
  threads: [
    ["{1} fil", "{1} fils"],
    ["{1} thread", "{1} threads"],
  ],
  roles: [
    ["{1} rôle", "{1} rôles"],
    ["{1} role", "{1} roles"],
  ],
  quotas: [
    ["{1} quota", "{1} quotas"],
    ["{1} quota", "{1} quotas"],
  ],
  models: [
    ["{1} modèle", "{1} modèles"],
    ["{1} model", "{1} models"],
  ],
  agents: [
    ["{1} agent", "{1} agents"],
    ["{1} agent", "{1} agents"],
  ],
} as const;
const rules = { fr: new Intl.PluralRules("fr"), en: new Intl.PluralRules("en") };
export function form(lang: Language, n: number) {
  return rules[lang].select(n) === "one" ? 0 : 1;
}
export function count(key: keyof typeof plurals, n: number, total?: number) {
  const lang = locale().language;
  return formatMessage(
    plurals[key][lang === "fr" ? 0 : 1][form(lang, n)],
    [number(n), total === undefined ? "" : number(total)],
    pseudo,
  );
}
