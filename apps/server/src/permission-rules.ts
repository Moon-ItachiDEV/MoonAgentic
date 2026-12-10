import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type * as acp from "@agentclientprotocol/sdk";

/**
 * What passes without asking in « Demande d'abord » and « Éditions auto », and what
 * « Autoriser pour ce fil » remembers. Reading a project never changes it: a review that reads
 * thirty files must not ask thirty times. A command passes only when every part of it is known
 * to only read, and in « Éditions auto » a file edit passes only when every target path stays
 * inside the thread's folder.
 */

/** The option MoonAgentic adds to a request: allow this call and every similar one in the thread. */
export const THREAD_GRANT_OPTION = "moon:thread";

/** Kinds of tool call that only read. */
const READ_KINDS = new Set(["read", "search", "think"]);

/** Programs that only read, whatever their arguments (those with write/exec flags are below). */
const READ_PROGRAMS = new Set([
  "cat",
  "head",
  "tail",
  "ls",
  "wc",
  "grep",
  "egrep",
  "fgrep",
  "pwd",
  "echo",
  "printf",
  "cut",
  "tr",
  "nl",
  "stat",
  "du",
  "df",
  "which",
  "jq",
  "diff",
  "basename",
  "dirname",
  "realpath",
  "true",
  // PowerShell, as Windows agents write it.
  "get-content",
  "gc",
  "type",
  "dir",
  "get-childitem",
  "gci",
  "get-item",
  "get-location",
  "get-date",
  "select-string",
  "select-object",
  "measure-object",
  "sort-object",
  "format-list",
  "format-table",
  "write-output",
  "write-host",
  "out-string",
  "findstr",
]);

/**
 * Shell wrappers, privilege/exec launchers and programs that run the command given after them
 * (`timeout 60 …`, `nohup …`): never blanket-granted « pour ce fil », or the grant given for
 * `timeout 60 npm test` would let `timeout 60 rm -rf .` through.
 */
const UNGRANTABLE_PROGRAMS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "fish",
  "ksh",
  "cmd",
  "powershell",
  "pwsh",
  "env",
  "xargs",
  "eval",
  "exec",
  "sudo",
  "su",
  "doas",
  "timeout",
  "gtimeout",
  "nohup",
  "nice",
  "ionice",
  "time",
  "command",
  "builtin",
  "stdbuf",
  "setsid",
  "chrt",
  "taskset",
  "watch",
  "flock",
  "unbuffer",
  "chroot",
  "runuser",
  "script",
  "caffeinate",
  "systemd-run",
  "start",
  "start-process",
  "saps",
  "invoke-expression",
  "iex",
  "invoke-command",
  "icm",
  // General-purpose interpreters and command-running tools: a blanket grant for one
  // invocation (`node check.js`, `python3 -m pytest`) would allow arbitrary inline code
  // (`-e`, `-c`, `1e`) for the rest of the thread.
  "node",
  "python",
  "python3",
  "py",
  "bun",
  "deno",
  "ruby",
  "perl",
  "php",
  "lua",
  "awk",
  "gawk",
  "mawk",
  "nawk",
  "sed",
  "docker",
  "podman",
  "ssh",
  "make",
  "tsx",
  "ts-node",
  "jiti",
  "zx",
]);

/** Versioned or aliased interpreter/shell binaries (`python3.12`, `nodejs`, `php8.3`, `pypy3`…). */
const UNGRANTABLE_PATTERN =
  /^(?:python|pythonw|pypy|jython|node|nodejs|ruby|perl|php|lua|luajit|awk|gawk|mawk|nawk|sed|gsed|gmake|pwsh|bash|zsh|ksh|dash|ash|csh|tcsh|fish)(?:(?:\d+(?:\.\d+)*)|-preview)?$/;

const isUngrantableProgram = (prog: string): boolean =>
  UNGRANTABLE_PROGRAMS.has(prog) || UNGRANTABLE_PATTERN.test(prog);

/**
 * Runners of the package or program named after them: their grant names it too, or the grant
 * given for `npx vitest` would let `npx rimraf .` through.
 */
const PACKAGE_RUNNERS = new Set(["npx", "pnpx", "bunx", "uvx"]);

/** Programs whose `run` (or `exec`) starts the program named next: `uv run pytest`. */
const RUN_LAUNCHERS = new Set([
  "uv",
  "poetry",
  "pipenv",
  "pipx",
  "pdm",
  "hatch",
  "rye",
  "conda",
  "mamba",
  "micromamba",
  "pixi",
  "bundle",
]);

