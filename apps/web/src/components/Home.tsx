import { tr } from "../i18n/text.ts";
import { useState } from "react";
import { MoonMark } from "./MoonMark.tsx";

const linesForDay = () =>
  ({
    night: [tr("nightCode"), tr("nightStart"), tr("nightIdea")],
    evening: [tr("eveningPlans"), tr("eveningTask"), tr("eveningBuild")],
    morning: [tr("morningCoffee"), tr("morningStart"), tr("morningIdea")],
    afternoon: [tr("nextWork"), tr("todayBuild"), tr("todayIdea")],
  }) as const;

/** The part of the day an hour falls in, for the line the home page greets with. */
export const dayPart = (hour: number): keyof ReturnType<typeof linesForDay> =>
  hour >= 22 || hour < 5 ? "night" : hour >= 18 ? "evening" : hour < 12 ? "morning" : "afternoon";

/** The home page's line: one of three for the part of the day, the same while the page stays open. */
export const greetLine = (hour: number, pick: number): string => {
  const lines = linesForDay()[dayPart(hour)];
  return lines[Math.abs(Math.trunc(pick)) % lines.length]!;
};

/** The home page: the mark and a line, above the composer. */
export function Home({ loading, onStart }: { loading?: boolean; onStart?: () => void }) {
  const [pick] = useState(() => Math.floor(Math.random() * 3));
  return (
    <div className="view" id="view">
      <div className="gstack" id="gstack">
        <div className="greet gp on">
          <MoonMark className="mk" />
          <h1>{loading ? tr("loading") : greetLine(new Date().getHours(), pick)}</h1>
          {!loading && onStart && (
            <button className="practice-start press" onClick={onStart}>
              {tr("firstSteps")}
            </button>
          )}
        </div>
      </div>
      <div className="end" />
    </div>
  );
}
