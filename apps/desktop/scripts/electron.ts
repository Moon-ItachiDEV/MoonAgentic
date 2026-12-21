// Starts the shell from the repository, for trying it out. pnpm does not run Electron's own
// download script, which every install would otherwise pay for: it is run here, once.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const pkg = path.dirname(require.resolve("electron/package.json"));
const pathFile = path.join(pkg, "path.txt");
if (!existsSync(pathFile))
  execFileSync(process.execPath, [path.join(pkg, "install.js")], { stdio: "inherit" });
const electron = path.join(pkg, "dist", readFileSync(pathFile, "utf8").trim());
const app = fileURLToPath(new URL("..", import.meta.url));
const verify = process.argv[2] === "--verify-recovery";
const dir = verify ? mkdtempSync(path.join(tmpdir(), "moon-wake-")) : undefined;
const args = dir
  ? ["--user-data-dir=" + path.join(dir, "profile"), path.join(app, "test", "desktop-wake.mjs")]
  : [app, ...process.argv.slice(2)];
if (dir) mkdirSync(path.join(dir, "profile"));
const child = spawn(electron, args, {
  stdio: "inherit",
  env: dir ? { ...process.env, MOONAGENTIC_PORT: "0", MOONAGENTIC_HOME: dir } : process.env,
});
child.on("exit", (code) => {
  if (!dir) process.exit(code ?? 0);
  const passed = code === 0 && existsSync(path.join(dir, "passed"));
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  } catch {
    // Trailing Chromium profile locks on Windows should not turn a passed check red.
  }
  process.exit(passed ? 0 : 1);
});
