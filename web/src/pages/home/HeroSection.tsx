import {
  CloudMoon,
  CloudSun,
  type LucideIcon,
  Moon,
  MoonStar,
  Sun,
  SunDim,
  Sunrise,
  Sunset,
} from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { type Daypart, LOOKS } from "@/lib/daypart";
import { useDaypart } from "@/lib/daypart-context";

/*
 * The hero is one landscape that keeps the visitor's time of day: sky, sun or moon where the real
 * ones are, clouds, kites and birds by day, stars and lit windows by night, a town, a train
 * crossing a viaduct, and the line running towards you through the fog. Every colour is a token
 * from index.css (--sky-1, --hill-near, --coach, ...), so the palette for the hour repaints it.
 * Layers are 1440 by 900 scenes anchored to the bottom; useHomeAnimations moves them on scroll.
 * By day the fog and headlamps are faint; scrolling raises --fog-push on the hero from 0 to 1,
 * so the push into the fog reads the same at any hour.
 */

const DAYPART_ICONS: Record<Daypart, LucideIcon> = {
  dawn: Sunrise,
  morning: CloudSun,
  midday: Sun,
  afternoon: SunDim,
  goldenHour: Sunset,
  dusk: CloudMoon,
  night: Moon,
  lateNight: MoonStar,
};

/** [x, y, radius, twinkles] in the 1440 by 900 scene. */
const STARS: readonly (readonly [number, number, number, boolean])[] = [
  [80, 60, 1.2, false],
  [190, 140, 1, true],
  [260, 40, 1.4, false],
  [340, 210, 1, false],
  [420, 90, 0.8, false],
  [505, 160, 1.3, true],
  [590, 50, 1, false],
  [650, 230, 0.9, false],
  [760, 110, 1.5, true],
  [830, 30, 0.9, false],
  [900, 190, 1.1, false],
  [975, 80, 0.8, false],
  [1040, 270, 1, false],
  [1230, 70, 1.2, true],
  [1290, 220, 0.9, false],
  [1360, 120, 1.4, false],
  [1405, 300, 0.8, false],
  [40, 280, 1, false],
  [130, 350, 0.8, false],
  [300, 320, 1.1, true],
  [470, 300, 0.9, false],
  [560, 380, 0.7, false],
  [880, 330, 0.8, false],
  [990, 390, 0.7, false],
  [1270, 360, 0.9, false],
  [1190, 300, 0.8, false],
  [700, 20, 1, false],
  [1110, 24, 0.9, false],
];

const PINES = [
  "translate(90 476) scale(1.3)",
  "translate(170 483)",
  "translate(1240 444) scale(1.4)",
  "translate(1330 488)",
  "translate(1392 489) scale(1.2)",
] as const;

/** Sleepers of the track, nearer and wider towards the bottom: [x1, x2, y, width]. */
const SLEEPERS: readonly (readonly [number, number, number, number])[] = [
  [708, 732, 552, 1],
  [700, 740, 566, 1.5],
  [690, 750, 584, 2],
  [676.5, 763.5, 608, 3],
  [658.7, 781.3, 640, 4],
  [634.8, 805.2, 682, 5],
  [604.4, 835.6, 736, 7],
  [564.9, 875.1, 806, 9],
  [517.6, 922.4, 890, 12],
];

/** Plain blocks of the town: [x, width, height]; all stand on y = 600. */
const BLOCKS: readonly (readonly [number, number, number])[] = [
  [40, 34, 70],
  [78, 26, 96],
  [108, 38, 62],
  [196, 30, 84],
  [230, 44, 58],
  [380, 34, 76],
  [418, 28, 94],
  [450, 42, 64],
  [532, 40, 54],
  [880, 40, 60],
  [924, 30, 88],
  [1000, 44, 72],
  [1048, 26, 104],
  [1078, 48, 64],
  [1132, 36, 90],
  [1222, 40, 70],
  [1266, 30, 98],
  [1300, 46, 60],
  [1350, 34, 82],
  [1388, 50, 68],
];

