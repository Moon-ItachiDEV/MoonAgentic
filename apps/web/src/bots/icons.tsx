// The bots' own icons, drawn as in the validated mockup: a 24 px grid, round strokes.
import type { ReactNode } from "react";

const DOT = { fill: "currentColor", stroke: "none" } as const;

/** Each icon: its drawing, and its stroke when it is not 1.9. */
const ICONS = {
  wave: [<path key="0" d="M5 10.5v3M9.7 6.5v11M14.3 8.5v7M19 10.5v3" />, 2.5],
  up: [<path key="0" d="M12 19.5V5M5.8 11.2 12 5l6.2 6.2" />, 2.6],
  plus: [<path key="0" d="M12 5v14M5 12h14" />, 2],
  mic: [
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
    </>,
    2,
  ],
  x: [<path key="0" d="M5.5 5.5l13 13M18.5 5.5l-13 13" />, 2.1],
  chev: [<path key="0" d="M9.5 5.5 16 12l-6.5 6.5" />, 2.3],
  chevd: [<path key="0" d="M5.5 9.5 12 16l6.5-6.5" />, 2.3],
  pin: [
    <path
      key="0"
      d="M14.8 2.8 21.2 9.2l-3.4 1-2.6 2.6-.3 5.2L5.8 8.9l5.2-.3 2.6-2.6zM10 14l-6.8 6.8"
    />,
  ],
  eyeoff: [
    <path
      key="0"
      d="M3 3l18 18M10.2 5.7A9.8 9.8 0 0 1 12 5.5c5.3 0 9 4.3 10 6.5a14 14 0 0 1-2.7 3.6M6.2 7.3A14 14 0 0 0 2 12c1 2.2 4.7 6.5 10 6.5a9.6 9.6 0 0 0 4.2-.9M9.7 9.7a3.3 3.3 0 0 0 4.6 4.6"
    />,
  ],
  trash: [
    <path
      key="0"
      d="M3.5 6.5h17M9 6.5V4a.8.8 0 0 1 .8-.8h4.4a.8.8 0 0 1 .8.8v2.5M5.5 6.5l.9 12.2a2 2 0 0 0 2 1.8h7.2a2 2 0 0 0 2-1.8l.9-12.2M10 10.5v6M14 10.5v6"
    />,
  ],
  unread: [
    <>
      <path d="M13 4.5H6.5A2.5 2.5 0 0 0 4 7v8.5A2.5 2.5 0 0 0 6.5 18H8l2.2 2.8a1 1 0 0 0 1.6 0L14 18h3.5a2.5 2.5 0 0 0 2.5-2.5V11" />
      <circle cx="19" cy="5" r="2.6" {...DOT} />
    </>,
  ],
  sec: [
    <path
      key="0"
      d="M21 10.5v-1a2.3 2.3 0 0 0-2.3-2.3h-6.4L10 4.5H5.3A2.3 2.3 0 0 0 3 6.8v10.4a2.3 2.3 0 0 0 2.3 2.3H12M18.2 14v7M14.7 17.5h7"
    />,
  ],
  share: [
    <path
      key="0"
      d="M12 15V3M7.5 7.2 12 2.7l4.5 4.5M3.5 13.5v4.8a2.2 2.2 0 0 0 2.2 2.2h12.6a2.2 2.2 0 0 0 2.2-2.2v-4.8"
    />,
  ],
  ren: [
    <path
      key="0"
      d="M11 3.8H6.3a2.5 2.5 0 0 0-2.5 2.5v11.4a2.5 2.5 0 0 0 2.5 2.5h11.4a2.5 2.5 0 0 0 2.5-2.5V13M17.8 3.3a2 2 0 0 1 2.9 2.9l-8.3 8.3-3.8.9.9-3.8z"
    />,
  ],
  dots: [
    <>
      <circle cx="5" cy="12" r="1.6" {...DOT} />
      <circle cx="12" cy="12" r="1.6" {...DOT} />
      <circle cx="19" cy="12" r="1.6" {...DOT} />
    </>,
  ],
  copy: [
    <>
      <rect x="8" y="3.5" width="12.5" height="12.5" rx="2.5" />
      <path d="M5 8.5V18a2.5 2.5 0 0 0 2.5 2.5H17" />
    </>,
  ],
  prof: [
    <>
      <circle cx="12" cy="12" r="9.2" />
      <circle cx="12" cy="9.8" r="3.1" />
      <path d="M6.3 18.2a6.4 6.4 0 0 1 11.4 0" />
    </>,
  ],
  find: [
    <>
      <circle cx="10.5" cy="10.5" r="6.7" />
      <path d="M15.5 15.5l5 5" />
    </>,
    2.1,
  ],
  lib: [
    <path
      key="0"
      d="M3 7.3A2.3 2.3 0 0 1 5.3 5h4.3L12 7.6h6.7A2.3 2.3 0 0 1 21 9.9v7.3a2.3 2.3 0 0 1-2.3 2.3H5.3A2.3 2.3 0 0 1 3 17.2z"
    />,
  ],
  img: [
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.6" />
      <circle cx="15.8" cy="9.3" r="1.5" />
      <path d="M3.5 16.5l4.7-4.7a1.5 1.5 0 0 1 2.1 0l6.2 6.7" />
    </>,
  ],
  cam: [
    <>
      <path d="M4.8 7.5h2.4l1.5-2.3h6.6l1.5 2.3h2.4A1.8 1.8 0 0 1 21 9.3v8.4a1.8 1.8 0 0 1-1.8 1.8H4.8A1.8 1.8 0 0 1 3 17.7V9.3a1.8 1.8 0 0 1 1.8-1.8z" />
      <circle cx="12" cy="13.2" r="3.3" />
    </>,
  ],
  file: [
    <path
      key="0"
      d="M8 3.5h7l4 4v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zM9.5 12.5h5M9.5 16h5"
    />,
  ],
  pc: [
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="2.2" />
      <path d="M8.5 20h7M12 16.5V20" />
    </>,
  ],
  clock: [
    <>
      <circle cx="12" cy="12" r="8.8" />
      <path d="M12 7.5V12H8.2" />
    </>,
  ],
  model: [<path key="0" d="M12 3.5l2 5.5 5.5 2-5.5 2-2 5.5-2-5.5-5.5-2 5.5-2z" />],
  ok: [
    <>
      <circle cx="12" cy="12" r="8.8" />
      <path d="M8.3 12.3l2.6 2.6 4.9-5.3" />
    </>,
  ],
  undo: [<path key="0" d="M9 6.5 4.5 11 9 15.5M4.5 11h10a5 5 0 0 1 0 10h-2" />],
  talk: [
    <path
      key="0"
      d="M6.5 4.5h11A2.5 2.5 0 0 1 20 7v8.5a2.5 2.5 0 0 1-2.5 2.5H14l-2.2 2.8a1 1 0 0 1-1.6 0L8 18H6.5A2.5 2.5 0 0 1 4 15.5V7a2.5 2.5 0 0 1 2.5-2.5z"
    />,
  ],
  stop: [<rect key="0" x="7" y="7" width="10" height="10" rx="2.2" fill="currentColor" />, 2],
  down: [<path key="0" d="M12 5v14.5M5.8 13.3 12 19.5l6.2-6.2" />, 2.4],
} satisfies Record<string, [ReactNode, number?]>;

