import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, createLogger } from "vite";
import { describe, expect, it } from "vitest";
import webConfig from "../vite.config.ts";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const MAX_CHUNK_BYTES = 500 * 1024;
type Chunk = {
  type: "chunk";
  fileName: string;
  name: string;
  code: string;
  isEntry: boolean;
  isDynamicEntry: boolean;
  facadeModuleId: string | null;
  imports: string[];
  dynamicImports: string[];
  exports: string[];
  moduleIds: string[];
};
type Asset = { type: "asset"; fileName: string; source: string | Uint8Array };
const textOf = (s: string | Uint8Array) =>
  typeof s === "string" ? s : Buffer.from(s).toString("utf8");
const norm = (s: string) => s.replace(/\\/g, "/");

describe("web production build chunks", () => {
  it("splits Settings, ReviewPanel, NewProjectDialog, and update card styles on demand with no chunk over 500 kB", async () => {
    const config = typeof webConfig === "function" ? null : webConfig;
    expect(config?.build?.chunkSizeWarningLimit).toBeUndefined();
    const warnings: string[] = [];
    const push = (msg: string) => void warnings.push(msg);
    const result = (await build({
      configFile: path.resolve(webDir, "vite.config.ts"),
      root: webDir,
      build: { write: false },
      customLogger: { ...createLogger("warn"), info: () => undefined, warn: push, warnOnce: push },
    })) as { output: (Chunk | Asset)[] } | { output: (Chunk | Asset)[] }[];
    const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output);
    const chunks = outputs.filter((i): i is Chunk => i.type === "chunk");
    const assets = outputs.filter((i): i is Asset => i.type === "asset");
    const htmlAsset = assets.find((i) => i.fileName === "index.html");
    const sizeWarns = warnings.filter((w) => /larger than \d+ kB|chunkSizeWarningLimit/i.test(w));
    expect(sizeWarns, "Vite should not warn about oversized chunks").toEqual([]);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      const bytes = Buffer.byteLength(c.code, "utf8");
      expect(bytes, `${c.fileName} is ${bytes} bytes`).toBeLessThanOrEqual(MAX_CHUNK_BYTES);
    }
    const entry = chunks.find((c) => c.isEntry)!;
    expect(entry, "main entry chunk should exist").toBeDefined();
    expect(htmlAsset).toBeDefined();
    const html = textOf(htmlAsset!.source);
    const expectOnDemand = (c: Chunk, checkDynamic = true) => {
      expect(c.isEntry).toBe(false);
      if (checkDynamic) expect(c.isDynamicEntry).toBe(true);
      expect(entry.imports).not.toContain(c.fileName);
      expect(entry.dynamicImports).toContain(c.fileName);
      expect(html).not.toContain(c.fileName);
    };
    const bySuffix = (suffix: string) =>
      chunks.filter((c) => c.facadeModuleId && norm(c.facadeModuleId).endsWith(suffix));
    for (const suffix of ["/components/Settings.tsx", "/components/ReviewPanel.tsx"]) {
      const matched = bySuffix(suffix);
      expect(matched, `expected one dynamic chunk for ${suffix}`).toHaveLength(1);
      expectOnDemand(matched[0]!);
      if (suffix.endsWith("Settings.tsx")) {
        expect(matched[0]!.exports).toEqual(expect.arrayContaining(["SettingsLayer"]));
      }
    }
    for (const suffix of [
      "/components/LogCard.tsx",
      "/components/ProjectsPage.tsx",
      "/components/PullRequests.tsx",
    ]) {
      expect(bySuffix(suffix), `expected no chunk of its own for ${suffix}`).toHaveLength(0);
      expect(
        entry.moduleIds.some((id) => norm(id).endsWith(suffix)),
        `expected ${suffix} in the entry chunk`,
      ).toBe(true);
    }
    const newProject = chunks.find((c) => c.name === "NewProjectDialog");
    expect(newProject, "expected an on-demand chunk for NewProjectDialog").toBeDefined();
    expectOnDemand(newProject!, false);
    const styles = assets
      .filter((i) => i.fileName.endsWith(".css"))
      .map((i) => ({ fileName: i.fileName, css: textOf(i.source) }));
    const pageStyles = styles
      .filter((s) => html.includes(s.fileName))
      .map((s) => s.css)
      .join("\n");
    expect(pageStyles).toContain(".useg");
    expect(pageStyles).not.toContain(".ucard");
    const cardStyles = styles.filter((s) => s.css.includes(".ucard"));
    expect(cardStyles).toHaveLength(1);
    expect(html).not.toContain(cardStyles[0]!.fileName);
    // Server-side Zod validation schemas must never enter the web bundle, and QR code
    // generation (`uqr`) belongs strictly to the on-demand Settings chunk.
    const zodChunk = chunks.find((c) =>
      c.moduleIds.some((id) => /[\\/]node_modules[\\/].*zod[\\/]/.test(id)),
    );
    expect(zodChunk, "Zod should never be bundled in apps/web").toBeUndefined();
    const vendor = chunks.find((c) => c.name === "vendor");
    expect(vendor).toBeDefined();
    expect(
      vendor!.moduleIds.some((id) => /[\\/]uqr[\\/]/.test(id)),
      "uqr should stay out of the eagerly preloaded vendor chunk",
    ).toBe(false);
    for (const suffix of [
      "/components/Picker.tsx",
      "/components/ComposerMenus.tsx",
      "/components/ReviewCard.tsx",
      "/components/PrCard.tsx",
      "/components/DecisionCard.tsx",
      "/components/ProjectPage.tsx",
      "/components/Subscriptions.tsx",
      "/moon-mascot.ts",
      "/video-frames.ts",
    ]) {
      const matched = chunks.filter((c) => c.moduleIds.some((id) => norm(id).endsWith(suffix)));
      expect(matched, `expected one on-demand chunk for ${suffix}`).toHaveLength(1);
      expect(matched[0]!.isEntry).toBe(false);
      expect(entry.imports).not.toContain(matched[0]!.fileName);
      expect(html).not.toContain(matched[0]!.fileName);
    }
    expect(pageStyles).not.toContain(".vfwrap");
    expect(pageStyles).not.toContain(".usg-hero");
    expect(pageStyles).not.toContain(".memtop");
  });
});