/** Git subcommands never granted « pour ce fil »: each one may run any program. */
const GIT_LAUNCHERS = new Set(["config", "difftool", "mergetool", "filter-branch"]);

/** Git subcommands that only read. */
const GIT_READ = new Set([
  "show",
  "log",
  "diff",
  "status",
  "blame",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "grep",
  "describe",
  "shortlog",
  "cat-file",
  "merge-base",
  "rev-list",
  "remote",
  "branch",
  "tag",
]);

/** Safe git global flags accepted before the subcommand. */
const GIT_SAFE_GLOBAL = new Set(["--no-pager", "-P", "--no-optional-locks", "--literal-pathspecs"]);

/**
 * Redirects that only silence or merge stderr/null output, at a token boundary. `> nul` is not
 * one: for bash, Git Bash on Windows included, `nul` is a file of the folder it writes.
 */
const QUIET_REDIRECT = /^(?:2>&1|2?>\s*\/dev\/null|2?>\s*\$[nN][uU][lL])(?=$|[\s;|&])/;

/** Characters or expansions that can run arbitrary code or hide commands even inside quotes. */
const ALWAYS_UNSAFE = /[\n\r\0`]|[$][({]/;

/**
 * A block of PowerShell's `Where-Object` that only compares what goes through the pipe:
 * `{ $_.FullName -notmatch 'dist|build' -and $_.Length -gt 100 }`. A property of the object,
 * a comparison, a value written out; nothing is called, nothing expands, nothing follows.
 */
const FILTER_VALUE = String.raw`(?:'[^']*'|-?\d+(?:\.\d+)?|\$true|\$false|\$null)`;
const FILTER_TEST = String.raw`\$_(?:\.[A-Za-z_]\w*){0,3}\s+-[ci]?(?:eq|ne|gt|ge|lt|le|(?:not)?(?:like|match|contains|in))\s+${FILTER_VALUE}`;
const FILTER_BLOCK = new RegExp(
  String.raw`^\{\s*${FILTER_TEST}(?:\s+-(?:and|or)\s+${FILTER_TEST})*\s*\}(?=$|[\s;|&])`,
  "i",
);
/**
 * True when a script given to sh, bash or zsh holds what would be read as PowerShell's filter:
 * it never is one there. Braces the script quotes (`rg 'a{2}'`) are text, as ever.
 */
const posixBlock = (script: string): boolean =>
  !!tokenize(script)?.some((seg) => seg.includes(FILTER));
/** Stands for such a block among a command's words: no word of a command can spell it. */
const FILTER = "\0filter";
/** PowerShell's filter, by its name and its alias (`where.exe` of Windows only finds files). */
const FILTER_PROGRAMS = new Set(["where-object", "where"]);

/** Flags of a shell that change nothing of what its script does. */
const SHELL_PLAIN_FLAG = /^-(l|NoProfile|NoLogo|NonInteractive)$/i;

/** Folders whose programs are the system's own, not files of the project. */
const SYSTEM_PROGRAM = /^\/(?:usr\/(?:local\/)?)?s?bin\/[^\\/]+$/;

/**
 * A program word that names the system's program: a bare name, found on the PATH, or one in
 * the system's folders. Given by another path (`./sh`, `sub/../bash`), it is a file of the
 * project, whatever its name.
 */
const systemWord = (word: string | undefined): boolean =>
  !!word &&
  (!/[\\/]/.test(word) ||
    SYSTEM_PROGRAM.test(word) ||
    (/^[a-z]:[\\/]windows[\\/](?:system32|syswow64)[\\/]/i.test(word) &&
      !/[\\/]\.\.?(?:[\\/]|$)/.test(word)));

/**
 * True when `arg` is the long option or a shorter spelling of it: GNU programs and git take
 * `--out=x` for `--output=x`.
 */
const spells = (arg: string, option: string): boolean => {
  const name = arg.split("=")[0]!;
  return name.length > 2 && option.startsWith(name);
};

/** Keys ACP agents use to carry a shell command in `rawInput`. */
const COMMAND_KEYS = ["command", "cmd", "commandLine", "CommandLine", "command_line"] as const;

/** The command a tool call runs, as the agent sent it. */
export function commandOf(call: acp.ToolCallUpdate | acp.ToolCall): string | undefined {
  const rawInput = call.rawInput;
  const raw =
    rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
      ? (rawInput as Record<string, unknown>)
      : undefined;
  const present = raw ? COMMAND_KEYS.filter((k) => raw[k] !== undefined) : [];
  // Conflicting command fields (`{ command: "ls", CommandLine: "rm -rf /" }`) never pass.
  if (present.length > 1) return undefined;
  const command = present.length === 1 ? raw![present[0]!] : undefined;
  if (typeof command === "string") {
    if (raw?.args === undefined) return unwrap(command);
    // { command: "find", args: [".", "-delete"] }: the arguments count as much as the program.
    if (!Array.isArray(raw.args) || !raw.args.every((a) => typeof a === "string")) return undefined;
    return unwrap([command, ...(raw.args as string[]).map(shellWord)].join(" "));
  }
  if (Array.isArray(command) && command.every((c) => typeof c === "string")) {
    const parts = command as string[];
    // ["bash", "-lc", "git diff"]: the shell's script is the command (only when it is the sole
    // arg, and the shell is the system's: `./sh` is a file of the project).
    const first = systemWord(parts[0]) ? program(parts[0]) : "";
    if (
      first === "bash" ||
      first === "sh" ||
      first === "zsh" ||
      first === "powershell" ||
      first === "pwsh"
    ) {
      const shell = parts.findIndex((p) => /^-(l?c|Command)$/i.test(p));
      // Any other flag before it (`--rcfile x -i`, `-File x.ps1`) runs more than the script.
      const plain = parts.slice(1, shell).every((p) => SHELL_PLAIN_FLAG.test(p));
      if (
        shell >= 0 &&
        plain &&
        parts.length === shell + 2 &&
        // Read below as the line it makes, where a block is left to a shell that is not PowerShell.
        (first === "powershell" || first === "pwsh" || !posixBlock(parts[shell + 1]!))
      ) {
        return parts[shell + 1]!.trim();
      }
    }
    return unwrap(parts.map(shellWord).join(" "));
  }
  // A command sent in a shape not known here (`{ argv: [...] }`, `{ script: "..." }`, a number,
  // an array, or arguments without their program) is not one: its title, which may read
  // « git log », says nothing of it. Only an absent or empty `rawInput` falls back to `title`.
  if (rawInput !== undefined && rawInput !== null) {
    if (!raw || Object.keys(raw).length > 0) return undefined;
  }
  return call.title ? unwrap(call.title) : undefined;
}

/**
 * One argument of an argv as a shell line writes it, so that the line is read back as that
 * argv: a lone `'` among the arguments would otherwise close a quote around the ones after.
 */
function shellWord(arg: string): string {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  if (!arg.includes("'")) return `'${arg}'`;
  if (!/["$`\\!]/.test(arg)) return `"${arg}"`;
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/**
 * `bash -lc 'git diff'` or `powershell -Command "Get-Content x"` → the script inside.
 * Never matches across an embedded quote of the same kind, so trailing chained commands
 * (`bash -lc 'git status' && rm -rf / && echo 'x'`) cannot be unwrapped into a single string.
 */
function unwrap(command: string): string {
  const posix = /^\s*(\S*?)(?:ba|z)?sh(?:\.exe)?\s+-l?c\s+(?:'([^']*)'|"([^"\\]*)")\s*$/.exec(
    command,
  );
  // PowerShell uses backtick (not backslash) to escape quotes, so single path backslashes
  // (`app\src\*.rs`) inside `-Command "..."` stay literal; `\"` and `\\` are still rejected.
  const m =
    posix ??
    /^\s*(\S*?)(?:powershell|pwsh)(?:\.exe)?\s+(?:-\w+\s+)*?-Command\s+(?:'([^']*)'|"((?:[^"\\]|\\[^"\\])*)")\s*$/i.exec(
      command,
    );
  // The shell given by a path that is not the system's (`./sh -c 'ls'`) is a file of the
  // project: the command is what it is, a program of the project, and not its script.
  if (!m || (m[1] && !/[\\/]$/.test(m[1])) || (m[1] && !systemWord(`${m[1]}sh`))) {
    return command.trim();
  }
  // An outer double-quoted script is expanded by the outer shell before the inner shell runs:
  // `$VAR` inside inner single quotes (`bash -c "find . '-de$1lete'"`) would expand before
  // `tokenize()` ever inspects the inner script. Never unwrap double-quoted scripts holding `$`.
  if (m[3] !== undefined && /[$`]/.test(m[3])) return command.trim();
  const script = (m[2] ?? m[3]!).trim();
  // A block is PowerShell's filter to PowerShell alone: for bash braces group commands and
  // `$_` expands. Its script is left to the shell that runs it, and asked.
  if (posix && posixBlock(script)) return command.trim();
  return script;
}

/**
 * Single-pass shell tokenizer and splitter on `&&`, `||`, `;` and `|`.
 * Rejects unclosed quotes, ambiguous `\"` escapes inside double quotes, unsafe shell
 * metacharacters outside quotes (`>`, `<`, `(`, `)`, single `&`, `|&`), and expansions
 * (`$(`, `${`, backticks, newlines) anywhere in the command. A `$` outside single quotes is
 * refused too: `$'…'` is a quote of bash's that reads `\'` as a quote, and `$1` or `$'\x2d'`
 * turn into nothing or a dash once the check is done (`-de$1lete` is `-delete` to `find`).
 * So is a backslash that starts a word or sits in an option: bash drops it, and `-\delete`,
 * `\-i` or `--\output` reach the program as the option they spell.
 */
function tokenize(command: string): string[][] | undefined {
  if (!command.trim() || ALWAYS_UNSAFE.test(command)) return undefined;
  const segments: string[][] = [];
  let seg: string[] = [];
  let cur = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  let needSegment = false;

  const finishWord = () => {
    if (!inWord) return;
    seg.push(cur);
    cur = "";
    inWord = false;
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      // `\"` closes a double-quoted string in PowerShell while escaping `"` in bash: reject.
      if (quote === '"' && c === "\\" && command[i + 1] === '"') return undefined;
      // Bash and PowerShell expand variables inside double quotes.
      if (quote === '"' && c === "$") return undefined;
      if (c === quote) {
        quote = null;
      } else {
        cur += c;
      }
      continue;
    }

    // Safe quiet redirects (`2>&1`, `2>/dev/null`, `2>$null`) at a token boundary.
    if (!inWord && (c === "2" || c === ">")) {
      const quiet = QUIET_REDIRECT.exec(command.slice(i));
      if (quiet) {
        i += quiet[0].length - 1;
        continue;
      }
    }

    // The one block let through: a filter that only compares, standing as a word of its own.
    if (c === "{" && !inWord) {
      const filter = FILTER_BLOCK.exec(command.slice(i));
      if (!filter) return undefined;
      seg.push(FILTER);
      i += filter[0].length - 1;
      continue;
    }

    if (c === "$") return undefined;

    if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
      continue;
    }

    if (c === ">" || c === "<" || c === "(" || c === ")") return undefined;
    // PowerShell runs a block given to a command that reads (`Sort-Object { Remove-Item x }`).
    if (c === "{" || c === "}") return undefined;
    // `\'` is a plain quote in bash, so what follows is not quoted as it looks here. Only a
    // path's backslash (`src\app.ts`) passes.
    if (c === "\\" && !/[\w.-]/.test(command[i + 1] ?? "")) return undefined;
    if (c === "\\" && (cur === "" || cur.startsWith("-"))) return undefined;

    if (c === "&") {
      if (command[i + 1] !== "&" || command[i + 2] === "&") return undefined;
      finishWord();
      if (!seg.length) return undefined;
      segments.push(seg);
      seg = [];
      needSegment = true;
      i++;
      continue;
    }

    if (c === "|") {
      if (command[i + 1] === "&") return undefined;
      if (command[i + 1] === "|") i++;
      finishWord();
      if (!seg.length) return undefined;
      segments.push(seg);
      seg = [];
      needSegment = true;
      continue;
    }

    if (c === ";") {
      finishWord();
      if (seg.length) {
        segments.push(seg);
        seg = [];
      }
      needSegment = false;
      continue;
    }

    if (/\s/.test(c)) {
      finishWord();
      continue;
    }

    cur += c;
    inWord = true;
  }

  if (quote) return undefined;
  finishWord();
  if (needSegment && !seg.length) return undefined;
  if (seg.length) segments.push(seg);
  return segments.length ? segments : undefined;
}

/** The program a command starts with, bare and lowercased (`/usr/bin/git` → `git`). */
function program(word: string | undefined): string {
  return (word ?? "")
    .replace(/^.*[\\/]/, "")
    .replace(/\.exe$/i, "")
    .toLowerCase();
}

/** True when one tokenized command segment only reads. */
function readOnlySegment(w: string[]): boolean {
  const head = w[0];
  // Never strip leading `VAR=val` assignments (`GIT_PAGER=sh`, `LD_PRELOAD=...`).
  if (!head || head.includes("=")) return false;
  // Given by its path, a program is whatever file is there (`./cat`, `scripts/diff`).
  if (/[\\/]/.test(head) && !SYSTEM_PROGRAM.test(head)) return false;
  const prog = program(head);
  const args = w.slice(1);
  // A filter's block is read by `Where-Object` alone, as the one thing given to it: any other
  // command may run a block it is handed (`ForEach-Object`, `Sort-Object`).
  if (w.includes(FILTER)) return FILTER_PROGRAMS.has(prog) && args.length === 1;
  if (FILTER_PROGRAMS.has(prog)) return !args.some((a) => /^-f/i.test(a));
  if (prog === "cd") return true;
  if (prog === "git") return readOnlyGit(args);
  if (prog === "sed") {
    // Only `sed -n '1,80p' file...`: no `-i`, `-e`, `-f` or other flags (even after positional
    // args, since GNU sed permutes flags), printing lines only.
    let seenN = false;
    let endOfFlags = false;
    let script: string | undefined;
    for (const a of args) {
      if (!endOfFlags && a === "--") {
        endOfFlags = true;
      } else if (!endOfFlags && a === "-n") {
        seenN = true;
      } else if (!endOfFlags && a.startsWith("-")) {
        return false;
      } else if (script === undefined) {
        script = a;
      }
    }
    return seenN && !!script && /^(\s*(\d+|\$)(,(\d+|\$))?p\s*;?)+$/.test(script);
  }
  if (prog === "find") {
    return !args.some((a) =>
      /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)/i.test(a),
    );
  }
  if (prog === "rg") {
    return !args.some(
      (a) =>
        a === "--pre" ||
        a.startsWith("--pre=") ||
        a === "--pre-glob" ||
        a.startsWith("--pre-glob=") ||
        a === "--hostname-bin" ||
        a.startsWith("--hostname-bin="),
    );
  }
  if (prog === "gh") {
    const [noun, verb] = args;
    return (
      (noun === "pr" || noun === "issue" || noun === "run" || noun === "repo") &&
      ["view", "diff", "list", "checks", "status"].includes(verb ?? "")
    );
  }
  if (prog === "sort") {
    return !args.some(
      (a) => /^-[^-]*o/.test(a) || spells(a, "--output") || spells(a, "--compress-program"),
    );
  }
  if (prog === "tree") return !args.some((a) => /^-[^-]*o/.test(a));
  if (prog === "uniq") {
    // `uniq in out` overwrites `out`: allow at most one positional file argument.
    let positional = 0;
    let endOfFlags = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (!endOfFlags && a === "--") {
        endOfFlags = true;
      } else if (!endOfFlags && (a === "-f" || a === "-s" || a === "-w")) {
        i++;
      } else if (!endOfFlags && a.startsWith("-") && a.length > 1) {
        continue;
      } else {
        positional++;
      }
    }
    return positional <= 1;
  }
  if (prog === "file") {
    return !args.some((a) => /^-[^-]*C/.test(a) || spells(a, "--compile"));
  }
  return READ_PROGRAMS.has(prog);
}

