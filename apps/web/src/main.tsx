import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { queryClient } from "./lib/queries";
import { installTelemetry, trackNavigation } from "./lib/telemetry";
import { router } from "./router";
import "./styles.css";

// LOG-2: browser events for the Logs page (no typed values, no query values, no fragments).
installTelemetry(() =>
  fetch("/api/health")
    .then((r) => r.json() as Promise<{ version?: string }>)
    .then((j) => j.version ?? null)
    .catch(() => null),
);
router.subscribe("onResolved", (e) => trackNavigation(e.fromLocation?.href, e.toLocation.href));

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
