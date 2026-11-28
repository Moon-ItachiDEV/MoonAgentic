import { describe, expect, it } from "vitest";
import { filesLabel, readableLead } from "./result-lead.ts";

describe("a finished thread's lead", () => {
  it("stops before a table flattened into it", () => {
    expect(
      readableLead(
        "Les 9 problèmes sont confirmés. Plusieurs sont moins graves que prévu. | | Problème | Gravité | |---|---| | 1 | /lock |…",
      ),
    ).toBe("Les 9 problèmes sont confirmés. Plusieurs sont moins graves que prévu.");
    expect(readableLead("Voici le bilan : | Problème | Gravité |")).toBe("Voici le bilan…");
  });

  it("leaves a lead without a table as it is", () => {
    expect(readableLead("La PR 155 n'est pas prête.")).toBe("La PR 155 n'est pas prête.");
    expect(readableLead("Un seul | ne fait pas un tableau.")).toBe(
      "Un seul | ne fait pas un tableau.",
    );
  });

  it("counts the files", () => {
    expect(filesLabel(1)).toBe("1 fichier modifié");
    expect(filesLabel(6, 6)).toBe("12 fichiers modifiés");
  });
});
