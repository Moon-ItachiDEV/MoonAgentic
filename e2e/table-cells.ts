// Fit each number in its own column. A body can fit the screen while the
// figures and captions of a single table paint on top of each other.
export const sampleTables = [
  "| Projet | Délai de réponse médian | Nombre total de requêtes | Durée de traitement au 95ᵉ centile |\n| --- | --- | --- | --- |\n| Atlas | 42 ms | 123456789012345 | 123,4 ms |\n| Actes | 511 ms | 5400 | 55 ms |",
  "| Projet | Débit de téléchargement | Transfert | À récupérer | Taux | Nombre de réponses par seconde |\n|---|---|---|---|---|---|\n| Est | 3,5 Mo/s | 991,8 ms | 98,75 Mo | -18 % | 1 234 567,8 |\n| Ouest | 999 Mo/s | 1 234 ms | 10,05 Mo | +99,99 % | 999999999 |",
];

export function tableMetrics(el: Element) {
  const issues: string[] = [];
  const samples: { value: string; lines: number; label: string; font: number }[] = [];
  let checked = 0;
  for (const row of el.querySelectorAll("tr")) {
    const cells = [...row.querySelectorAll("th,td")].filter((cell) => cell.clientWidth > 0);
    for (const cell of cells) {
      checked++;
      const value = cell.textContent ?? "";
      const r = cell.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(cell);
      const rects = [...range.getClientRects()];
      if (
        cell.scrollWidth > cell.clientWidth + 1 ||
        rects.some((box) => box.left < r.left - 1 || box.right > r.right + 1)
      )
        issues.push("overflow " + value);
      for (const other of cells) {
        if (cell === other) continue;
        const b = other.getBoundingClientRect();
        const intersects = (a: DOMRect) =>
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        if (intersects(r) || rects.some(intersects)) issues.push(value + " / " + other.textContent);
      }
      if (!cell.matches("td[data-num]")) continue;
      const label = cell.getAttribute("data-label") ?? "";
      if (
        !label ||
        (getComputedStyle(row).display === "grid" &&
          !getComputedStyle(cell, "::before").content.includes(label))
      )
        issues.push("caption " + value);
      samples.push({
        value,
        label,
        lines: rects.length,
        font: parseFloat(getComputedStyle(cell).fontSize),
      });
    }
  }
  return { checked, samples, issues, overflow: document.documentElement.scrollWidth - innerWidth };
}
