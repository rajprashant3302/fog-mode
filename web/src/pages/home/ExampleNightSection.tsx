import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  CHANGES,
  DIMMED,
  FINAL_MOMENT,
  MISSED,
  MOMENTS,
  OK,
  RISK,
  STATIONS,
  TRAINS,
} from "./night-states";

const STEPS = [
  {
    time: "22:40 · All on track",
    colour: "text-ok",
    border: "border-ok",
    title: "Three trains, two changes, all on time",
    text: "45 minutes to change at Kanpur Central and 45 at Varanasi. Fog Mode simulates all three trains together, every minute, in the same fog.",
  },
  {
    time: "23:55 · At risk at Kanpur Central",
    colour: "text-risk",
    border: "border-risk",
    title: "Fog settles over the line",
    text: "Train 1 slows near Etawah and is 33 minutes late. 12 minutes to spare at Kanpur Central. You get a Telegram message, and the backup trains from there.",
  },
  {
    time: "01:45 · Likely missed at Varanasi",
    colour: "text-missed",
    border: "border-missed",
    title: "The risk moves down the line",
    text: "You make Kanpur Central, but Train 2 leaves late into the same fog. Varanasi now looks 6 minutes short, so you get the next trains to Patna before you arrive.",
  },
] as const;

const SIGNALS = [
  { id: "sig1", label: "On track", colour: OK },
  { id: "sig2", label: "At risk", colour: RISK },
  { id: "sig3", label: "Likely missed", colour: MISSED },
] as const;

const BUBBLES = [
  {
    id: "bubble1",
    channel: "TELEGRAM · 23:55",
    colour: "text-risk",
    text: "Change 1 at Kanpur Central is at risk: 12 min to spare. Backup trains are on your trip page.",
  },
  {
    id: "bubble2",
    channel: "TELEGRAM · 01:45",
    colour: "text-missed",
    text: "You made Kanpur Central. Change 2 at Varanasi is now likely missed: here are the next trains to Patna.",
  },
] as const;

const final = MOMENTS[FINAL_MOMENT] ?? MOMENTS[0];

