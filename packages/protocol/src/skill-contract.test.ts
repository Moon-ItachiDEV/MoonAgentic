import { describe, expect, it } from "vitest";
import {
  skillExamples,
  readContract,
  readExamples,
  replaySkill,
  withExamples,
} from "./skill-contract.ts";

const contract = (inputs: string[], tool = "double", selector = "mock.retour.value") =>
  "~~~moonagentic-contract\n" +
  JSON.stringify({ inputs, tool, outputs: { resultat: selector } }) +
  "\n~~~";
const ex = {
  version: 1,
  input: { nombre: 2 },
  mock: { outil: "double", retour: { value: 4 } },
  expected: { resultat: 4 },
};
describe("skill contract", () => {
  it("binds tools, inputs and outputs without inferring results from ambiguous prose", () => {
    const installed = readContract(contract(["nombre"]));
    expect(installed?.outputs.resultat).toBe("mock.retour.value");
    for (const bad of [
      contract(["nombre", "unite"]),
      contract([], "triple"),
      contract(["nombre"], "double", "input.nombre"),
    ]) {
      const row = replaySkill({ installed, candidate: readContract(bad) }, [ex])[0];
      expect(row?.breaking).toBe(true);
    }
    for (const bad of [
      contract([], "double", "input.nombre"),
      contract([], "double", "exec(tool)"),
      "Répondre avec la clé a.\nRépondre avec la clé b.",
      "Texte libre",
    ]) {
      expect(readContract(bad)).toBeUndefined();
    }
  });
  it("saves only public examples, without duplicating the block", () => {
    const input = JSON.stringify({ ...ex, path: "a", extra: "omit me" });
    const draft = withExamples("intro", readExamples(input));
    expect(withExamples(draft, [ex])).toBe(draft);
    expect(skillExamples(draft, "[]")).toEqual({ examples: [ex] });
    expect(draft).not.toContain("omit me");
    for (const text of [
      "{",
      "[]",
      JSON.stringify(Array(51).fill(ex)),
      JSON.stringify({ ...ex, input: { secret: "xxx" } }),
      JSON.stringify({ ...ex, input: { s: "https://site.com" } }),
    ]) {
      expect(skillExamples("", text)).toEqual({ invalidExamples: true });
    }
  });
});
