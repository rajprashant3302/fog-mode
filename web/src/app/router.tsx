import { createBrowserRouter } from "react-router";
import { TripEntryPage } from "../pages/trip-entry/TripEntryPage";
import { VerdictPage } from "../pages/verdict/VerdictPage";
import { Layout } from "./Layout";
import { NotFoundPage } from "./NotFoundPage";

/** CloudFront serves /index.html for these paths (infra/terraform/modules/web/spa-routes.js). */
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
