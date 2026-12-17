/**
 * EFC-1: where a figure comes from. The word is always shown (never colour alone), with an icon
 * and the reason in its title.
 */
import { Calculator, Gauge, Receipt } from "lucide-react";
import { InfoTip } from "@/components/info-tip";
import { Badge } from "@/components/ui/badge";
import type { Provenance } from "@/lib/api";
import { provenanceShown } from "@/lib/provenance";
import { cn } from "@/lib/utils";

const META = {
  measured: { Icon: Gauge, variant: "outline" },
  estimated: { Icon: Calculator, variant: "outline" },
  billed: { Icon: Receipt, variant: "secondary" },
} as const;

/**
 * `billedShare` (0–1), when given: from 50 % up to just under 100 % billed the badge reads
 * "Mostly billed · N %" instead of Estimated. Billed and mostly billed carry an ⓘ on how a
 * bill's delivery line is split.
 */
export function ProvenanceBadge({
  kind,
  why,
  billedShare,
  className,
}: {
  kind: Provenance;
  /** Shown on hover, e.g. "62 % of the hours billed". */
  why?: string;
  billedShare?: number;
  className?: string;
}) {
  const { shown, label } = provenanceShown(kind, billedShare);
  const m = META[shown === "mostly-billed" ? "billed" : shown];
  const badge = (
    <Badge
      variant={m.variant}
      title={why}
      data-provenance={shown}
      className={cn(shown !== "billed" && shown !== "measured" && "border-dashed", className)}
    >
      <m.Icon aria-hidden />
      {label}
    </Badge>
  );
  if (shown !== "billed" && shown !== "mostly-billed") return badge;
  return (
    <span className="inline-flex items-center gap-1">
      {badge}
      <InfoTip term="billedDelivery" />
    </span>
  );
}
