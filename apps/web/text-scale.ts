// The design scale stays in source px, checked by type-scale.test.ts. Scale the
// type (including the font shorthand) in dev and production, never box geometry,
// media queries, assets or user-authored CSS shown in a separate document.
export function scalableType(property: string, value: string) {
  const scale = (px: string) => "calc(" + px + " * var(--reading-scale, 1))";
  if (property === "font-size" || property === "line-height") {
    return /^\d+(?:\.\d+)?px$/.test(value) ? scale(value) : value;
  }
  if (property !== "font") return value;
  return value.replace(
    /^((?:(?:italic|normal|oblique|bold|[1-9]00)\s+)*)(\d+(?:\.\d+)?px)(?:\/(\d+(?:\.\d+)?px))?(?=[\s/]|$)/,
    (_, prefix: string, size: string, height?: string) =>
      prefix + scale(size) + (height ? "/" + scale(height) : ""),
  );
}
export const textScale = {
  postcssPlugin: "moonagentic-text-scale",
  Declaration(decl: { prop: string; value: string }) {
    if (decl.prop === "font-size" || decl.prop === "font" || decl.prop === "line-height") {
      const value = scalableType(decl.prop, decl.value);
      if (value !== decl.value) decl.value = value;
    }
  },
};
