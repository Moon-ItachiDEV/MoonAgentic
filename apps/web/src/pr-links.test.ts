import { describe, expect, it } from "vitest";
import { prAddresses, prLinks, prParts, takePrLinks, withPrLinks } from "./pr-links.ts";

const URL = "https://github.com/Moon-ItachiDEV/MoonAgentic/pull/155";

describe("pull request links", () => {
  it("finds a link and leaves the comma after it out", () => {
    expect(prLinks(`check ${URL}, merci`)).toEqual([
      { url: URL, owner: "Moon-ItachiDEV", repo: "MoonAgentic", number: 155 },
    ]);
  });

  it("keeps a link's tail (files tab) in its address", () => {
    expect(prLinks(`${URL}/files#diff-1`)[0]?.url).toBe(`${URL}/files#diff-1`);
  });

  it("takes links out of the composer text and gives them back in full when sent", () => {
    const { text, links } = takePrLinks(`relis ${URL} stp`);
    expect(text).toBe("relis stp");
    expect(withPrLinks(text, links)).toBe(`relis stp ${URL}`);
    expect(withPrLinks("/revue", links)).toBe(`/revue ${URL}`);
  });

  it("leaves an empty composer when only a link was pasted", () => {
    const { text, links } = takePrLinks(URL);
    expect(text).toBe("");
    expect(withPrLinks(text, links)).toBe(URL);
  });

  it("splits a message into text and links", () => {
    expect(prParts(`check ${URL}`)).toEqual([
      { text: "check " },
      { link: { url: URL, owner: "Moon-ItachiDEV", repo: "MoonAgentic", number: 155 } },
    ]);
  });

  it("counts the same pull request once", () => {
    expect(prLinks(`${URL} ${URL}/files`)).toHaveLength(1);
  });

  it("takes out only the link and the spaces around it, not the indentation of pasted code", () => {
    const pasted = `Corrige ça dans ${URL} :\n\ndef f():\n    if x:\n        return 1\n`;
    const { text, links } = takePrLinks(pasted);
    expect(text).toBe("Corrige ça dans :\n\ndef f():\n    if x:\n        return 1\n");
    expect(withPrLinks(text.trim(), links)).toBe(
      `Corrige ça dans :\n\ndef f():\n    if x:\n        return 1\n${URL}`,
    );
    // Links in a row, at a line's start or end, with tabs: nothing else moves.
    expect(takePrLinks(`a  ${URL}  ${URL}/files\tb\n\t${URL} c\nd ${URL}`).text).toBe(
      "a b\n\tc\nd",
    );
  });

  it("sends every address of a pull request, its chip shown once", () => {
    const files = `${URL}/files`;
    const remark = `${URL}#discussion_r42`;
    const { text, links } = takePrLinks(`Regarde ${files} et réponds à ${remark} ${files}`);
    expect(links.map((l) => l.url)).toEqual([files, remark]);
    expect(withPrLinks(text, links)).toBe(`Regarde et réponds à ${files} ${remark}`);
    expect(prAddresses(`${URL} ${URL}`)).toHaveLength(1);
  });

  it("ignores issues and other GitHub pages", () => {
    expect(prLinks("https://github.com/a/b/issues/3 https://github.com/a/b")).toEqual([]);
  });
});