/** Lit windows in a few blocks, picked the same way on every render. */
function windowsOf(x: number, width: number, height: number, seed: number) {
  const windows: { x: number; y: number; twinkles: boolean }[] = [];
  for (let row = 0; row * 9 + 12 < height - 6; row++) {
    for (let col = 0; col * 8 + 9 < width; col++) {
      const hash = (seed * 31 + row * 17 + col * 13) % 11;
      if (hash < 4)
        windows.push({ x: x + 5 + col * 8, y: 600 - height + 8 + row * 9, twinkles: hash === 0 });
    }
  }
  return windows;
}

const COACH = 54;
const GAP = 3;
/** Where each of the nine coaches starts, behind the locomotive. */
const COACH_X = Array.from({ length: 9 }, (_, index) => -(index + 1) * (COACH + GAP));

const LAYER = "absolute inset-0 size-full";

/** 0 at sunrise to 1 at sunset (or sunset to sunrise): a point on an arc over the scene, in %. */
function arcPoint(arc: number) {
  const along = Math.min(Math.max(arc, -0.05), 1.05);
  return {
    left: 8 + along * 84,
    top: 64 - Math.sin(Math.PI * Math.min(Math.max(along, 0), 1)) * 52,
  };
}

function Celestial() {
  const { sky, part } = useDaypart();
  // Just before sunrise and just after sunset the sun is under the hills, lighting the sky.
  const sunArc = sky.sunArc ?? (part === "dawn" ? -0.03 : part === "dusk" ? 1.03 : null);
  const moonArc = sky.nightArc ?? (part === "dawn" ? 0.96 : null);
  const sun = sunArc === null ? null : arcPoint(sunArc);
  const moon = moonArc === null ? null : arcPoint(moonArc);
  const glowX = sun ? sun.left : 50;

  return (
    <div data-fm="celestial" aria-hidden="true" className={`${LAYER} z-[1]`}>
      <div
        className="absolute inset-0 bg-[radial-gradient(ellipse_70%_42%_at_var(--glow-x)_68%,var(--horizon-glow),transparent_72%)]"
        style={{ ["--glow-x" as string]: `${glowX}%` }}
      />
      {sun && (
        <div
          className="absolute -translate-1/2 opacity-(--sun-up)"
          style={{ left: `${sun.left}%`, top: `${sun.top}%` }}
        >
          <div className="absolute top-1/2 left-1/2 size-[clamp(260px,32vw,520px)] -translate-1/2 rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--sun-halo)_45%,transparent),transparent_62%)]" />
          <div className="relative size-[clamp(56px,6.5vw,104px)] rounded-full bg-[radial-gradient(circle_at_42%_40%,var(--sun-core),color-mix(in_srgb,var(--sun-halo)_70%,var(--sun-core))_70%)] shadow-[0_0_80px_20px_color-mix(in_srgb,var(--sun-halo)_55%,transparent)]" />
        </div>
      )}
      {moon && (
        <div
          className="absolute -translate-1/2 opacity-(--moon-up)"
          style={{ left: `${moon.left}%`, top: `${moon.top}%` }}
        >
          <div className="absolute top-1/2 left-1/2 size-[clamp(180px,20vw,340px)] -translate-1/2 rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--moon)_12%,transparent),transparent_65%)]" />
          <div className="relative size-[clamp(40px,4.6vw,68px)] rounded-full bg-(--moon) shadow-[0_0_40px_6px_color-mix(in_srgb,var(--moon)_25%,transparent)]">
            <span className="absolute top-[26%] left-[24%] size-[22%] rounded-full bg-black/10" />
            <span className="absolute top-[56%] left-[58%] size-[15%] rounded-full bg-black/10" />
            <span className="absolute top-[30%] left-[62%] size-[10%] rounded-full bg-black/8" />
          </div>
        </div>
      )}
    </div>
  );
}

