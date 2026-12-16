import { Link } from "@tanstack/react-router";
import { FileUp, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { isUnavailable, ServerUnavailable } from "@/components/server-status";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** A centred "nothing here" panel: icon, title, one line, an optional action. */
export function EmptyState({
  icon: Icon = FileUp,
  title,
  children,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center",
        className,
      )}
    >
      <span className="bg-muted grid size-10 place-items-center rounded-full">
        <Icon className="text-muted-foreground size-5" />
      </span>
      <h2 className="font-semibold">{title}</h2>
      {children ? <p className="text-muted-foreground max-w-sm text-sm">{children}</p> : null}
      {action}
    </div>
  );
}

const ImportButton = () => (
  <Button asChild>
    <Link to="/imports">
      <FileUp /> Import files
    </Link>
  </Button>
);

export function NoData() {
  return (
    <Card className="p-5">
      <EmptyState title="No data yet" action={<ImportButton />}>
        Import a file (your Efergy exports or Hydro One's Green Button download) to see usage, costs
        and data health.
      </EmptyState>
    </Card>
  );
}

/** A chart's empty state, at the chart's height so the card doesn't jump. */
export function ChartEmpty({ height = 320 }: { height?: number }) {
  return (
    <div className="grid place-items-center" style={{ minHeight: height }}>
      <EmptyState
        title="No data yet — import a file"
        action={<ImportButton />}
        className="border-0"
      >
        There's nothing measured to draw here yet.
      </EmptyState>
    </div>
  );
}

/** A chart's loading state: a skeleton at the chart's height. */
export function ChartSkeleton({ height = 320 }: { height?: number }) {
  return (
    <div role="status" aria-label="Loading chart" style={{ height }}>
      <Skeleton className="size-full" />
    </div>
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

/** A page's loading state: its title, then skeleton cards in the usual layout. */
export function PageSkeleton({ title, kpis = 0 }: { title: string; kpis?: number }) {
  return (
    <div role="status" aria-label={`Loading ${title}`}>
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      </div>
      {kpis ? (
        <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: kpis }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
            <Card key={i} className="gap-3 px-5 py-4">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-8 w-1/2" />
            </Card>
          ))}
        </div>
      ) : null}
      <Card className="gap-4 px-5">
        <Skeleton className="h-5 w-1/3" />
        <ChartSkeleton height={280} />
      </Card>
    </div>
  );
}
