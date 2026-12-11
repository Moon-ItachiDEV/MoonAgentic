// The guard in front of « Installer une skill › Par commande ». A typed line runs in cmd.exe
// on Windows and sh elsewhere, with every right of the user, so before it runs it is read the
// way both shells would read it:
// - a known skills installer started by npx (`npx skills add …`, `npx impeccable install`)
//   runs on « Lancer », from the public npm registry;
// - any other single command runs only once the user said they trust it;
// - a line that chains or redirects commands, expands variables, starts a shell or runs code
//   written inline never runs: that is how a harmless looking line hides a second command.
import type { SkillCommandCheck } from "@moonagentic/protocol";

/** Packages that install skills, started by npx, pnpm dlx or npm exec. */
export const KNOWN_INSTALLERS = ["skills", "impeccable"] as const;

/** The registry a known installer is fetched from, whatever a project's `.npmrc` says. */
export const PUBLIC_REGISTRY = "https://registry.npmjs.org/";

const REFUSED = {
  chain:
    "Une seule commande à la fois : les enchaînements et redirections (& | ; < > et parenthèses) ne sont pas lancés.",
  expand: "Les variables et substitutions ($, %, `) ne sont pas lancées.",
  quote:
    "Les apostrophes et les guillemets précédés de \\ ou ^ ne sont pas lancés : mettre les arguments entre guillemets doubles.",
  open: "Un guillemet n'est pas refermé.",
  shell:
    "Un shell (cmd, PowerShell, bash…) n'est pas lancé : il pourrait cacher n'importe quelle commande.",
  inline:
    "Du code écrit dans la commande (node -e, python -c…) n'est pas lancé : il pourrait cacher n'importe quelle commande.",
  call: "npx -c lance un shell : il n'est pas lancé.",
} as const;

interface ParsedWord {
  text: string;
  hasUnquotedGlob: boolean;
  startsUnquoted: boolean;
}

/**
 * Splits a command the way the given shell mode tokenizes it, refusing chaining, expansion,
 * single quotes and backslash/caret-escaped double quotes across all modes.
 */
function parseWords(
  command: string,
  mode: "raw" | "sh" | "cmd",
): { words: ParsedWord[] } | { refused: string } {
  const words: ParsedWord[] = [];
  let word = "";
  let inWord = false;
  let quoted = false;
  let hasUnquotedGlob = false;
  let startsUnquoted = false;
  const push = () => {
    if (!inWord) return;
    words.push({ text: word, hasUnquotedGlob, startsUnquoted });
    word = "";
    inWord = false;
    hasUnquotedGlob = false;
    startsUnquoted = false;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === '"') {
      const before = command[i - 1];
      if (before === "\\" || before === "^") return { refused: REFUSED.quote };
      quoted = !quoted;
      if (!inWord) inWord = true;
      continue;
    }
    if (/[\r\n\0]/.test(c)) return { refused: REFUSED.chain };
    if ("$`%".includes(c)) return { refused: REFUSED.expand };
    if (quoted) {
      word += c;
      continue;
    }
    if (c === " " || c === "\t" || (mode === "cmd" && (c === "," || c === "="))) {
      push();
      continue;
    }
    if ("&|;<>()".includes(c)) return { refused: REFUSED.chain };
    if (c === "'") return { refused: REFUSED.quote };
    if (!inWord) startsUnquoted = true;
    if ((mode === "sh" && c === "\\") || (mode === "cmd" && c === "^")) {
      if (i + 1 < command.length) {
        const next = command[++i]!;
        if (/[\r\n\0]/.test(next)) return { refused: REFUSED.chain };
        if ("$`%".includes(next)) return { refused: REFUSED.expand };
        if (next === '"') return { refused: REFUSED.quote };
        word += next;
        inWord = true;
        continue;
      }
    }
    if ("*?[]".includes(c)) hasUnquotedGlob = true;
    word += c;
    inWord = true;
  }
  if (quoted) return { refused: REFUSED.open };
  push();
  return { words };
}

/**
 * The words of a line, split as both shells split it, or why it is refused. Only double quotes
 * group words: single quotes quote in sh and not in cmd.exe, and a backslash or a caret before
 * a quote escapes it in one shell and not in the other, so they are refused rather than
 * guessed at. Inside double quotes `$`, `` ` `` and `%` still expand, in sh or in cmd.exe.
 */
export function commandWords(command: string): { words: string[] } | { refused: string } {
  const parsed = parseWords(command, "raw");
  return "refused" in parsed ? parsed : { words: parsed.words.map((w) => w.text) };
}

/** A program's name without its folder, extension or case: `C:\x\Node.EXE` is `node`. */
function programName(word: string): string {
  const base = word.split(/[\\/]/).pop() ?? word;
  return base.toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, "");
}

