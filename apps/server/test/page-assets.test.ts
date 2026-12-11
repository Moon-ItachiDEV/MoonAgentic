// Audit FICHIERS-14 and FICHIERS-15: published page assets skip gitignored files and folder git hooks.
import { chmodSync, existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { namedIn, pageAssets } from "../src/page-assets.ts";
import { canLink } from "./can-link.ts";
import { git, initGitRepo, useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

function folder(files: Record<string, string>) {
  const root = cleanup.dir("moonagentic-page-");
  const dir = path.join(root, "folder");
  initGitRepo(dir, files);
  return { root, dir };
}

describe("what a published page keeps beside it", () => {
  it("parses CSS url() in linear time without ReDoS on malformed whitespace or repeated url( (#361)", () => {
    for (const bad of [`body { background: url(${" ".repeat(40_000)}; }`, "url(".repeat(40_000)]) {
      const start = performance.now();
      const refs = namedIn(bad, "css");
      expect(performance.now() - start).toBeLessThan(200);
      expect(refs).toEqual([]);
    }
    expect(
      namedIn(
        `a { background: url(img/a.png); mask: url("img/b (1).png"); content: url('img/c.png'); }`,
        "css",
      ),
    ).toEqual(["img/a.png", "img/b (1).png", "img/c.png"]);

    for (const badJs of ["import ".repeat(15_000), "export ".repeat(15_000)]) {
      const start = performance.now();
      const refs = namedIn(badJs, "js");
      expect(performance.now() - start).toBeLessThan(200);
      expect(refs).toEqual([]);
    }
    expect(
      namedIn(
        `import { a } from "./a.js";\nexport * from './b.js';\nimport "./c.js";\nimport("./d.js");`,
        "js",
      ),
    ).toEqual(["./a.js", "./b.js", "./c.js", "./d.js"]);
  });

  it.skipIf(!canLink)("keeps no file git ignores, even through a link to it", async () => {
    const { dir } = folder({
      ".gitignore": ".env\n",
      "page.html": '<script src="config.js"></script><link rel="stylesheet" href="style.css">',
      "style.css": "p { color: red }\n",
    });
    writeFileSync(path.join(dir, ".env"), "API_KEY=sk-live\n");
    symlinkSync(".env", path.join(dir, "config.js"));
    expect((await pageAssets(path.join(dir, "page.html"), dir)).map((a) => a.rel)).toEqual([
      "style.css",
    ]);
  });

  it("keeps no gitignored file whose name holds accents, directly or through a link", async () => {
    const { dir } = folder({
      ".gitignore": "clés.js\n",
      "page.html":
        '<script src="clés.js"></script><script src="alias.js"></script><link rel="stylesheet" href="style.css">',
      "style.css": "p { color: red }\n",
    });
    writeFileSync(path.join(dir, "clés.js"), "export const secret = 'sk-live';\n");
    if (canLink) symlinkSync("clés.js", path.join(dir, "alias.js"));
    expect((await pageAssets(path.join(dir, "page.html"), dir)).map((a) => a.rel)).toEqual([
      "style.css",
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "runs no command the folder's own git settings name",
    async () => {
      const { root, dir } = folder({ "page.html": '<img src="a.png">', "a.png": "x" });
      const marker = path.join(root, "hook-ran");
      const hook = path.join(root, "hook.sh");
      writeFileSync(hook, `#!/bin/sh\necho ran >> "${marker}"\n`);
      chmodSync(hook, 0o755);
      git(dir, "config", "core.fsmonitor", hook);
      git(dir, "status");
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);
      expect((await pageAssets(path.join(dir, "page.html"), dir)).map((a) => a.rel)).toEqual([
        "a.png",
      ]);
      expect(existsSync(marker)).toBe(false);
    },
  );
});
