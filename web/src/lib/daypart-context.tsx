/**
 * Keeps the page dressed for the time of day, by the visitor's own clock. It is checked every
 * 30 s, so the theme moves on by itself while the page stays open. Nothing is stored.
 */
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
} from "react";
import { type Daypart, LOOKS, type Sky, skyAt } from "./daypart";
import { useNow } from "./use-live-trip";

/** Dresses the document: data-daypart picks the palette in index.css, .dark the shadcn variants. */
export function applyDaypart(part: Daypart) {
  const root = document.documentElement;
  const look = LOOKS[part];
  root.dataset.daypart = part;
  root.classList.toggle("dark", look.dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", look.themeColor);
  document
    .querySelector('meta[name="color-scheme"]')
    ?.setAttribute("content", look.dark ? "dark" : "light");
}

interface DaypartState {
  part: Daypart;
  /** Today's sun, when each part starts, and where the sun or moon is now. */
  sky: Sky;
}

const DaypartContext = createContext<DaypartState | null>(null);

export function DaypartProvider({ children }: { children: ReactNode }) {
  const now = useNow(30_000);
  const sky = useMemo(() => skyAt(now), [now]);
  const part = sky.part;

  useLayoutEffect(() => applyDaypart(part), [part]);

  // From now on a change of part cross-fades (index.css); the first paint never does.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      document.documentElement.dataset.skyReady = "";
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const value = useMemo<DaypartState>(() => ({ part, sky }), [part, sky]);

  return <DaypartContext.Provider value={value}>{children}</DaypartContext.Provider>;
}

export function useDaypart(): DaypartState {
  const state = useContext(DaypartContext);
  if (!state) throw new Error("useDaypart needs a DaypartProvider above it");
  return state;
}
