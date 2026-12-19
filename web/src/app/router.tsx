import { createBrowserRouter } from "react-router";
import { AuthPage } from "../pages/auth/AuthPage";
import { HomePage } from "../pages/home/HomePage";
import { TripEntryPage } from "../pages/trip-entry/TripEntryPage";
import { VerdictPage } from "../pages/verdict/VerdictPage";
import { Layout } from "./Layout";
import { NotFoundPage } from "./NotFoundPage";

/** The web host serves /index.html for these paths (see infra/terraform/modules/web). */
export const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: "/", element: <HomePage /> },
      { path: "/start", element: <TripEntryPage mode="auto" /> },
      { path: "/guest", element: <TripEntryPage mode="guest" /> },
      { path: "/auth", element: <AuthPage initialTab="login" /> },
      { path: "/login", element: <AuthPage initialTab="login" /> },
      { path: "/signup", element: <AuthPage initialTab="signup" /> },
      { path: "/trips/:tripId", element: <VerdictPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);
