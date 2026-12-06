// « Se connecter à GitHub » in the built app against a real server and a stand-in github.com:
// the code to type, the list of repositories, where a clone goes, and a clone found on disk.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type E2eEnv, git, startE2e } from "./harness.ts";
import * as ui from "./ui.ts";

const { byBtn, byItem, byNav, byRadio, PHONE, poll, scrollWidth, shot, withPage } = ui;
let env: E2eEnv;
let fake: Server;
let approved = false;

beforeAll(async () => {
  fake = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/login/device/code") {
      res.end(
        JSON.stringify({
          device_code: "dev",
          user_code: "WDJB-MJHT",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 0.2,
        }),
      );
    } else if (req.url === "/login/oauth/access_token") {
      res.end(
        JSON.stringify(approved ? { access_token: "gho_e2e" } : { error: "authorization_pending" }),
      );
    } else if (req.url === "/user") {
      res.end(JSON.stringify({ login: "moon" }));
    } else if (req.url?.startsWith("/user/repos")) {
      res.end(
        JSON.stringify([
          { full_name: "moon/app", private: true, description: "L'appli", pushed_at: null },
          { full_name: "moon/site", private: false, description: "Le site", pushed_at: null },
          { full_name: "moon-org/outils", private: false, description: null, pushed_at: null },
        ]),
      );
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  const github = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  const gitDir = path.dirname(
    execFileSync(process.platform === "win32" ? "where" : "which", ["git"])
      .toString()
      .split(/\r?\n/)[0]!,
  );
  env = await startE2e({
    prefix: "moonagentic-gh-e2e-",
    prepare: ({ home }) => {
      const desktop = path.join(home, "Documents", "GitHub", "site");
      mkdirSync(desktop, { recursive: true });
      git(desktop, "init", "-q", "-b", "main");
      git(desktop, "remote", "add", "origin", "https://github.com/moon/site.git");
      return {
        PATH: [gitDir, path.dirname(process.execPath)].join(path.delimiter),
        MOONAGENTIC_GITHUB_URL: github,
        MOONAGENTIC_GITHUB_API_URL: github,
        DBUS_SESSION_BUS_ADDRESS: "",
      };
    },
  });
});
afterAll(async () => {
  fake?.close();
  await env?.stop();
});

describe("GitHub sign-in", () => {
  it("signs in with a code, lists the repositories and reuses a clone on disk", () =>
    withPage(env, undefined, async (page, errors) => {
      await byBtn(page, "Nouveau projet").first().click();
      await byRadio(page, "GitHub").click();
      const signIn = byBtn(page, "Se connecter");
      await signIn.waitFor();
      await shot(page, "g1-se-connecter");
      await signIn.click();
      const code = page.getByLabel("Code à taper sur GitHub");
      await poll(() => code.textContent()).toBe("WDJB-MJHT");
      await shot(page, "g2-code");
      // The user says yes on GitHub: the dialog goes on by itself.
      approved = true;
      const list = page.getByRole("group", { name: "Tes dépôts GitHub" });
      await poll(() => byBtn(list).count()).toBe(3);
      await list.getByText("Sur le PC").waitFor();
      await shot(page, "g3-depots");
      // The token stays on the server, sealed there: never in the page.
      expect(await page.content()).not.toContain("gho_e2e");
      if (process.platform === "win32") {
        const sealed = readFileSync(path.join(env.dataDir, "github-token.dpapi"));
        expect(sealed.length).toBeGreaterThan(0);
        expect(sealed.includes("gho_e2e")).toBe(false);
      } else {
        expect(readFileSync(path.join(env.dataDir, "github-token"), "utf8")).toBe("gho_e2e");
      }
      await byBtn(list, /^app/).click();
      await byBtn(page, /^Emplacement/).waitFor();
      await ui.cloneButton(page).waitFor();
      await shot(page, "g4-ou-va-le-clone");
      await byBtn(list, /^app/).click();
      await byBtn(list, /^site/).click();
      await page.getByRole("status").getByText("Déjà sur le PC").waitFor();
      await shot(page, "g5-deja-clone");
      await ui.createButton(page).click();
      await page.waitForURL(/\/p\//);
      await byBtn(page, "Nouveau projet").first().click();
      await byRadio(page, "GitHub").click();
      await list.getByText("Projet", { exact: true }).waitFor();
      await withPage(env, PHONE, async (phone) => {
        await byBtn(byNav(phone, "Sections"), "Projets").click();
        await byItem(phone, "Nouveau projet").click();
        await byRadio(phone, "GitHub").click();
        await byBtn(phone.getByRole("group", { name: "Tes dépôts GitHub" }), /^app/).waitFor();
        expect(await scrollWidth(phone)).toBeLessThanOrEqual(390);
        await shot(phone, "g6-mobile", 500);
      });
      expect(errors).toEqual([]);
    }));
});
