import { useEffect, useState } from "react";
import { Link, Outlet } from "react-router";

type Theme = "light" | "dark";

function initialTheme(): Theme {
  if (typeof window === "undefined") return "light";
  const saved = window.localStorage.getItem("fogmode-theme");
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function Layout() {
  const [theme, setTheme] = useState<Theme>(initialTheme);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(theme);
    window.localStorage.setItem("fogmode-theme", theme);
  }, [theme]);

  return (
    <div className="mx-auto grid min-h-screen max-w-2xl grid-rows-[auto_1fr_auto] px-4">
      <header className="flex flex-wrap items-center justify-between gap-3 py-5">
        <div className="flex flex-wrap items-baseline gap-3">
          <Link to="/" className="text-xl font-bold text-ink">
            Fog Mode
          </Link>
          <span className="text-sm text-muted">Will you make your second train?</span>
        </div>
        <button
          type="button"
          onClick={() => setTheme((current) => (current === "dark" ? "light" : "dark"))}
          className="rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink hover:border-brand"
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
        >
          {theme === "dark" ? "Light mode" : "Dark mode"}
        </button>
      </header>
      <main className="pb-4">
        <Outlet />
      </main>
      <footer className="py-6 text-sm text-muted">
        Live train data from RailRadar, an independent service not affiliated with Indian Railways.
        Demo replays and unmeasured station profiles use recorded or simulated assumptions.
      </footer>
    </div>
  );
}