/** Kites over the rooftops on sunny afternoons: [left %, top %, size px, colours, delay s]. */
const KITES = [
  {
    left: "11%",
    top: "24%",
    size: 44,
    body: "#f59e0b",
    cross: "#fde68a",
    tail: "#ef4444",
    delay: 0,
  },
  {
    left: "82%",
    top: "15%",
    size: 36,
    body: "#db2777",
    cross: "#fbcfe8",
    tail: "#7c3aed",
    delay: -2.2,
  },
  {
    left: "23%",
    top: "10%",
    size: 28,
    body: "#16a34a",
    cross: "#bbf7d0",
    tail: "#f59e0b",
    delay: -3.9,
  },
] as const;

function Kite({ kite }: { kite: (typeof KITES)[number] }) {
  return (
    <div
      className="absolute origin-[50%_100%] animate-sway"
      style={{ left: kite.left, top: kite.top, width: kite.size, animationDelay: `${kite.delay}s` }}
    >
      <svg aria-hidden="true" viewBox="0 0 40 120" className="h-auto w-full overflow-visible">
        <path d="M20 0 L36 22 L20 48 L4 22 Z" fill={kite.body} />
        <path d="M20 0 V48 M4 22 H36" stroke={kite.cross} strokeWidth="1.5" />
        <path
          d="M20 48 q-6 8 0 14 q6 6 0 12"
          fill="none"
          stroke={kite.tail}
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        {/* The string, down towards a rooftop far below. */}
        <path
          d="M20 48 C 26 140, 60 240, 90 420"
          fill="none"
          className="stroke-(--scene-ink)"
          strokeOpacity="0.35"
          strokeWidth="0.8"
        />
      </svg>
    </div>
  );
}

