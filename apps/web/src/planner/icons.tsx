// The Planner's own line icons, drawn like the sprite's.
const PATHS = {
  cal: "M3.5 8.5A3.5 3.5 0 0 1 7 5h10a3.5 3.5 0 0 1 3.5 3.5V17a3.5 3.5 0 0 1-3.5 3.5H7A3.5 3.5 0 0 1 3.5 17ZM3.5 10.200h17M8 3v3.600M16 3v3.600",
  arrow: "M5 12h14m-5.500-5.500L19 12l-5.500 5.500",
  left: "M19 12H5m5.500-5.500L5 12l5.500 5.500",
  play: "M8.500 5.800v12.400L18.500 12Z",
  pause: "M9 6.500v11M15 6.500v11",
  trash:
    "M4.500 7h15M10 11v6M14 11v6M6.500 7l.900 11.200A2 2 0 0 0 9.400 20h5.200a2 2 0 0 0 2-1.800L17.500 7M9.300 7V4.800h5.400V7",
  redo: "M19.500 12a7.500 7.500 0 1 1-2.200-5.300M19.500 4.500v4h-4",
  open: "M14 4.500h5.500V10M19.500 4.500 11 13M17.500 14v3.500a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2H10",
  check: "m5 12.500 4.500 4.500L19 7.500",
  no: "m7 7 10 10M17 7 7 17",
  rep: "M17 3.500 20 6.500l-3 3M20 6.500H8a4 4 0 0 0-4 4v1M7 20.500l-3-3 3-3M4 17.500h12a4 4 0 0 0 4-4v-1",
  bell: "M6.500 16.500V11a5.500 5.500 0 0 1 11 0v5.500l1.500 2.200h-14ZM10 20.800a2.200 2.200 0 0 0 4 0",
  funnel: "M4.500 5.500h15l-5.800 7.200v5l-3.400 1.800v-6.800Z",
  chev: "m9.500 6 6 6-6 6",
} as const;
export type PnIcon = keyof typeof PATHS;

export function Pi({ n, s = 20, w = 1.7 }: { n: PnIcon; s?: number; w?: number }) {
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={w}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[n]} />
    </svg>
  );
}

/** The Planner's place in the menu and in the phone's tabs. */
export function PlannerNavIcon({ s = 22 }: { s?: number }) {
  return <Pi n="cal" s={s} w={1.6} />;
}
