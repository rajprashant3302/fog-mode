/**
 * The time of day the site dresses for, from where the sun is for the visitor: eight parts, from
 * the blue hour before sunrise to the small hours. Sunrise and sunset come from the date (NOAA's
 * solar equations), so winter mornings stay dark longer, as they do on the line.
 *
 * Nothing is asked of the browser: the place is New Delhi for Indian time, or else a point on the
 * time zone's own meridian. Pure functions; the React side is in daypart-context.tsx.
 */

/** In the order they come in a day. */
export const DAYPARTS = [
  "dawn",
  "morning",
  "midday",
  "afternoon",
  "goldenHour",
  "dusk",
  "night",
  "lateNight",
] as const;
export type Daypart = (typeof DAYPARTS)[number];

export interface DaypartLook {
  label: string;
  /** Finishes "Your journey …": "this morning", "tonight". */
  when: string;
  /** Dark palettes keep shadcn's dark: variants on. */
  dark: boolean;
  /** One line for the home page, about fog at this hour. */
  mood: string;
  /** The page background, for the browser's theme-color. Keep in step with index.css. */
  themeColor: string;
}

export const LOOKS: Record<Daypart, DaypartLook> = {
  dawn: {
    label: "Early morning",
    when: "this morning",
    dark: true,
    mood: "Winter fog is usually at its thickest now",
    themeColor: "#131a33",
  },
  morning: {
    label: "Morning",
    when: "this morning",
    dark: false,
    mood: "Fog often lingers until late morning",
    themeColor: "#eef3f7",
  },
  midday: {
    label: "Midday",
    when: "today",
    dark: false,
    mood: "A clear hour to plan tonight's changes",
    themeColor: "#f5f8fc",
  },
  afternoon: {
    label: "Afternoon",
    when: "this afternoon",
    dark: false,
    mood: "Fog tends to return after dark",
    themeColor: "#faf5ec",
  },
  goldenHour: {
    label: "Golden hour",
    when: "this evening",
    dark: false,
    mood: "Sunset comes early in fog season",
    themeColor: "#fdf0e4",
  },
  dusk: {
    label: "Dusk",
    when: "this evening",
    dark: true,
    mood: "Fog settles as the plains cool",
    themeColor: "#120f24",
  },
  night: {
    label: "Night",
    when: "tonight",
    dark: true,
    mood: "Fog rolls in through the night",
    themeColor: "#08101c",
  },
  lateNight: {
    label: "Late night",
    when: "tonight",
    dark: true,
    mood: "Fog builds through the small hours",
    themeColor: "#05080f",
  },
};

export interface Place {
  /** Degrees north. */
  lat: number;
  /** Degrees east. */
  lng: number;
}

const NEW_DELHI: Place = { lat: 28.61, lng: 77.21 };
const IST_OFFSET = -330;

/** New Delhi on Indian time; elsewhere, the time zone's meridian at a mid-northern latitude. */
export function placeFor(date: Date): Place {
  const offset = date.getTimezoneOffset();
  if (offset === IST_OFFSET) return NEW_DELHI;
  return { lat: 30, lng: -offset / 4 };
}

/** Sunrise, solar noon and sunset, in minutes after local midnight. */
export interface SunDay {
  sunrise: number;
  noon: number;
  sunset: number;
}

const RAD = Math.PI / 180;

/** NOAA's approximate solar equations; within a few minutes. Null where the sun doesn't set or rise. */
export function sunDay(date: Date, place: Place = placeFor(date)): SunDay | null {
  const start = new Date(date.getFullYear(), 0, 1);
  const dayOfYear = Math.floor((date.getTime() - start.getTime()) / 86_400_000) + 1;
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  const lat = place.lat * RAD;
  const cosHourAngle =
    Math.cos(90.833 * RAD) / (Math.cos(lat) * Math.cos(decl)) - Math.tan(lat) * Math.tan(decl);
  if (cosHourAngle < -1 || cosHourAngle > 1) return null;
  const hourAngle = Math.acos(cosHourAngle) / RAD;
  // UTC minutes to local: getTimezoneOffset is UTC minus local.
  const local = -date.getTimezoneOffset();
  const noon = 720 - 4 * place.lng - eqTime + local;
  return {
    sunrise: noon - 4 * hourAngle,
    noon,
    sunset: noon + 4 * hourAngle,
  };
}

/** When each part starts today, in minutes after midnight, in day order. */
export function partStarts(sun: SunDay): Record<Daypart, number> {
  const starts = {
    dawn: sun.sunrise - 70,
    morning: sun.sunrise + 40,
    midday: sun.noon - 90,
    afternoon: sun.noon + 90,
    goldenHour: sun.sunset - 75,
    dusk: sun.sunset + 10,
    night: sun.sunset + 60,
    lateNight: 23.5 * 60,
  };
  // Short winter days at high latitudes could cross the edges over; keep them in order.
  let previous = Number.NEGATIVE_INFINITY;
  for (const part of DAYPARTS) {
    starts[part] = Math.max(starts[part], previous);
    previous = starts[part];
  }
  return starts;
}

/** When the sun is never up or never down: plain clock hours. */
const FALLBACK_STARTS: Record<Daypart, number> = {
  dawn: 5 * 60,
  morning: 7 * 60,
  midday: 11 * 60,
  afternoon: 14 * 60,
  goldenHour: 16.5 * 60,
  dusk: 18 * 60,
  night: 19 * 60,
  lateNight: 23.5 * 60,
};

export interface Sky {
  part: Daypart;
  sun: SunDay | null;
  starts: Record<Daypart, number>;
  /** 0 at sunrise to 1 at sunset; null while the sun is down. */
  sunArc: number | null;
  /** 0 at sunset to 1 at the next sunrise; null while the sun is up. */
  nightArc: number | null;
}

export function minutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
}

export function skyAt(date: Date, place: Place = placeFor(date)): Sky {
  const sun = sunDay(date, place);
  const starts = sun ? partStarts(sun) : FALLBACK_STARTS;
  const now = minutesOfDay(date);

  // Before dawn is still last night's late hours.
  let part: Daypart = "lateNight";
  for (const candidate of DAYPARTS) {
    if (now >= starts[candidate]) part = candidate;
  }

  let sunArc: number | null = null;
  let nightArc: number | null = null;
  if (sun) {
    const dayLength = sun.sunset - sun.sunrise;
    if (now >= sun.sunrise && now <= sun.sunset) {
      sunArc = (now - sun.sunrise) / dayLength;
    } else {
      const nightLength = 1440 - dayLength;
      const sinceSunset = now > sun.sunset ? now - sun.sunset : now + 1440 - sun.sunset;
      nightArc = Math.min(1, sinceSunset / nightLength);
    }
  }
  return { part, sun, starts, sunArc, nightArc };
}
