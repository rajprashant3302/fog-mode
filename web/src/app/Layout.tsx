import { Link, Outlet } from "react-router";

export function Layout() {
  return (
    <div className="shell">
      <header className="shell__header">
        <Link to="/" className="shell__brand">
          Fog Mode
        </Link>
        <span className="shell__tagline">Will you make your second train?</span>
      </header>
      <main className="shell__main">
        <Outlet />
      </main>
      <footer className="shell__footer">
        Live train data from RailRadar, an independent service not affiliated with Indian Railways.
      </footer>
    </div>
  );
}
