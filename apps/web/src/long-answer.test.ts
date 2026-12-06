import { describe, expect, it } from "vitest";
import { answerHead } from "./long-answer.ts";

describe("the start of a long answer", () => {
  it("keeps short answers whole, cuts between paragraphs, and handles emoji surrogates", () => {
    expect(answerHead("Bonjour", 100)).toEqual({ head: "Bonjour", left: 0 });
    const text = `${"a".repeat(60)}\n\n${"b".repeat(60)}\n\n${"c".repeat(60)}`;
    const { head, left } = answerHead(text, 100);
    expect([head, head.length + left]).toEqual(["a".repeat(60), text.length]);

    // Neon's review of #197: ends on a whole character when an emoji sits across the cut.
    const emoji = `${"a".repeat(19_999)}😀${"b".repeat(100)}`;
    const cut = answerHead(emoji);
    expect([cut.head, cut.head.length + cut.left]).toEqual(["a".repeat(19_999), emoji.length]);
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    expect(lone.test(cut.head)).toBe(false);
  });

  it("never cuts inside fenced code blocks, including nested fences and single-line openings", () => {
    const code = "```ts\n" + "const x = 1;\n\n".repeat(20) + "```";
    expect(answerHead(`Avant.\n\n${code}\n\nAprès.`, 100).head).toBe("Avant.");
    // A block that opens the answer is drawn whole rather than cut.
    expect(answerHead(`${code}\n\nAprès.`, 100).head).toBe(code);
    const onlyCode = "```ts\n" + "const x = 1;\n".repeat(20) + "```\n";
    expect(answerHead(onlyCode, 100)).toEqual({ head: onlyCode, left: 0 });
    const nested = "~~~md\n```js\nconst a = 1;\n```\n" + "ligne\n\n".repeat(20) + "~~~";
    expect(answerHead(`Avant.\n\n${nested}\n\nAprès.`, 80).head).toBe("Avant.");
    const oneLine = "```" + "a".repeat(200);
    expect(answerHead(oneLine, 100)).toEqual({ head: oneLine, left: 0 });
  });
});
