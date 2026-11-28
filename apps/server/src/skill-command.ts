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

/**
 * The words of a line, split as both shells split it, or why it is refused. Only double quotes
 * group words: single quotes quote in sh and not in cmd.exe, and a backslash or a caret before
 * a quote escapes it in one shell and not in the other, so they are refused rather than
 * guessed at. Inside double quotes `$`, `` ` `` and `%` still expand, in sh or in cmd.exe.
 */
export function commandWords(command: string): { words: string[] } | { refused: string } {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quoted = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === '"') {
      const before = command[i - 1];
      if (before === "\\" || before === "^") return { refused: REFUSED.quote };
      quoted = !quoted;
      inWord = true;
      continue;
    }
    if (/[\r\n\0]/.test(c)) return { refused: REFUSED.chain };
    if ("$`%".includes(c)) return { refused: REFUSED.expand };
    if (quoted) {
      word += c;
      continue;
    }
    if (c === " " || c === "\t") {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
      continue;
    }
    if ("&|;<>()".includes(c)) return { refused: REFUSED.chain };
    if (c === "'") return { refused: REFUSED.quote };
    word += c;
    inWord = true;
  }
  if (quoted) return { refused: REFUSED.open };
  if (inWord) words.push(word);
  return { words };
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
  const it = INTERPRETERS[name];
  if (!it) return false;
  return args.some((a) => {
    // A module given as a data: URL is code too (`node --import=data:…`).
    if (/data:/i.test(a)) return true;
    if (it.long.some((l) => a === l || a.startsWith(`${l}=`))) return true;
    return (
      /^-[A-Za-z]+$/.test(a) &&
      a
        .slice(1)
        .split("")
        .some((c) => it.short.includes(c))
    );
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

const VERSION = /^[0-9A-Za-z.^~*+-]+$/;

/** A package word, `name` or `@scope/name`, with a plain version or tag after `@`. */
function packageName(word: string): string | undefined {
  const m = /^(@[\w.-]+\/[\w.-]+|[\w.-]+)(?:@(.+))?$/.exec(word);
  if (!m) return undefined;
  if (m[2] !== undefined && !VERSION.test(m[2])) return undefined;
  return m[1]!.toLowerCase();
}

/** What MoonAgentic makes of a command typed to install skills: see {@link SkillCommandCheck}. */
export function checkSkillCommand(command: string): SkillCommandCheck {
  const split = commandWords(command.trim());
  if ("refused" in split) return { kind: "refused", reason: split.refused };
  const words = split.words;
  if (!words.length) return { kind: "refused", reason: "La commande est vide." };

  let at = launcherLength(words);
  const launched = at > 0;
  // npx options before the package: only « yes », said in any of its forms, keeps it known.
  let plain = true;
  while (launched && at < words.length && words[at]!.startsWith("-")) {
    const o = words[at]!;
    if (o === "--") {
      at++;
      break;
    }
    if (o === "-c" || o === "--call" || o.startsWith("--call=")) {
      return { kind: "refused", reason: REFUSED.call };
    }
    if (!["-y", "--yes", "-q", "--quiet", "--silent"].includes(o)) plain = false;
    // `-p x` and `--package x` start another package's program: the next word is its value.
    if (o === "-p" || o === "--package") at++;
    at++;
  }
  const program = words[at] ?? "";
  const name = programName(program);
  if (SHELLS.has(name)) return { kind: "refused", reason: REFUSED.shell };
  if (runsInline(name, words.slice(at + 1))) return { kind: "refused", reason: REFUSED.inline };
  if (!launched) return { kind: "unknown" };
  const pkg = packageName(program);
  if (plain && pkg && (KNOWN_INSTALLERS as readonly string[]).includes(pkg)) {
    return { kind: "known" };
  }
  return { kind: "unknown" };
}
