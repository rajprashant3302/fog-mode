import { ArrowRightIcon } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { HeadlampDot } from "@/components/Wordmark";
import { LOOKS } from "@/lib/daypart";
import { useDaypart } from "@/lib/daypart-context";

export function CallToActionSection() {
  const { part } = useDaypart();
  return (
    <section
      data-fm="start"
      aria-labelledby="start-title"
      className="relative isolate overflow-hidden bg-background px-[clamp(20px,6vw,96px)] pt-[clamp(96px,14vh,150px)] pb-[clamp(96px,14vh,150px)]"
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        {/* A headlamp glowing through the fog behind the heading. */}
        <div
          data-parallax="90"
          className="absolute top-[44%] left-1/2 size-[min(90vw,760px)] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--primary)_16%,transparent),color-mix(in_srgb,var(--primary)_5%,transparent)_38%,transparent_68%)]"
        />
        <div data-parallax="-50" className="absolute inset-x-0 -bottom-12 h-3/5 opacity-90">
          <div className="fog-layer top-0 h-full animate-drift-slow" />
        </div>
      </div>

      <div className="mx-auto flex max-w-[860px] flex-col items-center text-center">
        <div data-fm="rise" className="flex flex-col items-center">
          <p className="eyebrow mb-3.5 flex items-center gap-2.5 text-primary">
            <HeadlampDot className="size-4" />
            Fog season is here
          </p>
          <h2
            id="start-title"
            className="mb-5 font-display text-[clamp(48px,6vw,96px)] leading-[0.92] font-black text-balance"
          >
            Travel {LOOKS[part].when} with a plan B
          </h2>
          <p className="max-w-[520px] text-muted-foreground">
            Enter your two, three or four trains. Fog Mode simulates them together through the night
            and tells you the moment any change of trains is in doubt.
          </p>
        </div>
        <div data-fm="rise" className="mt-9 flex flex-col items-center gap-4">
          <Button
            asChild
            size="lg"
            className="group h-14 rounded-full px-8 text-[17px] font-semibold shadow-[0_0_48px_var(--headlamp-glow)]"
          >
            <Link to="/start">
              Check my connection
              <ArrowRightIcon className="size-5 transition-transform group-hover:translate-x-0.5" />
            </Link>
          </Button>
          <p className="font-mono text-xs tracking-[0.06em] text-muted-foreground sm:text-[13px]">
            Two to four trains · Email or Telegram alerts · No account needed
          </p>
        </div>
      </div>
    </section>
  );
}
