/** A length of time as a clock reads it: « 58 s », « 6 min 13 », « 1 h 04 ». */
export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60
    ? `${m} min ${String(s % 60).padStart(2, "0")}`
    : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
};
