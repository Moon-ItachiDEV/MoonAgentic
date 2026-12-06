// Launches a single shared Chromium server for the entire E2E suite so test files connect
// in milliseconds with isolated BrowserContexts instead of launching 45+ browsers.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    browserWs: string;
  }
}

const root = fileURLToPath(new URL("..", import.meta.url));

export default async function setup(project: TestProject) {
  if (!existsSync(path.join(root, "apps/web/dist/index.html"))) {
    throw new Error("Lance d'abord « pnpm build » : les tests E2E utilisent l'app construite.");
  }
  // Default lightweight headless shell for fast E2E runs; notification/push tests opt into full Chromium.
  const server = await chromium.launchServer();
  project.provide("browserWs", server.wsEndpoint());
  return async () => {
    await server.close();
  };
}