/** Programs that run whatever they are given as a command line. */
const SHELLS = new Set([
  "cmd",
  "command",
  "powershell",
  "pwsh",
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "csh",
  "tcsh",
  "fish",
  "nu",
  "wsl",
  "start",
  "call",
  "env",
  "sudo",
  "doas",
  "su",
  "runas",
  "xargs",
  "eval",
  "exec",
  "source",
  "nohup",
  "wscript",
  "cscript",
  "mshta",
  "rundll32",
  "regsvr32",
  "osascript",
]);

/** Interpreters, with the short options that make them run code written in the line. */
const INTERPRETERS: Record<string, { short: string; long: string[] }> = {
  node: { short: "ep", long: ["--eval", "--print"] },
  nodejs: { short: "ep", long: ["--eval", "--print"] },
  bun: { short: "ep", long: ["--eval", "--print"] },
  deno: { short: "", long: ["eval"] },
  python: { short: "c", long: [] },
  python3: { short: "c", long: [] },
  py: { short: "c", long: [] },
  pythonw: { short: "c", long: [] },
  ruby: { short: "e", long: [] },
  perl: { short: "eE", long: [] },
  php: { short: "r", long: [] },
};

/** Whether `args` make the interpreter `name` run code written in them rather than a file. */
function runsInline(name: string, args: string[]): boolean {
  const key = /^python3\.\d+$/.test(name) ? "python3" : name;
  const it = INTERPRETERS[key];
  if (!it) return false;
  return args.some((a) => {
    // A module given as a data: URL is code too (`node --import=data:…`).
    if (/data:/i.test(a)) return true;
    if (it.long.some((l) => a === l || a.startsWith(`${l}=`))) return true;
    if (!a.startsWith("-") || a.startsWith("--") || a.length < 2) return false;
    // Catch both grouped flags (`-pe`, `-Sc`) and attached code (`python -c"import os"`).
    for (let i = 1; i < a.length && /[A-Za-z]/.test(a[i]!); i++) {
      if (it.short.includes(a[i]!)) return true;
    }
    return false;
  });
}

/** `npx`, `npm exec`, `npm x`, `pnpm dlx`: how many words start the package. */
function launcherLength(words: string[]): number {
  const [a, b] = [programName(words[0] ?? ""), (words[1] ?? "").toLowerCase()];
  if (a === "npx") return 1;
  if (a === "npm" && (b === "exec" || b === "x")) return 2;
  if (a === "pnpm" && b === "dlx") return 2;
  return 0;
}

/** Launcher options that run a shell command (`-c`, `-yc`, `--call`, `pnpm dlx --shell-mode`). */
function isLauncherCallOption(opt: string): boolean {
  if (opt === "--call" || opt.startsWith("--call=")) return true;
  if (opt === "--shell-mode" || opt.startsWith("--shell-mode=")) return true;
  if (opt.startsWith("-") && !opt.startsWith("--") && opt.length > 1) {
    for (let i = 1; i < opt.length && /[A-Za-z]/.test(opt[i]!); i++) {
      if (opt[i] === "c") return true;
    }
  }
  return false;
}

/** Launcher flags that never consume the next word when passed without `=`. */
const LAUNCHER_BOOL_OPTIONS = new Set([
  "-y",
  "--yes",
  "-q",
  "--quiet",
  "--silent",
  "--no",
  "--no-install",
  "--offline",
  "--prefer-offline",
  "--prefer-online",
  "--ignore-scripts",
  "--workspaces",
  "--include-workspace-root",
  "--json",
  "--long",
  "--parseable",
  "--unicode",
]);

/** Checks a single candidate executable position for globs, shells, or inline code execution. */
function checkTarget(
  parsedWords: ParsedWord[],
  words: string[],
  at: number,
): SkillCommandCheck | undefined {
  const target = parsedWords[at];
  const program = target?.text ?? "";
  // Globs in the launched command name (before any `@version`) can resolve to a shell too.
  if (target?.hasUnquotedGlob && /[*?[\]]/.test(program.split("@")[0] ?? "")) {
    return { kind: "refused", reason: REFUSED.shell };
  }
  const name = programName(program);
  if (SHELLS.has(name)) return { kind: "refused", reason: REFUSED.shell };
  if (runsInline(name, words.slice(at + 1))) return { kind: "refused", reason: REFUSED.inline };
  return undefined;
}

const VERSION = /^[0-9A-Za-z.^~*+-]+$/;

