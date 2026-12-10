import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  commandOf,
  editInsideFolder,
  grantKeys,
  readOnlyCall,
  readOnlyCommand,
} from "../src/permission-rules.ts";
import { useCleanup, writeFiles } from "./helpers.ts";

const cleanup = useCleanup();
const execCall = (rawInput: unknown, title = "t") => ({
  toolCallId: "x",
  title,
  kind: "execute" as const,
  rawInput,
});
const runCall = (command: string) => execCall({ command }, command);

describe("permission rules", () => {
  it("classifies read-only vs write/unsafe commands", () => {
    const allowed = [
      "git diff main --stat",
      "git log -5 --oneline && git status",
      "git -C ../repo show HEAD:src/a.ts",
      "git --no-pager diff 2>&1",
      "git diff 2>/dev/null",
      "rg -n 'foo > bar' src | head -40",
      'grep -rn "a;b" apps/web/src',
      "cat README.md",
      "sed -n '1,80p' src/app.ts",
      "ls -la; wc -l src/*.ts",
      "find . -name '*.ts' -not -path './node_modules/*'",
      "Get-Content src/app.ts | Select-Object -First 40",
      "gh pr view 155 --json files",
      "git branch --show-current",
      "git branch -a",
      "git tag -l 'v*'",
      "git remote -v",
      "git remote show -n origin",
      "sort a.txt | uniq -c",
      "cd apps/web && git diff",
      "Get-Content apps\\web\\src\\a.ts",
      "/usr/bin/git status",
      "git log --oneline | sort -r",
      "rg -n foo src",
      "rg -n '\\$x' src",
      "git log --format='%H $s'",
      // PowerShell's filter: a block that only compares what goes through it.
      "Get-ChildItem -Recurse -Include *.ts,*.js -Exclude node_modules | Where-Object { $_.FullName -notmatch 'node_modules|dist|build' } | Select-String -Pattern 'open_thread|effort_applied|UltraMoon' | Select-Object -First 40 Path, LineNumber, Line",
      "Get-ChildItem -Recurse | Where-Object {$_.Length -gt 1000 -and $_.Extension -eq '.ts'}",
      "dir | where { $_.Name -like '*.md' -or $_.PSIsContainer -eq $true } | Select-Object Name",
      "Get-ChildItem | Where-Object { $_.Name -cnotin 'a' } ; Get-Location",
      "Get-ChildItem | Where-Object Length -gt 1000",
    ];
    for (const cmd of allowed) expect(readOnlyCommand(cmd), cmd).toBe(true);

    const blocked = [
      "git commit -m x",
      "git push",
      "git branch feature",
      "git branch -l -D main",
      "git tag v1.0",
      "git tag -a v1.0",
      "git tag -l -d v1.0",
      "git remote add origin https://example.com/a.git",
      "git remote show origin",
      "git remote show http://127.0.0.1:9/SECRET.git",
      "git remote show -v origin",
      "git -c core.pager=sh log",
      "git -ccore.pager=sh log",
      "git --work-tree=/tmp status",
      "git diff --output=x.patch",
      "git diff --output x.patch",
      "git grep -O sh foo",
      "git grep -nO sh foo",
      "git grep --open-files-in=sh foo",
      "GIT_PAGER=sh git log",
      "GIT_EXTERNAL_DIFF=/tmp/x git diff",
      "LD_PRELOAD=/tmp/x.so ls",
      "cat a > b",
      "cat a >/dev/null.txt",
      "echo hi > nul",
      "cat secret >NUL",
      "git status 2>Nul",
      'echo "x\'" > /tmp/pwned; echo "\'y"',
      'echo "a\\" > /tmp/pwned"',
      "echo $(rm -rf /)",
      "echo ${HOME}",
      "echo `id`",
      "(rm -rf /)",
      "sed -i 's/a/b/' x",
      "sed -n -i '1,5p' src/app.ts",
      "sed -n '1,5p' src/app.ts -i",
      "sed -n -- '-e w out' '1,5p'",
      "sed -n -e '1p' -e '1w out' src/app.ts",
      "sed -n '1p;w out' x",
      "rg --pre sh foo",
      "rg --pre=sh foo",
      "rg --hostname-bin ./x --hyperlink-format 'file://{host}{path}' foo",
      "find . -delete",
      "find . -exec rm {} ;",
      "rm -rf dist",
      "npm test",
      "ls & rm x",
      "ls |& head",
      "cat 'unclosed",
      "gh api -X POST repos/x/y/issues",
      "sort -o out in",
      "sort -uo out in",
      "sort --compress-program=sh a.txt",
      "sort --out=x a.txt",
      "sort --o x a.txt",
      "sort --compress-prog=sh a.txt",
      "tree -ao out.txt",
      "uniq in.txt out.txt",
      "file -C",
      "file -bC",
      "file --comp",
      "bash -lc 'git status' && rm -rf / && echo 'x'",
      "echo \\' ; rm -rf x ; echo \\'",
      "ls \\; rm x",
      "./cat README.md",
      "scripts/diff a b",
      "/tmp/x/ls",
      "x\\cat a",
      "Get-ChildItem | Sort-Object { Remove-Item $_ -Force }",
      "dir | Sort-Object {Remove-Item x}",
      // A filter's block that does anything but compare runs what it holds.
      "dir | Where-Object { Remove-Item $_.FullName }",
      "dir | Where-Object { $_.Name -eq 'a'; Remove-Item x }",
      "dir | Where-Object { $_.Delete() }",
      "dir | Where-Object { $_.Name -eq (Remove-Item x) }",
      "dir | Where-Object { $_.Name -match $(Remove-Item x) }",
      'dir | Where-Object { $_.Name -eq "$(Remove-Item x)" }',
      "dir | Where-Object { $_.Name -replace 'a', 'b' }",
      "dir | Where-Object { $_.Name -eq 'a' } { Remove-Item x }",
      "dir | Where-Object { $_.Name -eq 'a' }{ Remove-Item x }",
      "dir | Where-Object { $_.Name -eq 'a' | Remove-Item }",
      "dir | Where-Object { $env:X -eq 'a' }",
      "dir | Where-Object -FilterScript { Remove-Item x }",
      "dir | ForEach-Object { $_.Name -eq 'a' }",
      "dir | Sort-Object { $_.Name -eq 'a' }",
      "{ $_.Name -eq 'a' }",
      "dir | Where-Object { $_.Name -eq 'a' } > out.txt",
      "dir | Where-Object { $_.Name -eq 'a",
      String.raw`echo $'\'' ; touch pwned #'`,
      String.raw`git status $'\'' ; ./sh #'`,
      String.raw`find . -name victim $'\x2ddelete'`,
      "find . -name victim -de$1lete",
      "sort victim --out$1put=pwned",
      'git diff "--out$1put=pwned"',
      String.raw`find . -\delete`,
      String.raw`sed -n 1p victim \-i`,
      String.raw`sort victim --\output=pwned`,
      String.raw`rg a --\pre=./sh .`,
    ];
    for (const cmd of blocked) expect(readOnlyCommand(cmd), cmd).toBe(false);
  });

  it("extracts commands, unwraps only system shells, and validates argv shapes", () => {
    const extracted: [unknown, string, string?][] = [
      [{ command: "git diff" }, "git diff"],
      [{ command: ["bash", "-lc", "git log -3"] }, "git log -3"],
      [{ command: "/bin/bash -lc 'git status'" }, "git status"],
      [{ command: 'powershell.exe -NoProfile -Command "Get-Content a.ts"' }, "Get-Content a.ts"],
      [
        {
          CommandLine:
            "Get-ChildItem -Path app/coeur/src, app/interface -Recurse -File | Select-Object -ExpandProperty FullName",
          Cwd: String.raw`C:\proj`,
        },
        "Get-ChildItem -Path app/coeur/src, app/interface -Recurse -File | Select-Object -ExpandProperty FullName",
      ],
      [
        {
          commandLine: String.raw`Select-String -Path "app\coeur\src\**\*.rs" -Pattern "fn ouvrir_lien|fn choisir_fichier_breezy"`,
        },
        String.raw`Select-String -Path "app\coeur\src\**\*.rs" -Pattern "fn ouvrir_lien|fn choisir_fichier_breezy"`,
      ],
      [{ command_line: "git status" }, "git status"],
      [
        {
          command: String.raw`powershell.exe -NoProfile -Command "Select-String -Path 'app\coeur\src\**\*.rs' -Pattern 'foo|bar'"`,
        },
        String.raw`Select-String -Path 'app\coeur\src\**\*.rs' -Pattern 'foo|bar'`,
      ],
      [undefined, "git show HEAD", "git show HEAD"],
      [{ command: "find", args: [".", "-name", "*.ts"] }, "find . -name '*.ts'"],
    ];
    for (const [raw, want, title] of extracted) expect(commandOf(execCall(raw, title))).toBe(want);

    const malformed = [
      { command: { argv: ["rm", "-rf", "/"] } },
      { command: ["rm", 1] },
      { cmd: 5 },
      { command: "git status", CommandLine: "rm -rf /" },
      { cmd: "git status", commandLine: "rm -rf /" },
      { args: ["-rf", "/"] },
      { argv: ["rm", "-rf", "/"] },
      { script: "rm -rf /" },
      { input: "rm -rf /" },
      5,
      ["rm", "-rf", "/"],
    ];
    for (const raw of malformed) {
      expect(commandOf(execCall(raw, "git log")), JSON.stringify(raw)).toBeUndefined();
      expect(readOnlyCall(execCall(raw, "git log")), JSON.stringify(raw)).toBe(false);
    }
    // Absent, null, or empty rawInput still falls back to title.
    expect(commandOf(execCall(null, "git status"))).toBe("git status");
    expect(commandOf(execCall({}, "git status"))).toBe("git status");

    // Outer double-quoted wrapper scripts containing `$` must not unwrap (outer shell expands
    // `$VAR` even inside inner single quotes before the inner shell runs).
    for (const wrapped of [
      `bash -lc "find . '-de$1lete'"`,
      `sh -c "sort victim '--out$1put=pwned'"`,
      `powershell -NoProfile -Command "find . '-de$1lete'"`,
      `pwsh -Command "git diff '--out$1put=pwned'"`,
      String.raw`powershell.exe -NoProfile -Command "Get-Content a.ts \" ; rm -rf /"`,
      String.raw`powershell.exe -NoProfile -Command "Get-Content a.ts \\" ; rm -rf /"`,
    ]) {
      expect(readOnlyCommand(wrapped), wrapped).toBe(false);
      expect(grantKeys(runCall(wrapped)), wrapped).toBeUndefined();
    }

    // Abbreviated git write/exec options are refused while `--text` stays allowed.
    for (const abbrev of ["git diff --out=pwned.patch", "git diff --ext-d", "git diff --textc"]) {
      expect(readOnlyCommand(abbrev), abbrev).toBe(false);
    }
    expect(readOnlyCommand("git diff --text")).toBe(true);

    const lone = [".", "-name", "'", "-o", "-delete", "-o", "-name", "'"];
    const c = (command: unknown, args?: string[]) => (args ? { command, args } : { command });
    const badCalls = [
      c(["bash", "--rcfile", "rc", "-i", "-c", "ls"]),
      c(["pwsh", "-File", "x.ps1", "-Command", "ls"]),
      c("find", [".", "-delete"]),
      c("bash -lc 'git status' && rm -rf / && echo 'x'"),
      c("find", lone),
      c(["find", ...lone]),
      c("./sh -c 'ls'"),
      c('sub/../sh -lc "git status"'),
      c("tools/bash -c 'git log'"),
      c("xsh -c 'ls'"),
      c("/usr/bin/../../tmp/x/bash -c 'ls'"),
      c(String.raw`C:\Windows\System32\..\..\Users\x\powershell.exe -Command "ls"`),
      c(["./sh", "-c", "git status"]),
      c(["sub/bash", "-lc", "git status"]),
    ];
    for (const raw of badCalls)
      expect(readOnlyCall(execCall(raw, "git status")), JSON.stringify(raw)).toBe(false);

    const goodCalls = [
      c(["pwsh", "-NoProfile", "-Command", "ls"]),
      c("find", [".", "-name", "a.ts"]),
      c("find", [".", "-name", "*.ts"]),
      c(["bash", "-lc", "git log -3"]),
      c(["git", "log", "--grep", "it's fixed"]),
      c("bash -c 'ls'"),
      c("/bin/bash -lc 'git status'"),
      c("/usr/bin/zsh -c 'git log -3'"),
      c(
        String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -Command "Get-Content a.ts"`,
      ),
      c(
        String.raw`powershell.exe -NoProfile -Command "Select-String -Path 'app\coeur\src\**\*.rs' -Pattern 'fn ouvrir_lien|fn choisir_fichier_breezy'"`,
      ),
      {
        CommandLine:
          "Get-ChildItem -Path app/coeur/src, app/interface -Recurse -File | Select-Object -ExpandProperty FullName",
        Cwd: String.raw`C:\proj`,
      },
      {
        commandLine: String.raw`Select-String -Path "app\coeur\src\**\*.rs" -Pattern "fn ouvrir_lien|fn choisir_fichier_breezy"`,
      },
      c(["bash", "-c", "git status"]),
      c(["/bin/sh", "-c", "git status"]),
    ];
    for (const raw of goodCalls)
      expect(readOnlyCall(execCall(raw, "git status")), JSON.stringify(raw)).toBe(true);
    expect(readOnlyCall({ toolCallId: "r", title: "Lire", kind: "read" })).toBe(true);
    expect(readOnlyCall({ toolCallId: "e", title: "Modifier", kind: "edit" })).toBe(false);
  });

  it("computes per-segment grant keys and rejects unsafe syntax or arbitrary runners", () => {
    expect(grantKeys({ toolCallId: "e", title: "Modifier a.ts", kind: "edit" })).toEqual(["edit"]);
    expect(grantKeys({ toolCallId: "o", title: "Run thing", kind: "other" }, "mcp__x__y")).toEqual([
      "other:mcp__x__y",
    ]);
    expect(grantKeys(execCall({ command: "git", args: ["push"] }))).toEqual(["execute:git push"]);

    const keys: [string, string[]][] = [
      ["npm test", ["execute:npm test"]],
      ["npm test -- --run", ["execute:npm test"]],
      ["npm start", ["execute:npm start"]],
      ["npm run lint", ["execute:npm run lint"]],
      ["cargo build --release", ["execute:cargo"]],
      ["cd apps/web && npm test", ["execute:npm test"]],
      ["npm test && rm -rf /", ["execute:npm test", "execute:rm"]],
      ["git -C ../repo push --force", ["execute:git push"]],
      ["git rebase -i main", ["execute:git rebase"]],
      ["npx vitest run", ["execute:npx vitest"]],
      ["npx -y vitest", ["execute:npx vitest"]],
      ["npx @playwright/test test", ["execute:npx @playwright/test"]],
      ["pnpm dlx rimraf .", ["execute:pnpm dlx rimraf"]],
      ["npm exec eslint .", ["execute:npm exec eslint"]],
      ["npm -w pkg exec vitest", ["execute:npm exec vitest"]],
      ["npm --workspace pkg run test", ["execute:npm run test"]],
      ["uv run pytest -q", ["execute:uv run pytest"]],
      ["uv tool run ruff check", ["execute:uv tool run ruff"]],
      ["uv sync", ["execute:uv"]],
      ["poetry run pytest", ["execute:poetry run pytest"]],
      ["bundle exec rspec", ["execute:bundle exec rspec"]],
    ];
    for (const [cmd, want] of keys) expect(grantKeys(runCall(cmd)), cmd).toEqual(want);

    const unsafe = [
      "npm test > out.txt",
      "npm test && echo $(id)",
      "GIT_PAGER=sh git push",
      "bash script.sh",
      "sudo rm -rf /",
      "timeout 60 npm test",
      "nohup npm start",
      "nice -n 5 make",
      "time npm test",
      "command npm test",
      "stdbuf -o0 npm test",
      "setsid npm test",
      "find . -name '*.tmp' -exec rm {} +",
      "git rebase -x 'npm test' main",
      "git rebase --exec=true main",
      "git bisect run npm test",
      "git submodule foreach git pull",
      "git config core.fsmonitor ./x",
      "npx -p typescript tsc",
      "uv --directory x run pytest",
      "uv run bash -c 'echo ok'",
      "uv run /bin/sh -c 'ls'",
      "pnpm exec timeout 60 npm test",
      "npx sh -c 'ls'",
      "npx sh@1 -c 'ls'",
      "poetry run env FOO=1 pytest",
      "bundle exec sh -c 'ls'",
      "uv run npx vitest",
      "npm -w pkg exec bash -c 'ls'",
      // A filter's block lets a command read without asking, never be kept « pour ce fil »:
      // what comes after it in the pipe would be allowed alone the next time.
      "dir | Where-Object { $_.Name -eq 'a' } | Remove-Item",
      "dir | Where-Object { $_.Name -eq 'a' } ; npm test",
      "dir | ForEach-Object { $_.Name -eq 'a' }",
      // Nor does the filter written without a block: no more than before it counted as reading.
      "dir | Where-Object Length -gt 1000 | Remove-Item",
      "dir | where Length -gt 1000 | Remove-Item",
      // Non-system paths, obfuscated commands, and arbitrary-code interpreters are never
      // blanket-granted for the whole thread.
      "./pytest",
      "/tmp/npm test",
      "scripts/vitest run",
      String.raw`ba\sh -c 'ls'`,
      "node scripts/check.mjs",
      "python3 -m pytest",
      "bun -e 'console.log(1)'",
      "deno eval '1'",
      "ruby -e 'puts 1'",
      "perl -e '1'",
      "sed -i 's/a/b/' file.txt",
      "awk 'BEGIN { system(\"id\") }'",
      "docker run alpine id",
      "ssh host ls",
      "make test",
      // Versioned/aliased interpreters and script runners (direct or via package/run launchers).
      "python3.12 -c 'import os; os.system(\"id\")'",
      "python2.7 -c 'print(1)'",
      "nodejs -e 'process.exit(1)'",
      "node22 -e '1'",
      "php8.3 -r 'system(\"id\");'",
      "ruby3.3 -e 'system(\"id\")'",
      "perl5.38 -e 'system(\"id\")'",
      "lua5.4 -e 'os.execute(\"id\")'",
      "tsx -e 'console.log(1)'",
      "npx python3.12 -c 'print(1)'",
      "uv run python3.12 -c 'print(1)'",
      "pnpm dlx nodejs -e '1'",
      "npm exec tsx -e '1'",
      "yarn dlx php8.3 -r '1;'",
      "uv run ./scripts/evil.py",
      "npx ./local-bin",
      // Git diff/show/log/grep flags that write files or invoke external commands.
      "git diff --output=notes.patch",
      "git diff --output=~/.ssh/authorized_keys",
      "git diff --out=notes.patch",
      "git diff --ext-diff",
      "git diff --ext-d",
      "git diff --textconv",
      "git diff --textc",
      "git show --output=dump.txt HEAD",
      "git grep -O sh foo",
      "git grep --open-files-in-pager=sh foo",
    ];
    for (const cmd of unsafe) expect(grantKeys(runCall(cmd)), cmd).toBeUndefined();
    // Alone, a filter that only compares needs no grant at all: it reads.
    expect(grantKeys(runCall("dir | Where-Object { $_.Name -eq 'a' }"))).toBeUndefined();
    expect(readOnlyCall(runCall("dir | Where-Object { $_.Name -eq 'a' } | Remove-Item"))).toBe(
      false,
    );

    // The filter is PowerShell's. For bash, braces group commands and `$_` expands: a script
    // given to it is never read as one, in a line or as an argv.
    const powershell = "dir | Where-Object { $_.Length -gt 10 }";
    expect(readOnlyCall(runCall(`powershell -NoProfile -Command '${powershell}'`))).toBe(true);
    expect(readOnlyCall(execCall({ command: ["pwsh", "-Command", powershell] }))).toBe(true);
    for (const call of [
      runCall("bash -c 'where { $_.x -eq 1 }'"),
      runCall("sh -c 'ls | Where-Object { $_.x -eq 1 }'"),
      runCall("/bin/zsh -lc 'where { $_.x -eq 1 }'"),
      execCall({ command: ["bash", "-lc", "where { $_.x -eq 1 }"] }),
      execCall({ command: "sh", args: ["-c", "where { $_.x -eq 1 }"] }),
    ]) {
      expect(readOnlyCall(call), JSON.stringify(call.rawInput)).toBe(false);
      expect(grantKeys(call), JSON.stringify(call.rawInput)).toBeUndefined();
    }
    // Braces a bash script quotes are text, as they always were: an agent that sends its
    // commands through `bash -lc` is not asked for a search of `a{2}`.
    expect(readOnlyCall(runCall("bash -c 'echo hi'"))).toBe(true);
    expect(readOnlyCall(runCall(`bash -c 'echo "{a,b}"'`))).toBe(true);
    expect(readOnlyCall(execCall({ command: ["bash", "-lc", "rg -n 'a{2}' src"] }))).toBe(true);
    expect(grantKeys(runCall(`bash -c 'rm "file{1}"'`))).toEqual(["execute:rm"]);
    expect(readOnlyCall(runCall("bash -c 'find . -exec rm {} +'"))).toBe(false);
    expect(grantKeys(runCall("bash -c 'find . -exec rm {} +'"))).toBeUndefined();
  });

  it("auto-approves only edits whose every named path stays inside the thread folder", () => {
    const base = cleanup.dir("moon-edits-");
    const work = path.join(base, "work");
    const outside = path.join(base, "work-evil");
    mkdirSync(path.join(work, ".git", "hooks"), { recursive: true });
    writeFiles(work, { "src/app.ts": "export const x = 1;\n" });
    writeFiles(outside, { "secret.txt": "nope\n" });
    symlinkSync(
      outside,
      path.join(work, "escape-dir"),
      process.platform === "win32" ? "junction" : "dir",
    );
    let hasFileSymlink = false;
    try {
      symlinkSync(path.join(outside, "secret.txt"), path.join(work, "src", "escape-file.ts"));
      hasFileSymlink = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    }

    type EditInput = Parameters<typeof editInsideFolder>[0];
    const edit = (patch: Partial<EditInput> = {}): EditInput => ({
      toolCallId: "e",
      title: "Modifier",
      kind: "edit",
      ...patch,
    });
    const fp = (file_path: string) => edit({ rawInput: { file_path } });

    const ok: EditInput[] = [
      fp("src/app.ts"),
      fp(path.join(work, "src", "app.ts")),
      fp("src/new/deep/file.ts"),
      edit({ locations: [{ path: "src/app.ts" }] }),
      edit({ rawInput: { changes: { "src/app.ts": {}, "src/other.ts": {} } } }),
      edit({ content: [{ type: "diff", path: "src/app.ts", newText: "x" }] }),
      edit({ rawInput: { uri: pathToFileURL(path.join(work, "src", "app.ts")).href } }),
      edit({
        rawInput: { file_path: "src/app.ts", edits: [{ old_string: "1", new_string: "2" }] },
      }),
    ];
    for (const call of ok) expect(editInsideFolder(call, work), JSON.stringify(call)).toBe(true);

    const blocked: EditInput[] = [
      fp("../work-evil/secret.txt"),
      fp(path.join(outside, "secret.txt")),
      ...(hasFileSymlink ? [fp("src/escape-file.ts")] : []),
      fp("escape-dir/new.ts"),
      fp(".git/hooks/pre-push"),
      fp(".git/config"),
      fp("."),
      fp("src/a.ts\0.txt"),
      edit({}),
      edit({ rawInput: { patch: "*** Update File: src/app.ts" } }),
      edit({
        locations: [{ path: "src/app.ts" }],
        rawInput: { file_path: path.join(outside, "secret.txt") },
      }),
      {
        toolCallId: "x",
        title: "Run",
        kind: "execute",
        locations: [{ path: "src/app.ts" }],
        rawInput: { command: "rm -rf src/app.ts" },
      },
      { toolCallId: "d", title: "Delete", kind: "delete", locations: [{ path: "src/app.ts" }] },
    ];
    for (const call of blocked)
      expect(editInsideFolder(call, work), JSON.stringify(call)).toBe(false);
    expect(editInsideFolder(fp("src/app.ts"), undefined)).toBe(false);
  });
});
