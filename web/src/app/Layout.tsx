import { useEffect, useRef } from "react";
import { Outlet, useLocation } from "react-router";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider } from "@/lib/auth-context";
import { LOOKS } from "@/lib/daypart";
import { DaypartProvider, useDaypart } from "@/lib/daypart-context";
import { prefersReducedMotion, scrollToHash } from "@/lib/scroll";
import { SiteFooter } from "./SiteFooter";
import { SiteHeader } from "./SiteHeader";

/**
 * Scrolls to the section a hash names (/#how), also when arriving from another page, and to the
 * top when moving to a new page. Pages set their own widths; the shell adds none.
 */
function useScrollOnNavigate() {
  const { pathname, hash, key } = useLocation();
  const previousPath = useRef<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: key makes a repeat click on the same link scroll again.
  useEffect(() => {
    const firstVisit = previousPath.current === null;
    const samePage = previousPath.current === pathname;
    previousPath.current = pathname;

    if (hash) {
      // Wait a frame so a newly rendered page, and its pinned scenes, have laid out. A hash that
      // names no section (a trip's #key=) is not a place on the page: start at the top.
      const frame = requestAnimationFrame(() => {
        if (!scrollToHash(hash, samePage ? "smooth" : "auto") && !firstVisit) {
          window.scrollTo({ top: 0 });
        }
      });
      return () => cancelAnimationFrame(frame);
    }
    if (firstVisit) return;
    window.scrollTo({ top: 0, behavior: samePage && !prefersReducedMotion() ? "smooth" : "auto" });
  }, [pathname, hash, key]);
}

/**
 * The sky's colours, faint behind every page but home (whose hero is the whole sky), so each page
 * shows the time of day too. Decorative only.
 */
function SkyBackdrop() {
  const { pathname } = useLocation();
  if (pathname === "/") return null;
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <div className="absolute inset-x-0 top-0 h-[70vh] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--sky-1)_38%,transparent),color-mix(in_srgb,var(--sky-2)_22%,transparent)_45%,transparent)]" />
      <div className="absolute -top-[30vh] left-1/2 size-[90vh] -translate-x-1/2 rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--horizon-glow)_60%,transparent),transparent_62%)] opacity-70" />
    </div>
  );
}

function Toasts() {
  const { part } = useDaypart();
  return <Toaster position="top-center" theme={LOOKS[part].dark ? "dark" : "light"} />;
}

export function Layout() {
  return (
    <AuthProvider>
      <DaypartProvider>
        <Shell />
      </DaypartProvider>
    </AuthProvider>
  );
}

function Shell() {
  useScrollOnNavigate();

  return (
    <TooltipProvider>
      <SkyBackdrop />
      {/* A button, not a #main link: on a trip page the URL's hash holds the owner key. */}
      <button
        type="button"
        onClick={() => document.getElementById("main")?.focus()}
        className="sr-only z-50 rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </button>
      <div className="flex min-h-svh flex-col">
        <SiteHeader />
        <main id="main" tabIndex={-1} className="flex-1 outline-none">
          <Outlet />
        </main>
        <SiteFooter />
      </div>
      <Toasts />
    </TooltipProvider>
  );
}