export type BotIconName = keyof typeof ICONS;

/** One of the bots' icons, 22 px unless said. */
export function Bzi({ n, s = 22, className }: { n: BotIconName; s?: number; className?: string }) {
  const [drawing, width = 1.9] = ICONS[n] as [ReactNode, number?];
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {drawing}
    </svg>
  );
}

/** The paper plane before a message that went to another bot. */
export function SentIcon() {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20.5 3.5 10.2 13.8M20.5 3.5 14.2 20.5l-4-6.7-6.7-4z" />
    </svg>
  );
}

/** The bots in the side bar: a round face with its two eyes. */
export function BotsNavIcon({ s = 22 }: { s?: number }) {
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3.5c4.8 0 8.5 3.4 8.5 8.2 0 4.9-3.6 8.8-8.5 8.8s-8.5-3.7-8.5-8.5c0-4.6 3.7-8.5 8.5-8.5z" />
      <path d="M12.2 8.8v3M15.6 8.8v3" />
    </svg>
  );
}

/** The thin chevron of the pages' headers, which the page sizes. */
export function BackIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M17.6 3 6.4 12l11.2 9" />
    </svg>
  );
}

/** The question mark of « À propos des discussions masquées ». */
export function HelpIcon() {
  return (
    <svg
      className="q"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8.3 8.6a3.7 3.7 0 1 1 5.6 3.2c-1.2.75-1.9 1.5-1.9 3.1" />
      <circle cx="12" cy="18.7" r=".95" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** The four squares of « Modèles de bots ». */
export function GalleryIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.75" y="2.75" width="7.4" height="7.4" rx="1.2" />
      <rect x="13.85" y="2.75" width="7.4" height="7.4" rx="1.2" />
      <rect x="2.75" y="13.85" width="7.4" height="7.4" rx="1.2" />
      <path d="M17.55 13.95v7.2M13.95 17.55h7.2" />
    </svg>
  );
}

/** The thick magnifier of the bots' search. */
export function SearchIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="7" />
      <path d="M15.6 15.6l4.7 4.7" />
    </svg>
  );
}