/** The route, NDLS to PNBE, with the traveller's position and a lamp at each change. */
function RouteLine() {
  return (
    <div aria-hidden="true" className="relative mx-2 mt-6 h-[74px] font-mono text-[11px]">
      {TRAINS.map((train, index) => (
        <span
          key={train}
          className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-[#8FA2BA] uppercase"
          style={{ left: `${(index * 2 + 1) * (100 / 6)}%` }}
        >
          {train}
        </span>
      ))}
      <div className="absolute inset-x-0 top-[30px] h-0.5 bg-[#22324B]" />
      <div
        data-fm="travelled"
        className="absolute top-[29px] left-0 h-1 rounded-sm bg-[#8FA6C4]"
        style={{ width: final?.traveller }}
      />
      {STATIONS.map((station) => {
        const change = CHANGES.find((c) => c.code === station.code);
        const state = change ? final?.changes[change.id] : undefined;
        return (
          <div
            key={station.code}
            className="absolute top-[31px]"
            style={{ left: `${station.at}%` }}
          >
            {change && state ? (
              <span
                data-fm={`node-${change.id}`}
                className="absolute -top-2 -left-2 block size-4 rounded-full border-[3px] bg-card"
                style={{ borderColor: state.colour, boxShadow: `0 0 12px ${state.colour}` }}
              />
            ) : (
              <span className="absolute -top-1.5 -left-1.5 block size-3 rounded-full bg-[#C9D6E6]" />
            )}
            <span
              className={cn(
                "absolute top-4 whitespace-nowrap text-[#C9D6E6]",
                station.at === 0 && "-left-2",
                station.at === 100 && "-right-2",
                station.at > 0 && station.at < 100 && "-translate-x-1/2",
              )}
            >
              {station.code}
            </span>
          </div>
        );
      })}
      <span
        data-fm="traveller"
        className="absolute top-[24px] -ml-2 block size-4 rounded-full border-[3px] border-[#E9F0F7] bg-[#0F1A2A] shadow-[0_0_14px_rgba(233,240,247,0.5)]"
        style={{ left: final?.traveller }}
      />
    </div>
  );
}

/** One row per change of trains: its state and how much of the time to change is left. */
function ChangeRows() {
  return (
    <ul className="mt-2 grid gap-4">
      {CHANGES.map((change) => {
        const state = final?.changes[change.id];
        return (
          <li key={change.id}>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
              <p className="text-sm font-medium text-[#C5D1DF]">
                <span className="font-mono text-[11px] text-[#8FA2BA] uppercase">
                  Change {change.index} ·{" "}
                </span>
                {change.station}
              </p>
              {/* One pill per moment, stacked; the scene cross-fades them. */}
              <span className="grid justify-items-end">
                {MOMENTS.map((moment, index) => {
                  const at = moment.changes[change.id];
                  return (
                    <span
                      key={at.label + String(index)}
                      data-fm={`${change.id}-${index}`}
                      aria-hidden={index === FINAL_MOMENT ? undefined : true}
                      className="col-start-1 row-start-1 rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap"
                      style={{
                        color: at.colour,
                        backgroundColor: at.fill,
                        opacity: index === FINAL_MOMENT ? 1 : 0,
                      }}
                    >
                      {at.label}
                    </span>
                  );
                })}
              </span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded bg-[#1A2840]">
              <div
                data-fm={`bar-${change.id}`}
                className="h-full rounded"
                style={{ width: state?.spare, backgroundColor: state?.colour }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** The board, drawn as it stands at 01:45, so it reads complete without motion. */
function JourneyBoard() {
  return (
    <Card className="w-full max-w-[640px] min-w-0 flex-[1_1_440px] gap-0 rounded-3xl border-[#1F2E45] p-[clamp(20px,2.6vw,32px)] shadow-[0_30px_80px_rgba(0,0,0,0.35)]">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 className="text-base font-semibold">Delhi → Patna · 3 trains, 2 changes</h3>
        <p className="font-mono text-xs text-[#8FA2BA]">EXAMPLE · DEC 19</p>
      </div>

      <ul
        aria-label="Journey signal"
        className="mt-4 flex flex-wrap gap-x-[18px] gap-y-2 text-[13px] font-medium text-[#C5D1DF]"
      >
        {SIGNALS.map((signal) => (
          <li key={signal.id} className="flex items-center gap-2">
            <span
              data-fm={signal.id}
              className="size-3 rounded-full"
              style={{
                background: signal.colour,
                boxShadow: `0 0 14px ${signal.colour}`,
                opacity: signal.id === "sig3" ? 1 : DIMMED,
              }}
            />
            {signal.label}
          </li>
        ))}
      </ul>

      <RouteLine />
      <ChangeRows />

      <div className="mt-[22px]">
        <div className="flex justify-between gap-3 text-[13px] text-[#C5D1DF]">
          <span>Fog on the route</span>
          <span className="font-mono text-xs text-[#8FA2BA]">light · thick · dense</span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded bg-[#1A2840]">
          <div
            data-fm="fogfill"
            className="h-full rounded bg-[linear-gradient(90deg,#5E7491,#DCE5F0)]"
            style={{ width: final?.fog }}
          />
        </div>
      </div>

      <div className="mt-[22px] flex flex-col gap-2.5">
        {BUBBLES.map((bubble) => (
          <div
            key={bubble.id}
            data-fm={bubble.id}
            className="max-w-[94%] self-start rounded-[16px_16px_16px_4px] border border-[#24395A] bg-secondary px-3.5 py-2.5"
          >
            <p className={cn("font-mono text-[11px]", bubble.colour)}>{bubble.channel}</p>
            <p className="mt-0.5 text-sm leading-normal">{bubble.text}</p>
          </div>
        ))}
      </div>
    </Card>
  );
}

export function ExampleNightSection() {
  return (
    // GSAP wraps the pinned section in a spacer. This div is what React adds and removes, so a
    // hot reload of this component never asks React to remove a node it no longer parents.
    <div>
      <section
        id="night"
        data-fm="night"
        aria-labelledby="night-title"
        // Always a night, whatever the hour: .scene-night brings back the night palette here.
        className="scene-night dark relative flex min-h-svh items-center overflow-hidden bg-night px-[clamp(20px,6vw,96px)] pt-[clamp(88px,11vh,120px)] pb-14 pinnable:pb-6"
      >
        <div
          aria-hidden="true"
          data-parallax="60"
          className="pointer-events-none absolute inset-0 opacity-90"
        >
          <div data-fm="nightFog" className="absolute inset-x-0 top-[18%] h-[80%]">
            <div className="fog-layer top-0 h-full animate-drift" />
          </div>
        </div>

        <div className="relative z-[1] mx-auto flex w-full max-w-[1240px] flex-wrap items-center gap-[clamp(32px,5vw,72px)]">
          <div className="max-w-[470px] min-w-0 flex-[1_1_320px]">
            <p className="eyebrow mb-3.5 text-primary">An example night</p>
            <h2
              id="night-title"
              className="mb-7 font-display text-[clamp(36px,3.6vw,52px)] leading-[1.02] font-extrabold"
            >
              Fog doesn’t stop trains. It slows them, one signal at a time.
            </h2>
            <ol className="flex flex-col gap-[18px]">
              {STEPS.map((step) => (
                <li
                  key={step.time}
                  data-fm="step"
                  className={cn("border-l-2 pl-[18px]", step.border)}
                >
                  <p className={cn("font-mono text-[13px]", step.colour)}>{step.time}</p>
                  <h3 className="mt-0.5 mb-1 text-lg font-semibold">{step.title}</h3>
                  <p className="text-[15px] leading-[1.55] text-[#A9B8CB]">{step.text}</p>
                </li>
              ))}
            </ol>
          </div>
          <JourneyBoard />
        </div>
      </section>
    </div>
  );
}