/** True when every part of the command only reads. */
export function readOnlyCommand(command: string | undefined): boolean {
  if (!command) return false;
  const list = tokenize(command);
  if (!list?.length) return false;
  return list.every(readOnlySegment);
}

/** Extracts git's subcommand and its arguments after safe global flags, or undefined if unsafe. */
function gitSubcommand(args: string[]): { sub: string; opts: string[] } | undefined {
  let i = 0;
  while (i < args.length) {
    const a = args[i]!;
    if (a === "-C") {
      if (i + 1 >= args.length) return undefined;
      i += 2;
    } else if (GIT_SAFE_GLOBAL.has(a)) {
      i += 1;
    } else if (a.startsWith("-")) {
      // Any other global flag (`-c`, `--exec-path`, `--git-dir`, `--work-tree`, `--config-env`…)
      return undefined;
    } else {
      return { sub: a, opts: args.slice(i + 1) };
    }
  }
  return undefined;
}

const BRANCH_LIST_FLAG =
  /^(-a|-r|-v|-vv|-l|--list|--all|--remotes|--verbose|--show-current|--merged|--no-merged|--contains|--no-contains|--points-at|--sort=\S+|--format=\S+|--abbrev=\d+|--color(?:=\S+)?|--no-color)$/;
const TAG_LIST_FLAG =
  /^(-l|--list|-n\d*|--merged|--no-merged|--contains|--no-contains|--points-at|--sort=\S+|--format=\S+|--color(?:=\S+)?|--no-color)$/;
