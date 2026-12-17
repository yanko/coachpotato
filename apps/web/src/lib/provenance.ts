/** EFC-1 wording for a figure's source, kept apart from the badge so it can be unit-tested. */

import type { Provenance } from "@/lib/api";

export type ProvenanceShown = Provenance | "mostly-billed";

/**
 * What the badge says. A mixed figure is Estimated, except that from 50 % up to just under
 * 100 % of its kWh billed it reads "Mostly billed · N %" (when the share is known).
 */
export function provenanceShown(
  kind: Provenance,
  billedShare?: number,
): { shown: ProvenanceShown; label: string } {
  if (kind === "estimated" && billedShare !== undefined && billedShare >= 0.5 && billedShare < 1)
    // Rounded down, so 99.6 % billed never reads "100%".
    return { shown: "mostly-billed", label: `Mostly billed · ${Math.floor(billedShare * 100)}%` };
  return {
    shown: kind,
    label: kind === "billed" ? "Billed" : kind === "measured" ? "Measured" : "Estimated",
  };
}