/** Life in the sky: clouds, kites, birds and the odd shooting star, each as strong as the hour. */
function SkyLife() {
  return (
    <div data-fm="skyLife" aria-hidden="true" className={`${LAYER} z-[1] overflow-hidden`}>
      <div className="absolute inset-x-0 top-[3%] h-[36%] opacity-(--clouds)">
        <div className="cloud-layer top-0 h-full animate-drift-slow" />
      </div>
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMax slice"
        className={`${LAYER} opacity-(--stars)`}
      >
        <g className="fill-(--moon)">
          {STARS.map(([cx, cy, r, twinkles]) => (
            <circle
              key={`${cx}-${cy}`}
              cx={cx}
              cy={cy}
              r={r}
              className={twinkles ? "animate-twinkle" : undefined}
            />
          ))}
        </g>
      </svg>
      <div className="absolute top-[9%] right-[12%] opacity-(--stars)">
        <div className="h-px w-[clamp(80px,12vw,180px)] origin-right animate-shoot bg-[linear-gradient(90deg,transparent,var(--moon))]" />
      </div>
      <div className="absolute inset-0 opacity-(--kites) max-md:hidden">
        {KITES.map((kite) => (
          <Kite key={kite.left} kite={kite} />
        ))}
      </div>
      <div className="absolute top-[20%] left-0 w-[clamp(120px,14vw,200px)] animate-fly opacity-(--birds)">
        <svg aria-hidden="true" viewBox="0 0 120 50" className="h-auto w-full overflow-visible">
          {[
            [0, 18, 0],
            [22, 8, -0.3],
            [26, 30, -0.5],
            [48, 2, -0.2],
            [52, 24, -0.7],
            [78, 14, -0.4],
          ].map(([x, y, delay]) => (
            <g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
              <path
                d="M0 6 Q5 0 10 6 Q15 0 20 6"
                fill="none"
                className="origin-center animate-flap stroke-(--scene-ink) [transform-box:fill-box]"
                strokeOpacity="0.7"
                strokeWidth="1.6"
                strokeLinecap="round"
                style={{ animationDelay: `${delay}s` }}
              />
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}

/** Far hills and the town in the valley, windows lit after dark. */
function Distance() {
  return (
    <svg
      data-fm="ridgeFar"
      aria-hidden="true"
      viewBox="0 0 1440 900"
      preserveAspectRatio="xMidYMax slice"
      className={`${LAYER} z-[2]`}
    >
      <g transform="translate(0 60)">
        <path
          d="M0 470 L90 440 L170 455 L260 405 L340 432 L420 418 L510 452 L600 438 L680 470 L760 462 L840 430 L930 446 L1010 398 L1090 428 L1180 410 L1260 444 L1350 420 L1440 450 L1440 900 L0 900 Z"
          className="fill-(--hill-far)"
        />
        <path
          d="M0 470 L90 440 L170 455 L260 405 L340 432 L420 418 L510 452 L600 438 L680 470 L760 462 L840 430 L930 446 L1010 398 L1090 428 L1180 410 L1260 444 L1350 420 L1440 450"
          fill="none"
          className="stroke-(--hill-far-edge)"
          strokeWidth="1.5"
        />
      </g>

      <g className="fill-(--city)">
        {BLOCKS.map(([x, width, height]) => (
          <rect key={x} x={x} y={600 - height} width={width} height={height} />
        ))}
        {/* A temple's shikhara with its flag. */}
        <path d="M150 600 V548 L156 540 Q170 478 184 540 L190 548 V600 Z" />
        <path d="M170 492 V470 L184 475 L170 480" className="fill-(--primary)" />
        {/* A mosque: dome and two minarets. */}
        <path d="M306 600 V548 H312 A28 26 0 0 1 368 548 H374 V600 Z" />
        <path d="M298 600 V500 L301 492 L304 500 V600 Z M376 600 V500 L379 492 L382 500 V600 Z" />
        <circle cx="340" cy="519" r="3" />
        {/* The station clock tower. */}
        <path d="M498 600 V492 L507 478 L516 492 V600 Z" />
        {/* A water tank on its legs. */}
        <path d="M962 600 L966 552 H970 L974 600 Z M986 600 L990 552 H994 L998 600 Z M958 552 V528 Q980 518 1002 528 V552 Z" />
        {/* A second temple, on the right bank. */}
        <path d="M1176 600 V552 L1181 546 Q1192 494 1203 546 L1208 552 V600 Z" />
      </g>
      <circle cx="507" cy="503" r="5" className="fill-(--window-lit)" opacity="0.8" />
      <g className="fill-(--window-lit) opacity-(--windows)">
        {BLOCKS.flatMap(([x, width, height], seed) =>
          windowsOf(x, width, height, seed).map((w) => (
            <rect
              key={`${w.x}-${w.y}`}
              x={w.x}
              y={w.y}
              width="3"
              height="4"
              className={w.twinkles ? "animate-twinkle" : undefined}
            />
          )),
        )}
      </g>
    </svg>
  );
}

/** A coach, side on: body, a stripe, windows and bogies. */
function Coach({ x }: { x: number }) {
  return (
    <g transform={`translate(${x} 0)`}>
      <rect x="0" y="547" width={COACH} height="14" rx="2.5" className="fill-(--coach)" />
      <rect x="0" y="555.5" width={COACH} height="1.6" className="fill-(--coach-stripe)" />
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <rect
          key={index}
          x={7 + index * 7.4}
          y="549.6"
          width="4.6"
          height="3.8"
          rx="0.6"
          className="fill-(--coach-window)"
        />
      ))}
      <rect x="1.6" y="549" width="2.6" height="10" className="fill-(--loco)" opacity="0.7" />
      <rect
        x={COACH - 4.2}
        y="549"
        width="2.6"
        height="10"
        className="fill-(--loco)"
        opacity="0.7"
      />
      {[7, 13, 41, 47].map((cx) => (
        <circle key={cx} cx={cx} cy="562" r="2" className="fill-(--viaduct)" />
      ))}
    </g>
  );
}

/** The viaduct, its overhead wire, and a train crossing it all day and night. */
function Viaduct() {
  return (
    <svg
      data-fm="viaduct"
      aria-hidden="true"
      viewBox="0 0 1440 900"
      preserveAspectRatio="xMidYMax slice"
      className={`${LAYER} z-[2]`}
    >
      <g className="fill-(--viaduct)">
        {Array.from({ length: 17 }, (_, index) => -20 + index * 90).map((x) => (
          <path
            key={x}
            d={`M${x} 570 H${x + 90} V690 H${x + 76} V618 A31 31 0 0 0 ${x + 14} 618 V690 H${x} Z`}
          />
        ))}
        <rect x="-20" y="562" width="1500" height="9" />
      </g>
      <g className="stroke-(--viaduct)" strokeWidth="1.6" fill="none">
        <path d="M-20 533 H1480" strokeWidth="0.9" />
        {Array.from({ length: 9 }, (_, index) => 25 + index * 180).map((x) => (
          <path key={x} d={`M${x} 562 V528 H${x + 12}`} />
        ))}
      </g>

      <g className="animate-train">
        {COACH_X.map((x) => (
          <Coach key={x} x={x} />
        ))}
        {/* The locomotive, nose to the right, pantograph up to the wire. */}
        <path d="M0 546 H54 Q62 546 66 553 L67 561 H0 Z" className="fill-(--loco)" />
        <rect x="0" y="555" width="66" height="2" className="fill-(--coach-stripe)" />
        <path d="M55 548.5 H60 L63.5 553 H55 Z" className="fill-(--coach-window)" />
        <path
          d="M18 546 L26 536 L34 546 M21 533.6 H31"
          fill="none"
          className="stroke-(--loco)"
          strokeWidth="1.3"
        />
        {[8, 18, 46, 56].map((cx) => (
          <circle key={cx} cx={cx} cy="562" r="2.4" className="fill-(--viaduct)" />
        ))}
        <g className="opacity-[max(var(--lamp),var(--fog-push,0))]">
          <circle cx="67" cy="556" r="16" fill="#F4B740" fillOpacity="0.16" />
          <circle cx="67" cy="556" r="6" fill="#F4B740" fillOpacity="0.4" />
        </g>
        <circle cx="66.6" cy="556" r="1.7" fill="#FFF6DD" />
      </g>
    </svg>
  );
}

/** The near bank: pines, catenary masts and wires, the station board and a signal by the line. */
function NearBank() {
  return (
    <svg
      data-fm="ridgeNear"
      aria-hidden="true"
      viewBox="0 0 1440 900"
      preserveAspectRatio="xMidYMax slice"
      className={`${LAYER} z-[4]`}
    >
      <defs>
        <path
          id="fm-pine"
          d="M0 0 L-12 26 L-6 26 L-16 48 L-8 48 L-20 72 L20 72 L8 48 L16 48 L6 26 L12 26 Z"
        />
      </defs>
      <g transform="translate(0 60)">
        <path
          d="M0 600 C 180 520, 360 560, 560 545 L 700 542 L 740 542 L 880 548 C 1080 560, 1260 515, 1440 590 L1440 900 L0 900 Z"
          className="fill-(--hill-near)"
        />
        <g className="fill-(--pine) stroke-(--pine-edge)" strokeWidth="1">
          {PINES.map((transform) => (
            <use key={transform} href="#fm-pine" transform={transform} />
          ))}
        </g>

        {/* The station's name board, in the yellow of Indian station boards. */}
        <g className="[filter:brightness(var(--board-light))]">
          <rect x="210" y="490" width="4" height="58" className="fill-(--mast)" />
          <rect x="298" y="490" width="4" height="58" className="fill-(--mast)" />
          <rect
            x="196"
            y="452"
            width="120"
            height="42"
            rx="3"
            fill="#F5C518"
            stroke="#1D1D1B"
            strokeWidth="2.5"
          />
          <text x="256" y="469" textAnchor="middle" fontSize="11" fontWeight="700" fill="#1D1D1B">
            फ़ॉग मोड
          </text>
          <text
            x="256"
            y="487"
            textAnchor="middle"
            fontSize="14"
            fontWeight="800"
            letterSpacing="1.5"
            fill="#1D1D1B"
            fontFamily="Inter Variable, Inter, system-ui, sans-serif"
          >
            FOG MODE
          </text>
        </g>

        {/* Catenary masts on both sides of the line, and the wires they hold. On a phone the two
            nearest pairs would cross the headline, so only the far pair is drawn there. */}
        <g className="stroke-(--mast)" fill="none" strokeLinecap="round">
          <path strokeWidth="3" d="M636 600 V468 M636 474 H684 M804 600 V468 M804 474 H756" />
          <path strokeWidth="1.2" d="M684 474 L716 540 M756 474 L724 540" />
          <g className="max-md:hidden">
            <path
              strokeWidth="3"
              d="M538.8 680 V395 M538.8 405 H642 M393 800 V287 M393 302 H580 M901.2 680 V395 M901.2 405 H798 M1046.7 800 V287 M1046.7 302 H860"
            />
            <path strokeWidth="1.2" d="M580 302 L642 405 L684 474 M860 302 L798 405 L756 474" />
          </g>
        </g>

        {/* A colour-light signal showing green. */}
        <rect x="1000" y="474" width="4" height="78" className="fill-(--mast)" />
        <rect x="993" y="440" width="18" height="40" rx="4" fill="#12171E" />
        <circle cx="1002" cy="449" r="3.6" fill="#4A1D1D" />
        <circle cx="1002" cy="460" r="3.6" fill="#4A3D12" />
        <circle
          cx="1002"
          cy="471"
          r="13"
          fill="#3DDC84"
          fillOpacity="0.22"
          className="animate-signal"
        />
        <circle cx="1002" cy="471" r="3.8" fill="#3DDC84" />

        <g className="stroke-(--sleeper)" strokeLinecap="round">
          {SLEEPERS.map(([x1, x2, y, width]) => (
            <line key={y} x1={x1} y1={y} x2={x2} y2={y} strokeWidth={width} />
          ))}
        </g>
        <g className="stroke-(--rail)" strokeLinecap="round" strokeWidth="3">
          <line x1="716" y1="540" x2="560" y2="900" />
          <line x1="724" y1="540" x2="880" y2="900" />
        </g>
      </g>
    </svg>
  );
}

/** The oncoming train's headlamp and its beam on the track; brightest at night. */
function Headlamp() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 1440 900"
      preserveAspectRatio="xMidYMax slice"
      className={`${LAYER} z-[5] opacity-[max(var(--lamp),var(--fog-push,0))]`}
    >
      <defs>
        <linearGradient id="fm-beam" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#F4B740" stopOpacity="0.5" />
          <stop offset="1" stopColor="#F4B740" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon
        data-fm="beam"
        points="716,600 724,600 980,960 460,960"
        fill="url(#fm-beam)"
        opacity="0.45"
      />
      <g data-fm="lamp">
        <circle cx="720" cy="596" r="180" fill="#F4B740" fillOpacity="0.035" />
        <circle cx="720" cy="596" r="90" fill="#F4B740" fillOpacity="0.07" />
        <circle cx="720" cy="596" r="34" fill="#F4B740" fillOpacity="0.2" />
        <circle cx="720" cy="596" r="12" fill="#F4B740" fillOpacity="0.6" />
        <circle cx="720" cy="596" r="3.4" fill="#FFF6DD" />
      </g>
    </svg>
  );
}

