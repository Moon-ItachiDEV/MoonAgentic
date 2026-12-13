import { describe, expect, it } from "vitest";
import {
  composerCommands,
  fillTemplate,
  messageTokens,
  resolveSubmission,
  triggerAt,
} from "./commands.ts";

describe("project command arguments", () => {
  const cmd = composerCommands({
    agent: undefined,
    agentCommands: undefined,
    projectCommands: [
      { name: "relis", description: "Relis le code", template: "Lis $ARGUMENTS ici." },
    ],
  });
  it.each(["$&", "$$", "$'", "$`", "$1", "$HOME", "a\nb", "🔎 par 日本語"])(
    "keeps literal text %s when resolving a project command",
    (input) => {
      expect(resolveSubmission("/relis " + input, cmd)).toEqual({
        kind: "send",
        text: "Lis " + input + " ici.",
      });
      expect(fillTemplate("A $ARGUMENTS B $ARGUMENTS", input)).toBe("A " + input + " B " + input);
    },
  );
});

describe("composer trigger separators", () => {
  it.each([" ", "\n", "\t", "\u00a0", "\u202f", "\u3000"])(
    "recognizes the same mention after %j during input and after submission",
    (sep) => {
      for (const word of ["@app", "$audit", "/revue"]) {
        const prefix = "文書" + sep;
        const msg = prefix + word;
        if (!word.startsWith("/")) expect(messageTokens(msg).at(-1)?.text).toBe(word);
        expect(triggerAt(msg, msg.length)).toEqual({
          kind: word[0],
          query: word.slice(1),
          start: prefix.length,
          end: msg.length,
        });
      }
    },
  );
  it("does not turn a mail address, an internal slash or a currency amount into a new suggestion", () => {
    for (const word of ["x@y.test", "a/b", "a$5"]) expect(triggerAt(word, word.length)).toBeNull();
  });
});
