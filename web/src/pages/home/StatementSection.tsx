import type { ReactNode } from "react";

const STATEMENT =
  "Every winter, fog slows trains across North India. When your journey has two, three or four trains, one late arrival can cost you every change after it. Fog Mode watches every train through the night and warns you early, while you still have options.";

/** One span per word, so the sentence can light up word by word as it scrolls past. */
const WORDS = STATEMENT.split(" ").map((text, position) => ({ text, id: `word-${position}` }));

const ICON = {
  width: 40,
  height: 40,
  viewBox: "0 0 40 40",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  className: "text-ok",
} as const;

const FEATURES: { title: string; text: string; icon: ReactNode }[] = [
  {
    title: "Every change of trains",
    text: "Made for journeys with one, two or three changes, the moments fog hurts most.",
    icon: (
      <svg {...ICON} aria-hidden="true">
        <path d="M4 30 H36 M4 30 L12 14 H28 L36 30 M12 14 V8 M28 14 V8 M20 30 V36" />
        <circle cx="12" cy="6" r="2" />
        <circle cx="28" cy="6" r="2" />
      </svg>
    ),
  },
  {
    title: "Simulated together",
    text: "Every train’s live position, every minute, run through the same fog: one late train makes the next change riskier.",
    icon: (
      <svg {...ICON} aria-hidden="true">
        <circle cx="20" cy="20" r="15" />
        <path d="M20 10 V20 L27 24" />
      </svg>
    ),
  },
  {
    title: "Told early",
    text: "An email or Telegram message as soon as any change is in doubt, with the backup trains you could take.",
    icon: (
      <svg {...ICON} aria-hidden="true">
        <path d="M10 28 V18 a10 10 0 0 1 20 0 V28 L33 31 H7 Z M17 34 a3 3 0 0 0 6 0" />
      </svg>
    ),
  },
];

export function StatementSection() {
  return (
    <section
      data-fm="statement"
      aria-labelledby="what-title"
      className="relative isolate overflow-hidden bg-background px-[clamp(20px,6vw,96px)] pt-[clamp(96px,16vh,180px)] pb-[clamp(80px,12vh,140px)]"
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div data-parallax="80" className="absolute inset-x-0 top-[8%] h-[46%] opacity-50">
          <div className="fog-layer top-0 h-full animate-drift-slow" />
        </div>
        <div
          data-parallax="-40"
          className="absolute -right-[12%] bottom-[6%] size-[min(80vw,620px)] rounded-full bg-[radial-gradient(circle,rgba(124,196,242,0.07),transparent_65%)]"
        />
      </div>
      <div className="mx-auto max-w-[1120px]">
        <h2 id="what-title" className="eyebrow mb-7 text-primary">
          What Fog Mode does
        </h2>
        <p className="font-display text-[clamp(34px,4.6vw,66px)] leading-[1.08] font-bold text-foreground">
          {WORDS.map((word) => (
            <span key={word.id}>
              <span data-fm="word">{word.text}</span>{" "}
            </span>
          ))}
        </p>
        <ul className="mt-[clamp(48px,8vh,88px)] flex flex-wrap gap-5">
          {FEATURES.map((feature) => (
            <li
              key={feature.title}
              data-fm="rise"
              className="min-w-0 flex-[1_1_260px] border-t border-border pt-[22px]"
            >
              {feature.icon}
              <h3 className="mt-3.5 mb-1.5 text-lg font-semibold">{feature.title}</h3>
              <p className="text-base text-muted-foreground">{feature.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
