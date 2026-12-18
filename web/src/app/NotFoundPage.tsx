import { Link } from "react-router";

export function NotFoundPage() {
  return (
    <section className="space-y-3">
      <h1 className="text-2xl font-bold">Page not found</h1>
      <p>
        <Link to="/" className="text-brand underline">
          Plan a trip
        </Link>
      </p>
    </section>
  );
}