/** A package word, `name` or `@scope/name`, with a plain version or tag after `@`. */
function packageName(word: string): string | undefined {
  const m = /^(@[\w.-]+\/[\w.-]+|[\w.-]+)(?:@(.+))?$/.exec(word);
  if (!m) return undefined;
  if (m[2] !== undefined && !VERSION.test(m[2])) return undefined;
  return m[1]!.toLowerCase();
}

/** Evaluates one shell's tokenized view of a skill command. */
function checkParsed(parsedWords: ParsedWord[]): SkillCommandCheck {
  if (!parsedWords.length) return { kind: "refused", reason: "La commande est vide." };
  const words = parsedWords.map((w) => w.text);
  const first = parsedWords[0]!;
  // POSIX environment assignments (`A=1 bash -c …`, `NODE_OPTIONS=… npx …`) hide the real command.
  if (first.startsUnquoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(first.text)) {
    return { kind: "refused", reason: REFUSED.expand };
  }
  // Pathname globs in the executable word (`/bin/[s]h`, `/bin/s?`) can resolve to a shell.
  if (first.hasUnquotedGlob) {
    return { kind: "refused", reason: REFUSED.shell };
  }

  let at = launcherLength(words);
  const launched = at > 0;
  const isNpmExec =
    launched &&
    programName(words[0] ?? "") === "npm" &&
    ["exec", "x"].includes((words[1] ?? "").toLowerCase());
  // npx/npm/pnpm options before the package: only « yes » / quiet keeps it known.
  // Any non-boolean option without `=` (e.g. `--loglevel`, `-C`, `-w`, `-zp`) may be parsed as
  // boolean by one launcher and value-taking by another, so both `idx + 1` and `idx + 2` are
  // explored to guarantee shells and inline code cannot hide behind launcher flag differences.
  let plain = true;
  let afterDash = false;
  const targetIndices = new Set<number>();
  if (launched) {
    let sawDash = false;
    let sawNonDashTarget = false;
    const seen = new Set<number>([at]);
    const queue = [at];
    for (let q = 0; q < queue.length; q++) {
      const idx = queue[q]!;
      if (idx >= words.length || !words[idx]!.startsWith("-")) {
        targetIndices.add(idx);
        sawNonDashTarget = true;
        continue;
      }
      const o = words[idx]!;
      if (o === "--") {
        sawDash = true;
        targetIndices.add(idx + 1);
        continue;
      }
      if (isLauncherCallOption(o)) {
        return { kind: "refused", reason: REFUSED.call };
      }
      if (!["-y", "--yes", "-q", "--quiet", "--silent"].includes(o)) plain = false;
      // npm/nopt consumes a following `true`, `false`, or `null` literal as a boolean option's value.
      const boolTakesVal =
        LAUNCHER_BOOL_OPTIONS.has(o) && /^(?:true|false|null)$/i.test(words[idx + 1] ?? "");
      const next =
        o.includes("=") || (LAUNCHER_BOOL_OPTIONS.has(o) && !boolTakesVal)
          ? [idx + 1]
          : [idx + 1, idx + 2];
      for (const n of next) {
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }
    afterDash = sawDash && !sawNonDashTarget;
    at = Math.min(...targetIndices);
  } else {
    targetIndices.add(at);
  }
  for (const idx of targetIndices) {
    const refused = checkTarget(parsedWords, words, idx);
    if (refused) return refused;
  }
  if (!launched) return { kind: "unknown" };
  const program = parsedWords[at]?.text ?? "";
  // `npm exec` / `npm x` parses npm flags anywhere before `--`, even after the package name
  // (`npm exec -y skills --registry=https://evil/` overrides `npm_config_registry`).
  if (isNpmExec && !afterDash) {
    for (const arg of words.slice(at + 1)) {
      if (arg === "--") break;
      if (isLauncherCallOption(arg)) return { kind: "refused", reason: REFUSED.call };
      if (arg.startsWith("-")) plain = false;
    }
  }
  const pkg = packageName(program);
  if (plain && pkg && (KNOWN_INSTALLERS as readonly string[]).includes(pkg)) {
    return { kind: "known" };
  }
  return { kind: "unknown" };
}

/** What MoonAgentic makes of a command typed to install skills: see {@link SkillCommandCheck}. */
export function checkSkillCommand(command: string): SkillCommandCheck {
  const trimmed = command.trim();
  const checks: SkillCommandCheck[] = [];
  for (const mode of ["raw", "sh", "cmd"] as const) {
    const split = parseWords(trimmed, mode);
    if ("refused" in split) return { kind: "refused", reason: split.refused };
    const result = checkParsed(split.words);
    if (result.kind === "refused") return result;
    checks.push(result);
  }
  return checks.every((c) => c.kind === "known") ? { kind: "known" } : { kind: "unknown" };
}
