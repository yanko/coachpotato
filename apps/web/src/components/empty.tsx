import { Link } from "@tanstack/react-router";
import { Upload } from "lucide-react";
import { isUnavailable, ServerUnavailable } from "@/components/server-status";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

export function NoData() {
  return (
    <Card>
      <CardContent className="flex flex-col items-start gap-3">
        <h2 className="font-semibold">No data yet</h2>
        <p className="text-muted-foreground text-sm">
          Import your Efergy exports to see usage, costs and data health.
        </p>
        <Button asChild>
          <Link to="/imports">
            <Upload /> Import files
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <p className="text-muted-foreground py-8 text-sm" role="status">
      {label}
    </p>
  );
}

export function LoadError({ error }: { error: Error }) {
  if (isUnavailable(error)) return <ServerUnavailable />;
  return (
    <p className="text-destructive py-8 text-sm" role="alert">
      Couldn't load this page: {error.message}
    </p>
  );
}
