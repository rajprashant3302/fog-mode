import { cn } from "@/lib/utils";

/** The amber headlamp that stands for Fog Mode: a soft halo, a lamp and a hot white centre. */
export function HeadlampDot({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 22 22" aria-hidden="true" className={cn("size-[22px] shrink-0", className)}>
      <circle cx="11" cy="11" r="10" className="fill-primary" fillOpacity="0.18" />
      <circle cx="11" cy="11" r="5" className="fill-primary" />
      <circle cx="11" cy="11" r="2" fill="#FFF6DD" />
    </svg>
  );
}

/** "FOG MODE" in the display face, with the headlamp in front. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2.5 font-display text-2xl leading-none font-extrabold tracking-[0.06em] text-foreground md:text-[26px]",
        className,
      )}
    >
      <HeadlampDot />
      FOG MODE
    </span>
  );
}
