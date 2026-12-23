import { expect, it } from "vitest";
import { sanitizeStudioCss } from "./render.ts";

it("preserves child combinators and harmless escapes while stripping remote CSS loads", () => {
  expect(sanitizeStudioCss('ul > li { color: red; } .dot::before { content: "\\2022"; }')).toBe(
    'ul > li { color: red; } .dot::before { content: "\\2022"; }',
  );
  const stripped = sanitizeStudioCss(
    '@import url("https://evil.example/a.css"); ul > li { background: url(https://evil.example/b.png); }',
  );
  expect(stripped).not.toMatch(/@import|url\s*\(/i);
  expect(stripped).toContain("ul > li");
  expect(sanitizeStudioCss("body { background: \\75 rl(https://evil.example/x.png); }")).toBe("");
});
