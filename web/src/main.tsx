import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { router } from "./app/router";
import { skyAt } from "./lib/daypart";
import { applyDaypart } from "./lib/daypart-context";
import "@fontsource-variable/inter";
import "@fontsource-variable/big-shoulders";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
// Sonner also injects these styles at runtime, which the site's CSP (style-src 'self') blocks.
import "sonner/dist/styles.css";
import "./styles/index.css";

// Dress the page for the time of day before anything is drawn.
applyDaypart(skyAt(new Date()).part);

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
