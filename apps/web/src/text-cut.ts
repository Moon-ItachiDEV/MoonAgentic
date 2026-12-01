/**
 * Where to cut `text` for at most `at` UTF-16 units: `at`, or one before it when a character
 * written as two units (an emoji) sits across it, so no shortened text ends on half of one.
 */
export function cutAt(text: string, at: number): number {
  if (at <= 0 || at >= text.length) return at;
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? at - 1 : at;
}
