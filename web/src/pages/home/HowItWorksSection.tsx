import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

const ICON = {
  width: 96,
  height: 96,
  viewBox: "0 0 96 96",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  className: "shrink-0 text-ok",
} as const;

const STEPS: { title: string; text: string; services: string[]; icon: ReactNode }[] = [
  {
    title: "Watch",
    text: "Every minute, a schedule on Amazon EventBridge wakes a Lambda function that asks RailRadar where every train in your journey is.",
    services: ["EventBridge Scheduler", "Lambda"],
    icon: (
      <svg {...ICON} aria-hidden="true">
        <circle cx="48" cy="48" r="40" opacity="0.35" />
        <circle cx="48" cy="48" r="27" opacity="0.6" />
        <circle cx="48" cy="48" r="14" />
        <path d="M48 48 L82 28" />
        <circle cx="70" cy="58" r="3.5" fill="currentColor" />
        <circle cx="30" cy="34" r="3.5" className="fill-primary stroke-primary" />
      </svg>
    ),
  },
  {
    title: "Judge",
    text: "The risk engine runs your trains together through the same fog, so a late first train makes every later change riskier, and keeps a verdict for each change in DynamoDB.",
    services: ["Lambda", "DynamoDB"],
    icon: (
      <svg {...ICON} aria-hidden="true">
        <path d="M12 66 A36 36 0 0 1 84 66" />
        <path d="M20 66 H24 M72 66 H76 M26 40 L29 43 M70 40 L67 43 M48 30 V35" />
        <path d="M48 66 L66 44" className="stroke-primary" strokeWidth="2.4" />
        <circle cx="48" cy="66" r="4" fill="currentColor" />
        <path d="M30 80 H66" opacity="0.5" />
      </svg>
    ),
  },
  {
    title: "Warn",
    text: "When the verdict for any change moves, Amazon SNS sends it to you by email or Telegram, before you would notice anything yourself.",
    services: ["EventBridge", "SNS"],
    icon: (
      <svg {...ICON} aria-hidden="true">
        <rect x="14" y="22" width="56" height="38" rx="10" />
        <path d="M26 60 L22 72 L38 60" />
        <path d="M26 36 H58 M26 46 H48" opacity="0.6" />
        <circle cx="72" cy="22" r="10" className="fill-primary stroke-primary" fillOpacity="0.2" />
        <path d="M72 17 V23 M72 27 V27.5" className="stroke-primary" strokeWidth="2.2" />
      </svg>
    ),
  },
  {
    title: "Re-route",
    text: "If a connection slips away, you get the next trains from that change station, and which of them still make your next train.",
    services: ["Lambda", "RailRadar"],
    icon: (
      <svg {...ICON} aria-hidden="true">
        <path d="M20 86 L42 50 L42 10 M30 86 L52 50 L52 10" opacity="0.45" />
        <path d="M42 50 C42 34 62 30 76 18 M52 50 C52 40 68 38 84 26" className="stroke-primary" />
        <path d="M70 14 L80 16 L78 26" className="stroke-primary" />
      </svg>
    ),
  },
];

/** Hills and pines far behind the panels. Wider than the screen, so it can slide while pinned. */
function FarRidge() {
  return (
    <div
      aria-hidden="true"
      data-parallax="50"
      className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[46%]"
    >
      <svg
        aria-hidden="true"
        data-fm="howRidge"
        viewBox="0 0 2400 400"
        preserveAspectRatio="xMinYMax slice"
        className="absolute bottom-0 left-0 h-full w-[160%] min-w-[1200px]"
      >
        <defs>
          <path
            id="fm-far-pine"
            d="M0 0 L-12 26 L-6 26 L-16 48 L-8 48 L-20 72 L20 72 L8 48 L16 48 L6 26 L12 26 Z"
          />
        </defs>
        <path
          d="M0 230 L120 190 L240 214 L380 150 L520 196 L660 170 L800 214 L960 160 L1100 200 L1240 150 L1400 196 L1540 172 L1700 210 L1860 156 L2000 198 L2160 166 L2300 204 L2400 180 L2400 400 L0 400 Z"
          className="fill-(--night-haze) stroke-(--border)"
          strokeWidth="1.5"
        />
        <g className="fill-(--night) stroke-(--border)" strokeWidth="1">
          {[
            "translate(160 214) scale(1.2)",
            "translate(230 222)",
            "translate(700 190) scale(1.4)",
            "translate(1180 196)",
            "translate(1260 176) scale(1.3)",
            "translate(1760 210) scale(1.1)",
            "translate(2240 196) scale(1.4)",
          ].map((transform) => (
            <use key={transform} href="#fm-far-pine" transform={transform} />
          ))}
        </g>
      </svg>
    </div>
  );
}

