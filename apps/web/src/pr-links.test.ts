import { describe, expect, it } from "vitest";
import { prAddresses, prParts, takePrLinks, withPrLinks } from "./pr-links.ts";

const URL = "https://github.com/Moon-ItachiDEV/MoonAgentic/pull/155";
const LINK = { url: URL, owner: "Moon-ItachiDEV", repo: "MoonAgentic", number: 155 };

describe("pull request links", () => {
  it("parses PR addresses, keeps tails, splits parts, and ignores other GitHub pages", () => {
    expect(prAddresses(`check ${URL}, merci`)).toEqual([LINK]);
    expect(prAddresses(`${URL}/files#diff-1`)[0]?.url).toBe(`${URL}/files#diff-1`);
    expect(prAddresses(`${URL} ${URL}`)).toHaveLength(1);
    expect(prAddresses("https://github.com/a/b/issues/3 https://github.com/a/b")).toEqual([]);
    expect(prParts(`check ${URL}`)).toEqual([{ text: "check " }, { link: LINK }]);
  });

  it("extracts links from composer text, restores them on send, and preserves indentation", () => {
    const basic = takePrLinks(`relis ${URL} stp`);
    expect(basic.text).toBe("relis stp");
    expect(withPrLinks(basic.text, basic.links)).toBe(`relis stp ${URL}`);
    expect(withPrLinks("/revue", basic.links)).toBe(`/revue ${URL}`);

    const only = takePrLinks(URL);
    expect(only.text).toBe("");
    expect(withPrLinks(only.text, only.links)).toBe(URL);

    const code = "\n\ndef f():\n    if x:\n        return 1\n";
    const pasted = takePrLinks(`Corrige ça dans ${URL} :${code}`);
    expect(pasted.text).toBe(`Corrige ça dans :${code}`);
    expect(withPrLinks(pasted.text.trim(), pasted.links)).toBe(
      `Corrige ça dans :${code.trimEnd()}\n${URL}`,
    );
    expect(takePrLinks(`a  ${URL}  ${URL}/files\tb\n\t${URL} c\nd ${URL}`).text).toBe(
      "a b\n\tc\nd",
    );
  });

  it("sends every unique address of a pull request while deduplicating repeats", () => {
    const files = `${URL}/files`;
    const remark = `${URL}#discussion_r42`;
    const { text, links } = takePrLinks(`Regarde ${files} et réponds à ${remark} ${files}`);
    expect(links.map((l) => l.url)).toEqual([files, remark]);
    expect(withPrLinks(text, links)).toBe(`Regarde et réponds à ${files} ${remark}`);
  });
});
