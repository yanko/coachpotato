import { Info } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Hint } from "@/components/ui/tooltip";

/** A stat tile. `flag` adds the small "incomplete/estimated" badge with its reason (§9). */
export function Kpi({
  label,
  value,
  sub,
  flag,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  flag?: { text: string; why: string };
}) {
  return (
    <Card className="gap-1 px-5 py-4">
      <div className="text-muted-foreground flex items-center justify-between gap-2 text-sm">
        <span>{label}</span>
        {flag ? (
          <Hint content={flag.why}>
            <button type="button" className="cursor-help">
              <Badge variant="warning">
                <Info />
                {flag.text}
              </Badge>
            </button>
          </Hint>
        ) : null}
      </div>
      <div className="text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
      {sub ? <div className="text-muted-foreground text-xs">{sub}</div> : null}
    </Card>
  );
}
