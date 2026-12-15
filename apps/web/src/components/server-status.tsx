/**
 * Shown instead of a raw error when the API can't be reached (network error, 502/503/504):
 * polls /api/health and, once it answers, refetches everything that failed.
 */
import { useRouter } from "@tanstack/react-router";
import { RefreshCw, ServerCrash } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ApiError } from "@/lib/api";
import { queryClient } from "@/lib/queries";

export const isUnavailable = (e: unknown) => e instanceof ApiError && e.unavailable;

const POLL_MS = 3000;

export function ServerUnavailable() {
  const router = useRouter();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetch("/api/health", { cache: "no-store" });
        if (r.ok && !stop) {
          await queryClient.invalidateQueries();
          await router.invalidate();
          return;
        }
      } catch {
        // still down
      }
      if (!stop) setTries((n) => n + 1);
    };
    const id = setInterval(tick, POLL_MS);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [router]);
  return (
    <div className="mx-auto max-w-lg px-4 py-16" data-testid="server-unavailable">
      <Card>
        <CardContent className="flex flex-col items-start gap-3">
          <ServerCrash className="text-muted-foreground size-6" />
          <h1 className="text-lg font-semibold">Server unavailable, retrying…</h1>
          <p className="text-muted-foreground text-sm" role="status" aria-live="polite">
            Coach Potato's server isn't answering (it may be restarting or updating). This page
            reconnects by itself
            {tries ? `; checked ${tries} time${tries === 1 ? "" : "s"} so far` : ""}.
          </p>
          <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
            <RefreshCw /> Reload now
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