export function HeroSection() {
  const { part } = useDaypart();
  const look = LOOKS[part];
  const Icon = DAYPART_ICONS[part];

  return (
    // The hero slides up under the translucent header.
    <div className="-mt-(--header-h)">
      <section
        data-fm="hero"
        aria-labelledby="hero-title"
        className="relative h-svh min-h-[560px] overflow-hidden"
      >
        {/* The sky is a layer, not the section's background, so the scroll scene can hide it
            with the rest of the scenery without ever writing a colour inline. */}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-[linear-gradient(180deg,var(--sky-1)_0%,var(--sky-2)_48%,var(--sky-3)_66%,var(--sky-4)_100%)]"
        />
        <Celestial />
        <SkyLife />
        <Distance />
        <Viaduct />

        <div
          aria-hidden="true"
          className="absolute inset-0 z-[3] opacity-[max(var(--fog-strength),var(--fog-push,0))]"
        >
          <div data-fm="fogBack" className="absolute inset-x-0 bottom-[20%] h-[40%]">
            <div className="fog-layer top-0 h-full animate-drift-slow" />
          </div>
        </div>

        <NearBank />
        <Headlamp />

        <div
          data-fm="heroCopy"
          className="absolute inset-x-0 top-0 z-[6] flex flex-col items-center gap-[18px] px-6 pt-[clamp(96px,14vh,148px)] text-center"
        >
          <p className="inline-flex max-w-full items-center gap-2 rounded-full border border-(--scene-ink)/15 bg-background/65 px-3.5 py-1.5 text-xs font-medium text-(--scene-ink) backdrop-blur-md sm:text-[13px]">
            <Icon aria-hidden="true" className="size-4 shrink-0 text-primary" />
            <span className="font-semibold">{look.label}</span>
            <span aria-hidden="true" className="opacity-50">
              ·
            </span>
            <span className="truncate text-(--scene-ink-soft)">{look.mood}</span>
          </p>
          <h1
            id="hero-title"
            className="font-display text-[clamp(72px,15vw,232px)] leading-[0.84] font-black tracking-[0.01em] text-(--scene-ink) [text-shadow:0_0_60px_var(--scene-glow)]"
          >
            FOG MODE
          </h1>
          <p className="max-w-[640px] text-[clamp(16px,1.5vw,20px)] leading-[1.55] text-balance text-(--scene-ink-soft) [text-shadow:0_0_24px_var(--scene-glow)]">
            Two, three or four trains, a night of fog. Fog Mode watches every change and tells you
            early when a connection is at risk, with the next trains you could take instead.
          </p>
          <div className="mt-1.5 flex flex-wrap justify-center gap-3">
            <Button
              asChild
              size="lg"
              className="h-auto rounded-full px-[26px] py-[15px] text-base font-semibold shadow-[0_0_40px_var(--headlamp-glow)]"
            >
              <Link to="/start">Check my connection</Link>
            </Button>
            <Button
              asChild
              variant="outline"
              size="lg"
              className="h-auto rounded-full border-(--scene-ink)/30 bg-background/40 px-6 py-3.5 text-base font-medium text-(--scene-ink) backdrop-blur-sm hover:border-primary/60 hover:bg-background/70 hover:text-primary"
            >
              <Link to="/#night">See an example night</Link>
            </Button>
          </div>
        </div>

        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[7] opacity-[max(var(--fog-strength),var(--fog-push,0))]"
        >
          <div data-fm="fogFront" className="absolute inset-x-0 -bottom-[6%] h-[44%]">
            <div className="fog-layer top-0 h-full animate-drift" />
          </div>
        </div>

        <div
          data-fm="cue"
          aria-hidden="true"
          className="absolute inset-x-0 bottom-7 z-[8] flex flex-col items-center gap-2.5"
        >
          <span className="font-mono text-xs tracking-[0.2em] text-(--scene-ink-soft) uppercase">
            Scroll into the fog
          </span>
          <span className="block h-11 w-px animate-scroll-cue bg-(--scene-ink-soft)" />
        </div>

        <div
          data-fm="whiteout"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[9] bg-(--whiteout) opacity-0"
        />
        <div
          data-fm="blackout"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[9] bg-background opacity-0"
        />
      </section>
    </div>
  );
}
