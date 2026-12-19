import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const POINTS = [
  "A verdict for every change of trains, updated as the trains move",
  "Where every train is, and how late",
  "Your time to spare at each change station",
  "Backup trains, and which of them still make your next train",
] as const;

const ROUTE = ["NDLS", "CNB", "BSB", "PNBE"] as const;

/** The trip card's light palette (it pictures a phone screen in daylight mode). */
const STATE_PILL = {
  risk: "bg-[#F6ECC9] text-[#7A5A00]",
  ok: "bg-[#DCEFE2] text-[#1E6B3A]",
} as const;

const CHANGE_ROWS = [
  {
    label: "Change 1 · Kanpur Central",
    detail: "Train 1 arrives 00:58, 33 min late",
    state: "At risk · 12 min",
    tone: "risk",
  },
  {
    label: "Change 2 · Varanasi",
    detail: "Train 3 leaves 06:25, on time",
    state: "On track · 45 min",
    tone: "ok",
  },
] as const;

const BACKUPS = [
  { time: "01:45", to: "reaches Varanasi 05:58", makesNext: true },
  { time: "03:20", to: "reaches Varanasi 07:35", makesNext: false },
] as const;

/** A picture of the trip page on a phone, for a three-train journey. */
function TripCard() {
  return (
    <div
      data-fm="card"
      className="w-[min(420px,100%)] rounded-[28px] bg-[#F3F6FA] p-[clamp(18px,5vw,26px)] text-[#17202A] shadow-[0_40px_100px_rgba(0,0,0,0.5),0_0_0_1px_rgba(255,255,255,0.06)]"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold tracking-[0.08em] text-[#525D6B] uppercase">
            3 trains · 2 changes
          </p>
          <p className="mt-0.5 font-display text-[28px] leading-[1.1] font-extrabold">
            Delhi → Patna
          </p>
        </div>
        <span
          className={cn(
            "flex-none rounded-full px-3 py-1.5 text-sm font-semibold",
            STATE_PILL.risk,
          )}
        >
          At risk
        </span>
      </div>

      {/* The route, with a lamp at each change. */}
      <div aria-hidden="true" className="mt-4 flex items-center">
        {ROUTE.map((code, index) => (
          <div key={code} className={cn("flex items-center", index > 0 && "flex-1")}>
            {index > 0 && (
              <span className={cn("h-0.5 flex-1", index === 1 ? "bg-[#17202A]" : "bg-[#C3CCD6]")} />
            )}
            <span className="flex flex-col items-center gap-1">
              <span
                className={cn(
                  "size-2.5 rounded-full",
                  code === "CNB" && "size-3 bg-[#D18B00] ring-4 ring-[#F6ECC9]",
                  code === "BSB" && "size-3 bg-[#1E6B3A] ring-4 ring-[#DCEFE2]",
                  (code === "NDLS" || code === "PNBE") && "bg-[#17202A]",
                )}
              />
            </span>
          </div>
        ))}
      </div>
      <div
        aria-hidden="true"
        className="mt-1.5 flex justify-between font-mono text-[11px] text-[#525D6B]"
      >
        {ROUTE.map((code) => (
          <span key={code}>{code}</span>
        ))}
      </div>

      <div className="mt-4 rounded-[18px] border border-[#D5DBE1] bg-white p-4">
        <p className="font-display text-5xl leading-none font-extrabold text-[#7A5A00]">12 min</p>
        <p className="mt-1 text-sm text-[#525D6B]">to change at Kanpur Central, and falling</p>
      </div>

      <ul className="mt-3 flex flex-col gap-2 text-sm">
        {CHANGE_ROWS.map((row) => (
          <li
            key={row.label}
            className="flex items-center justify-between gap-3 rounded-[14px] border border-[#D5DBE1] bg-white px-3.5 py-2.5"
          >
            <span className="min-w-0">
              <strong className="block font-semibold">{row.label}</strong>
              <span className="text-xs text-[#525D6B]">{row.detail}</span>
            </span>
            <span
              className={cn(
                "flex-none rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap",
                STATE_PILL[row.tone],
              )}
            >
              {row.state}
            </span>
          </li>
        ))}
      </ul>

      <p className="mt-4 mb-2 text-xs font-semibold tracking-[0.08em] text-[#525D6B] uppercase">
        If you miss Train 2 at Kanpur Central
      </p>
      <ul className="flex flex-col gap-2 text-sm">
        {BACKUPS.map((backup) => (
          <li
            key={backup.time}
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
          >
            <span>
              <span className="font-mono font-medium">{backup.time}</span> · {backup.to}
            </span>
            {backup.makesNext ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#DCEFE2] px-2 py-0.5 text-xs font-semibold text-[#1E6B3A]">
                <CheckIcon aria-hidden="true" className="size-3.5" />
                Still in time for your next train
              </span>
            ) : (
              <span className="text-xs text-[#8A4B2A]">Misses Train 3</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function TripPageSection() {
  return (
    <section
      id="trip"
      data-fm="trip"
      aria-labelledby="trip-title"
      className="relative overflow-hidden bg-night px-[clamp(20px,6vw,96px)] py-[clamp(96px,14vh,160px)]"
    >
      <div
        aria-hidden="true"
        data-parallax="70"
        className="pointer-events-none absolute inset-0 opacity-90"
      >
        <div
          data-fm="tripFogL"
          className="absolute top-[30%] -left-[10%] h-3/5 w-[70%] bg-[radial-gradient(ellipse_at_60%_50%,rgb(var(--fog-rgb)/0.22),transparent_70%)]"
        />
        <div
          data-fm="tripFogR"
          className="absolute top-[36%] -right-[10%] h-3/5 w-[70%] bg-[radial-gradient(ellipse_at_40%_50%,rgb(var(--fog-rgb)/0.2),transparent_70%)]"
        />
      </div>
      <div className="relative mx-auto flex max-w-[1240px] flex-wrap items-center gap-[clamp(40px,6vw,96px)]">
        <div className="min-w-0 flex-[1_1_360px]">
          <p className="eyebrow mb-3.5 text-primary">Your trip page</p>
          <h2
            id="trip-title"
            className="mb-5 font-display text-[clamp(38px,4.4vw,64px)] leading-none font-extrabold"
          >
            The whole night, at a glance
          </h2>
          <p className="mb-7 max-w-[460px] text-muted-foreground">
            One link, no app to install. Open it on the platform, in your berth or at home, and it
            always shows where every change stands.
          </p>
          <ul className="flex flex-col gap-3.5">
            {POINTS.map((point) => (
              <li key={point} className="flex items-baseline gap-3">
                <span
                  aria-hidden="true"
                  className="size-2 flex-none -translate-y-0.5 rounded-full bg-primary"
                />
                {point}
              </li>
            ))}
          </ul>
        </div>
        <div className="flex min-w-0 flex-[1_1_380px] justify-center perspective-[1200px]">
          <TripCard />
        </div>
      </div>
    </section>
  );
}