const TAKES_COMMIT_ARG = new Set([
  "--merged",
  "--no-merged",
  "--contains",
  "--no-contains",
  "--points-at",
]);

function readOnlyGitList(opts: string[], allowedFlag: RegExp): boolean {
  const hasListFlag = opts.some((a) => a === "-l" || a === "--list");
  for (let i = 0; i < opts.length; i++) {
    const a = opts[i]!;
    if (a.startsWith("-")) {
      if (!allowedFlag.test(a)) return false;
      if (TAKES_COMMIT_ARG.has(a) && opts[i + 1] && !opts[i + 1]!.startsWith("-")) i++;
    } else if (!hasListFlag) {
      // Without `-l`/`--list`, a positional argument creates a branch or tag.
      return false;
    }
  }
  return true;
}

/** Git diff/log/show options that write arbitrary files or run external diff/textconv helpers. */
const hasUnsafeGitDiffOpt = (opts: string[]): boolean =>
  opts.some(
    (a) =>
      spells(a, "--output") || spells(a, "--ext-diff") || /^--textc(?:o(?:nv?)?)?(?:=.*)?$/.test(a),
  );

/** Git grep options that spawn a pager/editor command on matched files. */
const hasUnsafeGitGrepOpt = (opts: string[]): boolean =>
  opts.some((a) => /^-[^-]*O/.test(a) || spells(a, "--open-files-in-pager"));

