/**
 * EFC-1: where a figure comes from. The word is always shown (never colour alone), with an icon
 * and the reason in its title.
 */
import { Calculator, Gauge, Receipt } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { Provenance } from "@/lib/api";
import { cn } from "@/lib/utils";

const META = {
  measured: { label: "Measured", Icon: Gauge, variant: "outline" },
  estimated: { label: "Estimated", Icon: Calculator, variant: "outline" },
  billed: { label: "Billed", Icon: Receipt, variant: "secondary" },
} as const;

export function ProvenanceBadge({
  kind,
  why,
  className,
}: {
  kind: Provenance;
  /** Shown on hover, e.g. "62 % of the hours billed". */
  why?: string;
  className?: string;
}) {
  const m = META[kind];
  return (
    <Badge
      variant={m.variant}
      title={why}
      data-provenance={kind}
      className={cn(kind === "estimated" && "border-dashed", className)}
    >
      <m.Icon aria-hidden />
      {m.label}
    </Badge>
  );
}