/** A small electric locomotive, drawn facing right, with its headlamp lit. */
function Locomotive() {
  return (
    <svg
      data-fm="loco"
      width="78"
      height="28"
      viewBox="0 0 78 28"
      className="absolute top-0 left-0"
      aria-hidden="true"
    >
      <rect x="6" y="4" width="62" height="16" rx="4" className="fill-(--snow)" />
      <path d="M68 4 H72 A6 6 0 0 1 78 10 V20 H68 Z" className="fill-(--snow)" />
      <rect x="12" y="8" width="10" height="6" rx="1.5" className="fill-card" />
      <rect x="27" y="8" width="10" height="6" rx="1.5" className="fill-card" />
      <rect x="42" y="8" width="10" height="6" rx="1.5" className="fill-card" />
      <circle cx="75" cy="13" r="2.4" className="fill-primary" />
      <circle cx="18" cy="22" r="3" className="fill-muted-foreground" />
      <circle cx="56" cy="22" r="3" className="fill-muted-foreground" />
    </svg>
  );
}

export function HowItWorksSection() {
  return (
    // GSAP wraps the pinned section in a spacer. This div is what React adds and removes, so a
    // hot reload of this component never asks React to remove a node it no longer parents.
    <div>
      <section
        id="how"
        data-fm="how"
        aria-labelledby="how-title"
        className="relative isolate min-h-svh overflow-hidden bg-background pt-[clamp(96px,13vh,132px)] pb-16 pinnable:pb-6"
      >
        <FarRidge />
        <div className="mx-auto flex max-w-[1240px] flex-wrap items-end justify-between gap-6 px-[clamp(20px,6vw,96px)]">
          <div>
            <p className="eyebrow mb-3.5 text-primary">How it works</p>
            <h2
              id="how-title"
              className="font-display text-[clamp(38px,4.4vw,64px)] leading-none font-extrabold"
            >
              Every train, every change, all night
            </h2>
          </div>
          <p className="max-w-[360px] text-base text-muted-foreground">
            All serverless on AWS: it runs every minute of the night and costs almost nothing in
            between.
          </p>
        </div>

        <div
          data-fm="howViewport"
          className="mx-auto mt-[clamp(36px,6vh,64px)] max-w-[1240px] px-[clamp(20px,6vw,96px)] pinnable:max-w-none"
        >
          <ol
            data-fm="panels"
            className="grid gap-6 sm:grid-cols-2 xl:grid-cols-4 pinnable:flex pinnable:flex-nowrap"
          >
            {STEPS.map((step, index) => (
              <li key={step.title} className="flex min-w-0 pinnable:w-[440px] pinnable:flex-none">
                <Card className="w-full gap-4 rounded-3xl border-border p-8 shadow-none">
                  <div className="flex items-start justify-between gap-4">
                    {step.icon}
                    <span
                      aria-hidden="true"
                      className="font-display text-[56px] leading-none font-extrabold text-foreground/15"
                    >
                      {String(index + 1).padStart(2, "0")}
                    </span>
                  </div>
                  <h3 className="font-display text-[34px] leading-tight font-extrabold tracking-[0.02em]">
                    {step.title}
                  </h3>
                  <p className="text-base text-muted-foreground">{step.text}</p>
                  <ul aria-label="Built with" className="mt-auto flex flex-wrap gap-2">
                    {step.services.map((service) => (
                      <li key={service}>
                        <Badge
                          variant="outline"
                          className="rounded-full border-border px-2.5 py-1 font-mono text-xs font-normal text-foreground/80"
                        >
                          {service}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </Card>
              </li>
            ))}
          </ol>

          <div aria-hidden="true" className="relative mt-9 h-[34px]">
            <div className="absolute inset-x-0 top-[22px] h-2 bg-[repeating-linear-gradient(90deg,var(--border)_0_4px,transparent_4px_22px)]" />
            <div className="absolute inset-x-0 top-[22px] h-0.5 bg-muted-foreground/45" />
            <div className="absolute inset-x-0 top-[28px] h-0.5 bg-muted-foreground/45" />
            <Locomotive />
          </div>
        </div>
      </section>
    </div>
  );
}
