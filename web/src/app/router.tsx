import { createBrowserRouter } from "react-router";
import { TripEntryPage } from "../pages/trip-entry/TripEntryPage";
import { VerdictPage } from "../pages/verdict/VerdictPage";
import { Layout } from "./Layout";
import { NotFoundPage } from "./NotFoundPage";

/** Amplify needs a rewrite of unknown paths to /index.html for these routes: see docs/runbook.md. */
export const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: "/", element: <TripEntryPage /> },
      { path: "/trips/:tripId", element: <VerdictPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);
