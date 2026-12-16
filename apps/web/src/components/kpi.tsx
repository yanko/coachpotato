import { Info, Minus, TrendingDown, TrendingUp } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardAction, CardDescription, CardFooter, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Hint } from "@/components/ui/tooltip";
import { fmtPct } from "@/lib/format";
import type { Term } from "@/lib/glossary";
import { InfoTip } from "./info-tip";

/** "+4.2 %" / "−3.0 %" with an arrow. Use isn't good or bad, so it stays neutral (no status colour). */
export function DeltaBadge({ change }: { change: number }) {
  const Icon = change > 0.0005 ? TrendingUp : change < -0.0005 ? TrendingDown : Minus;
  const sign = change > 0.0005 ? "+" : change < -0.0005 ? "−" : "±";
  return (
    <Badge variant="outline" className="gap-1 tabular-nums" data-testid="kpi-delta">
      <Icon className="size-3" />
      {sign}
      {fmtPct(Math.abs(change))}
    </Badge>
  );
}

/**
 * A stat tile in the shadcn dashboard "section card" style: a short label with its ⓘ, a big
 * number, an optional badge and one or two short lines. Explanations live in the glossary.
 * `flag` adds the small "incomplete/estimated" badge with its reason (§9).
 */
export function Kpi({
  label,
  term,
  value,
  sub,
  flag,
  badge,
  footer,
}: {
  label: string;
  /** The glossary entry behind the ⓘ (required: every metric explains itself). */
  term: Term;
  value: ReactNode;
  sub?: ReactNode;
  flag?: { text: string; why: string };
  /** Top-right badge when there's no flag. */
  badge?: ReactNode;
  /** An extra line under `sub`, such as a recent change. */
  footer?: ReactNode;
}) {
  return (
    <Card
      data-slot="kpi"
      className="@container/card from-primary/[0.03] to-card dark:to-card gap-3 bg-gradient-to-t py-4 dark:from-white/[0.02]"
    >
      <CardHeader className="flex-nowrap items-start">
        <CardDescription className="flex min-w-0 items-center gap-1">
          <span>{label}</span>
          <InfoTip term={term} />
        </CardDescription>
        {flag ? (
          <CardAction>
            <Hint content={flag.why}>
              <button type="button" className="cursor-help">
                <Badge variant="warning">
                  <Info />
                  {flag.text}
                </Badge>
              </button>
            </Hint>
          </CardAction>
        ) : badge ? (
          <CardAction>{badge}</CardAction>
        ) : null}
      </CardHeader>
      <div className="px-5 text-2xl font-semibold tracking-tight tabular-nums @[250px]/card:text-3xl">
        {value}
      </div>
      {sub || footer ? (
        <CardFooter className="text-muted-foreground gap-1 text-xs">
          {sub ? <div>{sub}</div> : null}
          {footer ? (
            <div className="text-foreground flex items-center gap-1.5">{footer}</div>
          ) : null}
        </CardFooter>
      ) : null}
    </Card>
  );
}

/** Placeholder tile while the numbers load. */
export function KpiSkeleton() {
  return (
    <Card className="gap-3 py-4">
      <div className="space-y-3 px-5">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-3 w-5/6" />
      </div>
    </Card>
  );
}
