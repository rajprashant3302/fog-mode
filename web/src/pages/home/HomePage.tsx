import { useRef } from "react";
import { CallToActionSection } from "./CallToActionSection";
import { ExampleNightSection } from "./ExampleNightSection";
import { HeroSection } from "./HeroSection";
import { HowItWorksSection } from "./HowItWorksSection";
import { StatementSection } from "./StatementSection";
import { TripPageSection } from "./TripPageSection";
import { useHomeAnimations } from "./useHomeAnimations";

/** Snow falling over the whole page, in two layers. Decorative only. */
function Snowfall() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[15] overflow-hidden opacity-(--snow-strength)"
    >
      <div className="snow-near absolute -top-[1200px] right-0 bottom-0 -left-[300px] animate-snow-near will-change-transform" />
      <div className="snow-far absolute -top-[720px] -right-[180px] bottom-0 left-0 animate-snow-far opacity-70 will-change-transform" />
    </div>
  );
}

/** How far down the page you are: an amber line under the header. Decorative only. */
function ScrollProgress() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-(--header-h) z-30 h-0.5 -translate-y-px"
    >
      <div
        data-fm="progress"
        className="h-full origin-left bg-primary shadow-[0_0_12px_var(--primary)]"
        style={{ transform: "scaleX(0)" }}
      />
    </div>
  );
}

/**
 * The landing page: what Fog Mode does, told as one foggy night on the line. Trip entry is on its
 * own page (/start); every call to action here links there.
 */
export function HomePage() {
  const scope = useRef<HTMLDivElement>(null);
  useHomeAnimations(scope);

  return (
    <div ref={scope} className="relative text-[17px] leading-[1.6]">
      <Snowfall />
      <ScrollProgress />
      <HeroSection />
      <StatementSection />
      <ExampleNightSection />
      <HowItWorksSection />
      <TripPageSection />
      <CallToActionSection />
    </div>
  );
}