function readOnlyGit(args: string[]): boolean {
  const parsed = gitSubcommand(args);
  if (!parsed || !GIT_READ.has(parsed.sub)) return false;
  const { sub, opts } = parsed;
  if (hasUnsafeGitDiffOpt(opts)) return false;
  if (sub === "grep" && hasUnsafeGitGrepOpt(opts)) return false;
  if (sub === "remote") {
    if (opts.length === 0) return true;
    if (opts.every((a) => a === "-v" || a === "--verbose")) return true;
    // `show` asks the remote, a name or any address given, unless `-n` keeps it here.
    if (opts[0] === "show") {
      const rest = opts.slice(1);
      return rest.includes("-n") && rest.every((a) => a === "-n" || !a.startsWith("-"));
    }
    if (opts[0] === "get-url")
      return opts.slice(1).every((a) => a === "--all" || a === "--push" || !a.startsWith("-"));
    return false;
  }
  if (sub === "branch") return readOnlyGitList(opts, BRANCH_LIST_FLAG);
  if (sub === "tag") return readOnlyGitList(opts, TAG_LIST_FLAG);
  return true;
}

/** True when a call only reads: it passes in « Demande d'abord » without asking. */
export function readOnlyCall(call: acp.ToolCallUpdate | acp.ToolCall): boolean {
  if (READ_KINDS.has(call.kind ?? "")) return true;
  return call.kind === "execute" && readOnlyCommand(commandOf(call));
}

