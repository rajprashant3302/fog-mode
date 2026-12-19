import { Link } from "react-router";
import { Button } from "@/components/ui/button";

export function NotFoundPage() {
  return (
    <section
      aria-labelledby="not-found-title"
      className="relative isolate overflow-hidden px-[clamp(20px,6vw,96px)] py-[clamp(96px,18vh,180px)]"
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute inset-x-0 top-1/4 h-3/4 opacity-90">
          <div className="fog-layer top-0 h-full animate-drift-slow" />
        </div>
        <div className="absolute top-[38%] left-1/2 size-[min(70vw,520px)] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--primary)_16%,transparent),transparent_65%)]" />
      </div>
      <div className="mx-auto flex max-w-[720px] flex-col items-center gap-6 text-center">
        <p className="eyebrow text-primary">Error 404 · Signal lost</p>
        <h1
          id="not-found-title"
          className="font-display text-[clamp(56px,10vw,120px)] leading-[0.88] font-black tracking-[0.01em] text-foreground"
        >
          Page not found
        </h1>
        <p className="max-w-md text-lg text-muted-foreground">
          This line runs into thick fog. The page you were looking for is not here, but your
          connection can still be.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Button asChild size="lg" className="h-12 rounded-full px-6 text-base font-semibold">
            <Link to="/start">Check my connection</Link>
          </Button>
          <Button asChild variant="outline" size="lg" className="h-12 rounded-full px-6 text-base">
            <Link to="/">Back to home</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
