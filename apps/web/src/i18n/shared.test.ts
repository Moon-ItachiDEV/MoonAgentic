import { displayNotice, noticesFor, type Thread } from "@moonagentic/protocol";
import { readExamples, simulateSkill } from "@moonagentic/protocol/skill-contract";
import { routeLabel } from "@moonagentic/protocol/project-profile";
import { afterEach, beforeEach, expect, it } from "vitest";
import { setLocale } from "./locale.ts";
import { said } from "./messages/shared.ts";

const english = () => setLocale({ language: "en", region: "en-US" });
beforeEach(english);
afterEach(() => void setLocale({ language: "fr", region: "fr-FR" }));

const thread = (over: Partial<Thread>) =>
  ({ id: "t", title: "Fil", status: "running", ...over }) as Thread;

it("says in English what the shared code really writes in French", () => {
  const pr = { number: 7, state: "open", checks: "passed", checkedHead: "abc" };
  const titles = [
    thread({ status: "waiting" }),
    thread({ status: "error" }),
    thread({ status: "idle" }),
    thread({ pr: pr as unknown as Thread["pr"] }),
  ].flatMap((after) => noticesFor([thread({})], [after], []));
  expect(titles.map((n) => said(n.title))).toEqual([
    "Waiting for your answer",
    "Thread failed",
    "Thread done",
    "PR #7 ready to merge",
  ]);
  expect(said(displayNotice(titles[0]!, true).body)).toBe("Open the app to read the alert.");
  expect(said(simulateSkill(undefined, {} as never).detail)).toBe("No readable contract");
  expect(said(routeLabel(undefined))).toBe("Inherited setting");
  expect(() => readExamples("x")).toThrow();
  try {
    readExamples("x");
  } catch (e) {
    expect(said((e as Error).message)).toMatch(/^Expected 1 to 50 JSON examples/);
  }
});

it("leaves any other text, and French, as they are", () => {
  expect(said("Attend ta réponse, vraiment")).toBe("Attend ta réponse, vraiment");
  setLocale({ language: "fr", region: "fr-FR" });
  expect(said("Fil terminé")).toBe("Fil terminé");
});