const EDIT_PATH_KEYS = [
  "file_path",
  "filePath",
  "path",
  "target_file",
  "targetFile",
  "notebook_path",
  "notebookPath",
  "filename",
  "file",
  "old_path",
  "new_path",
  "oldPath",
  "newPath",
  "source",
  "destination",
  "target",
  "dest",
  "uri",
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function decodePathValue(key: string, value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (key === "uri") {
    if (!trimmed.startsWith("file://")) return undefined;
    try {
      return fileURLToPath(trimmed);
    } catch {
      return undefined;
    }
  }
  return trimmed;
}

/** Collects every target path named by an edit tool call; undefined if any path field is malformed. */
function editPathsOf(call: acp.ToolCallUpdate | acp.ToolCall): string[] | undefined {
  const paths: string[] = [];
  if (call.locations !== undefined && call.locations !== null) {
    if (!Array.isArray(call.locations)) return undefined;
    for (const loc of call.locations) {
      if (!isRecord(loc) || typeof loc.path !== "string" || !loc.path.trim()) return undefined;
      paths.push(loc.path.trim());
    }
  }
  if (Array.isArray(call.content)) {
    for (const entry of call.content) {
      if (!isRecord(entry) || entry.type !== "diff") continue;
      if (typeof entry.path !== "string" || !entry.path.trim()) return undefined;
      paths.push(entry.path.trim());
    }
  }
  if (isRecord(call.rawInput)) {
    const raw = call.rawInput;
    for (const key of EDIT_PATH_KEYS) {
      const value = raw[key];
      if (value === undefined || value === null) continue;
      const decoded = decodePathValue(key, value);
      if (!decoded) return undefined;
      paths.push(decoded);
    }
    for (const listKey of ["paths", "files"] as const) {
      const list = raw[listKey];
      if (list === undefined || list === null) continue;
      if (!Array.isArray(list)) return undefined;
      for (const item of list) {
        if (typeof item === "string") {
          if (!item.trim()) return undefined;
          paths.push(item.trim());
        } else if (isRecord(item)) {
          const found = EDIT_PATH_KEYS.filter((k) => item[k] !== undefined && item[k] !== null);
          if (!found.length) return undefined;
          for (const k of found) {
            const decoded = decodePathValue(k, item[k]);
            if (!decoded) return undefined;
            paths.push(decoded);
          }
        } else {
          return undefined;
        }
      }
    }
    if (Array.isArray(raw.edits)) {
      for (const edit of raw.edits) {
        if (!isRecord(edit)) continue;
        for (const key of EDIT_PATH_KEYS) {
          const value = edit[key];
          if (value === undefined || value === null) continue;
          const decoded = decodePathValue(key, value);
          if (!decoded) return undefined;
          paths.push(decoded);
        }
      }
    }
    if (isRecord(raw.changes)) {
      for (const key of Object.keys(raw.changes)) {
        if (!key.trim()) return undefined;
        paths.push(key.trim());
      }
    }
  }
  return paths;
}

/** Resolves symlinks up to the nearest existing ancestor so new files under symlinked dirs are caught. */
function resolveWithMissing(target: string): string | undefined {
  const tail: string[] = [];
  let cur = path.resolve(target);
  for (;;) {
    try {
      const real = realpathSync(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return undefined;
      const parent = path.dirname(cur);
      if (parent === cur) return undefined;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

function pathInsideFolder(root: string, folder: string, rawPath: string): boolean {
  if (!rawPath || rawPath.includes("\0")) return false;
  const candidate = path.isAbsolute(rawPath)
    ? path.resolve(rawPath)
    : path.resolve(folder, rawPath);
  const resolved = resolveWithMissing(candidate);
  if (!resolved) return false;
  const rel = path.relative(root, resolved);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  // Never auto-edit `.git` metadata or hooks inside the workspace.
  return !rel.split(/[\\/]/).some((part) => part.toLowerCase() === ".git");
}

/**
 * True when a call is strictly a file edit (`kind === "edit"`) whose every named target stays
 * inside `folder` (symlinks resolved, `.git` excluded). Fail-closed: if no path is named, or
 * any path escapes `folder`, returns false so the user is asked.
 */
export function editInsideFolder(
  call: acp.ToolCallUpdate | acp.ToolCall,
  folder: string | undefined,
): boolean {
  if (call.kind !== "edit" || !folder) return false;
  let root: string;
  try {
    root = realpathSync(folder);
  } catch {
    return false;
  }
  const paths = editPathsOf(call);
  if (!paths?.length) return false;
  return paths.every((p) => pathInsideFolder(root, folder, p));
}

/** Key for a single non-read-only command segment, or undefined if it must not be blanket-granted. */
function segmentGrantKey(w: string[]): string | undefined {
  const head = w[0];
  // Never blanket-grant env assignments or project-local/obfuscated paths (`./pytest`, `ba\sh`).
  if (!head || head.includes("=") || !systemWord(head)) return undefined;
  const prog = program(head);
  if (!prog || isUngrantableProgram(prog)) return undefined;
  const args = w.slice(1);
  // The program it starts is named first; an option before it may name another (`-p x`,
  // `-c 'cmd'`), so the call is then asked each time. If the named target is itself a shell
  // or command launcher (`uv run bash`, `pnpm exec timeout`), never blanket-grant it either.
  const named = (rest: string[]): string | undefined => {
    const quiet = rest.findIndex((a) => !/^(?:-y|--yes|-q|--quiet)$/.test(a));
    const name = quiet < 0 ? undefined : rest[quiet];
    if (!name || name.startsWith("-")) return undefined;
    if (
      name.startsWith("@")
        ? !/^@[a-z0-9._-]+\/[a-z0-9._-]+(?:@[^\s\\/]+)?$/i.test(name)
        : !systemWord(name)
    ) {
      return undefined;
    }
    const base = name.startsWith("@") ? undefined : program(name).replace(/@.*$/, "");
    if (
      base &&
      (isUngrantableProgram(base) || PACKAGE_RUNNERS.has(base) || RUN_LAUNCHERS.has(base))
    ) {
      return undefined;
    }
    return name;
  };
  if (PACKAGE_RUNNERS.has(prog)) {
    const name = named(args);
    return name ? `execute:${prog} ${name}` : undefined;
  }
  if (RUN_LAUNCHERS.has(prog)) {
    const at = args.findIndex((a) => a === "run" || a === "exec");
    if (at < 0) return `execute:${prog}`;
    // Only `uv run x`, `uv tool run x`, `poetry run x`: with anything before, asked each time.
    const before = args.slice(0, at);
    if (before.length > 0 && !(prog === "uv" && before.length === 1 && before[0] === "tool")) {
      return undefined;
    }
    const name = named(args.slice(at + 1));
    return name ? `execute:${[prog, ...args.slice(0, at + 1), name].join(" ")}` : undefined;
  }
  // `-exec`, `-ok`: find runs any program on what it finds.
  if (prog === "find" && args.some((a) => /^-(?:exec|execdir|ok|okdir)$/.test(a))) {
    return undefined;
  }
  if (prog === "git") {
    const parsed = gitSubcommand(args);
    if (!parsed) return undefined;
    // Subcommands that run a command given to them (`rebase -x`, `bisect run`,
    // `submodule foreach`) or write/exec via diff/grep options: never blanket-granted.
    const { sub, opts } = parsed;
    // `config` and the tools change or name what later git commands run.
    if (
      GIT_LAUNCHERS.has(sub) ||
      hasUnsafeGitDiffOpt(opts) ||
      (sub === "grep" && hasUnsafeGitGrepOpt(opts)) ||
      (sub === "rebase" &&
        opts.some((a) => /^(?:-[a-wyz]*x.*|--e(?:x(?:ec?)?)?(?:=.*)?)$/.test(a))) ||
      (sub === "bisect" && opts[0] === "run") ||
      (sub === "submodule" && opts.includes("foreach"))
    ) {
      return undefined;
    }
    return `execute:git ${sub}`;
  }
  if (prog === "npm" || prog === "pnpm" || prog === "yarn" || prog === "gh") {
    // Skip flags (and flags taking a value like `-C dir`, `--filter pkg`, `-w pkg`) to find the subcommand.
    let sub: string | undefined;
    let subIndex = -1;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (
        a === "-C" ||
        a === "--dir" ||
        a === "--prefix" ||
        a === "-F" ||
        a === "--filter" ||
        a === "-w" ||
        a === "--workspace"
      ) {
        i++;
      } else if (a.startsWith("-")) {
        continue;
      } else {
        sub = a;
        subIndex = i;
        break;
      }
    }
    if (!sub) return `execute:${prog}`;
    if ((prog === "npm" || prog === "pnpm" || prog === "yarn") && sub === "run") {
      const script = args.slice(subIndex + 1).find((a) => !a.startsWith("-"));
      return script ? `execute:${prog} ${sub} ${script}` : undefined;
    }
    // `exec`, `dlx`, `x` start the package named next, which the grant names too.
    if (
      (prog === "npm" || prog === "pnpm" || prog === "yarn") &&
      (sub === "exec" || sub === "dlx" || sub === "x")
    ) {
      const name = named(args.slice(subIndex + 1));
      return name ? `execute:${prog} ${sub} ${name}` : undefined;
    }
    return `execute:${prog} ${sub}`;
  }
  return `execute:${prog}`;
}

/**
 * Every grant key a call requires to pass under « Autoriser pour ce fil », or undefined when
 * the call contains unsafe shell constructs (redirections, substitutions, env overrides, raw
 * shell wrappers) and must always be confirmed once at a time.
 * Read-only segments (`cd`, `head`, `git status`…) need no grant of their own, while every
 * remaining segment in a chained command must be covered (`npm test && rm -rf /` requires
 * both `execute:npm test` and `execute:rm`).
 */
export function grantKeys(
  call: acp.ToolCallUpdate | acp.ToolCall,
  toolName?: string,
): string[] | undefined {
  const kind = call.kind ?? "other";
  if (kind === "execute") {
    const list = tokenize(commandOf(call) ?? "");
    if (!list?.length) return undefined;
    // A filter's block lets a command that only reads pass; it never makes one kept « pour ce
    // fil »: before blocks were read at all, no command holding one could be.
    // Nor does `Where-Object` written without one: it did not count as reading either.
    if (list.some((seg) => seg.includes(FILTER) || FILTER_PROGRAMS.has(program(seg[0])))) {
      return undefined;
    }
    const keys: string[] = [];
    for (const seg of list) {
      if (readOnlySegment(seg)) continue;
      const key = segmentGrantKey(seg);
      if (!key) return undefined;
      if (!keys.includes(key)) keys.push(key);
    }
    return keys.length ? keys : undefined;
  }
  if (kind === "other") return [`other:${toolName ?? call.title ?? "?"}`];
  return [kind];
}
