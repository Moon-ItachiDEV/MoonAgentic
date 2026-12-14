import type { Role } from "@moonagentic/protocol";
import { hash } from "../preparation/file-store.ts";
import type { Corpus, Mission } from "./corpus.ts";

export type Outcome = "answered" | "error" | "timeout" | "missing" | "declined";
export interface Attempt {
  mission: number;
  repeat: number;
  digest: string;
  outcome: Outcome;
  answers: string[];
  corrections: number | null;
  durationMs: number | null;
  tokens: number | null;
  // Integer millionths of one currency unit. Zero is observed, null is unknown.
  expense: { currency: string; micros: number } | null;
}
export interface Variant {
  name: string;
  samples: Attempt[];
}
export interface Archive {
  format: "moonagentic/agent-traces/1";
  source: "synthetic" | "archive";
  corpus: Corpus;
  fingerprint: string;
  variants: Variant[];
}
export const maxBytes = 4 * 1024 * 1024;
export const roleNames = {
  orchestrateur: "orchestrator",
  builder: "builder",
  reviewer: "reviewer",
  recherche: "searchTitle",
  tests: "tests",
  redaction: "writing",
} as const satisfies Record<Role, string>;
type Problem = "format" | "size" | "revision" | "matrix" | "budget" | "secure";
export class InvalidExperiment extends Error {
  readonly problem: Problem;
  constructor(problem: Problem = "format") {
    super(problem);
    this.problem = problem;
  }
}
function check(value: unknown, reason: Problem = "format"): asserts value {
  if (!value) throw new InvalidExperiment(reason);
}
// Read only fixed keys. Imported HTML, paths and scripts never become UI
// commands or generators. Error messages must not echo the original data.
function object(input: unknown, keys: string): Record<string, unknown> {
  check(input && typeof input === "object" && !Array.isArray(input));
  const fields = keys.split(" ");
  check(
    fields.length === Object.keys(input).length && fields.every((key) => Object.hasOwn(input, key)),
  );
  return input as Record<string, unknown>;
}
function list(input: unknown, min: number, max: number): unknown[] {
  check(Array.isArray(input) && input.length >= min && input.length <= max);
  return input;
}
function integer(input: unknown, min: number, max: number) {
  check(typeof input === "number" && Number.isSafeInteger(input) && input >= min && input <= max);
  return input;
}
const measured = (input: unknown, max: number) => (input === null ? null : integer(input, 0, max));
function word(value: unknown, max: number, empty = false) {
  check(
    typeof value === "string" &&
      value.length <= max &&
      (empty || value.trim()) &&
      !/[\u202A-\u202E\u2066-\u2069]/u.test(value),
  );
  return value;
}
function oneOf<const T extends readonly string[]>(value: unknown, allowed: T) {
  check(typeof value === "string" && allowed.includes(value));
  return value as T[number];
}
function parseMission(value: unknown): Mission {
  const m = object(value, "role title initial tests");
  return {
    role: oneOf(m.role, Object.keys(roleNames)) as Role,
    title: word(m.title, 120),
    initial: word(m.initial, 8192),
    tests: list(m.tests, 1, 16).map((entry) => {
      const t = object(entry, "question expected");
      return { question: word(t.question, 512), expected: word(t.expected, 1024) };
    }),
  };
}
export function parseCorpus(value: unknown): Corpus {
  const c = object(value, "version repetitions missions");
  check(c.version === 1);
  const missions = list(c.missions, 1, 60).map(parseMission);
  check(new Set(missions.map((t) => t.title.trim().normalize())).size === missions.length);
  return { version: 1, repetitions: integer(c.repetitions, 1, 10), missions };
}
async function digest(value: unknown) {
  check(globalThis.crypto?.subtle, "secure");
  return hash(new TextEncoder().encode(JSON.stringify(value)).buffer);
}
export async function freeze(input: unknown) {
  const corpus = parseCorpus(input);
  const marks = await Promise.all(corpus.missions.map((m) => digest([corpus.version, m])));
  const fingerprint = await digest([corpus.version, corpus.repetitions, marks]);
  return { corpus, marks, fingerprint };
}

function expense(input: unknown) {
  if (input === null) return null;
  const cost = object(input, "currency micros");
  const currency = word(cost.currency, 3);
  check(/^[A-Z]{3}$/.test(currency));
  return { currency, micros: integer(cost.micros, 0, 1e12) };
}
function readVariant(
  value: unknown,
  { corpus, marks }: Awaited<ReturnType<typeof freeze>>,
): Variant {
  const v = object(value, "name samples");
  const name = word(v.name, 100).trim();
  const count = corpus.missions.length * corpus.repetitions;
  check(Array.isArray(v.samples) && v.samples.length === count, "matrix");
  const used = new Set<number>();
  const samples = v.samples.map((row): Attempt => {
    const r = object(
      row,
      "mission repeat digest outcome answers corrections durationMs tokens expense",
    );
    const mission = integer(r.mission, 1, corpus.missions.length);
    const repeat = integer(r.repeat, 1, corpus.repetitions);
    const index = (mission - 1) * corpus.repetitions + repeat;
    check(!used.has(index), "matrix");
    used.add(index);
    check(r.digest === marks[mission - 1], "revision");
    const outcome = oneOf(r.outcome, ["answered", "error", "timeout", "missing", "declined"]);
    const length = outcome === "answered" ? corpus.missions[mission - 1]!.tests.length : 0;
    const answers = list(r.answers, length, length).map((a) => word(a, 1024, true));
    return {
      mission,
      repeat,
      digest: marks[mission - 1]!,
      outcome,
      answers,
      corrections: measured(r.corrections, 1e5),
      durationMs: measured(r.durationMs, 31 * 86400000),
      tokens: measured(r.tokens, 1e9),
      expense: expense(r.expense),
    };
  });
  samples.sort((a, b) => a.mission - b.mission || a.repeat - b.repeat);
  return { name, samples };
}

export function parseFile(text: string): unknown {
  check(text.length <= maxBytes && new TextEncoder().encode(text).length <= maxBytes, "size");
  try {
    return JSON.parse(text);
  } catch {
    throw new InvalidExperiment();
  }
}
export async function readArchive(value: unknown, expectedFingerprint?: string): Promise<Archive> {
  const f = object(value, "format source corpus fingerprint variants");
  check(f.format === "moonagentic/agent-traces/1");
  const frozen = await freeze(f.corpus);
  check(
    f.fingerprint === frozen.fingerprint &&
      (!expectedFingerprint || expectedFingerprint === frozen.fingerprint),
    "revision",
  );
  const variants = list(f.variants, 2, 6).map((v) => readVariant(v, frozen));
  check(new Set(variants.map((v) => v.name.normalize().toLowerCase())).size === variants.length);
  return {
    format: f.format,
    source: oneOf(f.source, ["synthetic", "archive"]),
    corpus: frozen.corpus,
    fingerprint: frozen.fingerprint,
    variants,
  };
}

export async function template(input: unknown): Promise<Archive> {
  const { corpus, marks, fingerprint } = await freeze(input);
  return {
    format: "moonagentic/agent-traces/1",
    source: "archive",
    corpus,
    fingerprint,
    variants: ["A", "B"].map((name) => ({
      name,
      samples: marks.flatMap((digest, i) =>
        Array.from({ length: corpus.repetitions }, (_, j): Attempt => ({
          mission: i + 1,
          repeat: j + 1,
          digest,
          outcome: "missing",
          answers: [],
          corrections: null,
          durationMs: null,
          tokens: null,
          expense: null,
        })),
      ),
    })),
  };
}
