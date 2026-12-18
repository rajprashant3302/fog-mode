import { Link, Outlet } from "react-router";

export function Layout() {
  return (
    <div className="mx-auto grid min-h-screen max-w-2xl grid-rows-[auto_1fr_auto] px-4">
      <header className="flex flex-wrap items-baseline gap-3 py-5">
        <Link to="/" className="text-xl font-bold text-ink">
          Fog Mode
        </Link>
        <span className="text-sm text-muted">Will you make your second train?</span>
      </header>
      <main>
        <Outlet />
      </main>
      <footer className="py-6 text-sm text-muted">
        Live train data from RailRadar, an independent service not affiliated with Indian Railways.
      </footer>
    </div>
  );
}
