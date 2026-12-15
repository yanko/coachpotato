import { AlertTriangle, CheckCircle2, CircleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { IssueGroup, Overview } from "@/lib/api";
import { fmtInt, fmtNum2, fmtPct, fmtWindow } from "@/lib/format";

/** Wording for each issue kind: what it is and what to do (BUILD-PROMPT §4.2). */
export const ISSUE_INFO: Record<string, { label: string; what: string; action: string }> = {
  gap: {
    label: "Gaps",
    what: "Hours missing from every imported file.",
    action:
      "Import an export that covers these dates. Until then they count as missing, never as zero.",
  },
  dropout: {
    label: "Dropouts",
    what: "Runs of 0.00 kWh (3 h or more): the transmitter lost contact.",
    action: "Check the transmitter's batteries and position. These hours are treated as missing.",
  },
  duplicate: {
    label: "Duplicates",
    what: "Hours that appear twice in an export.",
    action: "Nothing to do: the later value is kept unless it is 0.00. Both raw values are stored.",
  },
  suspect_edge: {
    label: "Suspect edges",
    what: "Hours next to a gap or dropout, often partial readings.",
    action:
      "Implausibly low ones are excluded from measured totals; the rest are counted and listed so you can check them.",
  },
  outlier: {
    label: "Outliers",
    what: "Hours far above the same hour of the week, or above the service cap.",
    action: "Flagged only (hard-cap outliers are excluded). Check for an unusual event.",
  },
  flatline: {
    label: "Flat-lines",
    what: "The same non-zero value for 6 h or more (stuck sensor).",
    action: "Flagged only. Check the sensor if it repeats.",
  },
  dst_anomaly: {
    label: "DST anomalies",
    what: "Hours that don't fit the clock mode at a daylight-saving change.",
    action: "Check the sensor's clock mode setting.",
  },
};

export function gradeBadge(grade: "good" | "fair" | "poor") {
  if (grade === "good")
    return (
      <Badge variant="good">
        <CheckCircle2 />
        Good
      </Badge>
    );
  if (grade === "fair")
    return (
      <Badge variant="warning">
        <AlertTriangle />
        Fair
      </Badge>
    );
  return (
    <Badge variant="critical">
      <CircleAlert />
      Poor
    </Badge>
  );
}

function GroupCard({ g }: { g: IssueGroup }) {
  const info = ISSUE_INFO[g.kind] ?? { label: g.kind, what: "", action: "" };
  let effect: string;
  if (g.kind === "gap") effect = `${fmtInt(g.hours)} h with no reading`;
  else if (g.kind === "dropout") effect = `${fmtInt(g.hours)} h with no real reading`;
  else effect = `${fmtNum2(g.kwhAffected)} kWh affected`;
  const excluded =
    g.excludedCount > 0 && g.kind !== "gap" && g.kind !== "dropout"
      ? ` · ${g.excludedCount} excluded from totals`
      : "";
  return (
    <li className="bg-card rounded-lg border p-4" data-testid={`issue-group-${g.kind}`}>
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="font-semibold">{info.label}</h4>
        <span className="text-muted-foreground text-sm tabular-nums">
          {fmtInt(g.count)} × · {fmtInt(g.hours)} h
        </span>
      </div>
      <p className="text-muted-foreground mt-1 text-sm">{info.what}</p>
      <p className="mt-2 text-sm">
        {effect}
        {excluded}
      </p>
    </li>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * "Coverage, last 12 months: 87.6 %" + grade, then the issues and the flags (SPEC §4.2; the
 * class comes from core) found in the whole series, each list headed by its own count, so the
 * numbers in the sentence are the cards below it.
 */
export function HealthSummary({ overview, groups }: { overview: Overview; groups: IssueGroup[] }) {
  const h = overview.health;
  const issues = groups.filter((g) => g.class === "issue");
  const flags = groups.filter((g) => g.class === "flag");
  const l12 = overview.last12;
  const range = overview.range;
  return (
    <div className="space-y-4">
      {h && l12 ? (
        <div>
          <p className="flex flex-wrap items-center gap-2 text-base" data-testid="health-line">
            <span>
              Coverage, last 12 months: <b className="tabular-nums">{fmtPct(l12.coverage)}</b> —{" "}
              {plural(issues.length, "issue", "issues")}, {plural(flags.length, "flag", "flags")} to
              review
            </span>
            {gradeBadge(h.grade)}
          </p>
          <p className="text-muted-foreground text-xs">
            Coverage window {fmtWindow(l12.from, l12.to)} (8,760 h). Issues and flags: whole series
            {range ? `, ${fmtWindow(range.first, range.last)}` : ""}.
          </p>
        </div>
      ) : null}
      <section aria-labelledby="issues-list-h" className="space-y-2">
        <h3 id="issues-list-h" className="text-sm font-medium">
          Issues ({issues.length}){" "}
          <span className="text-muted-foreground font-normal">— data missing or ambiguous</span>
        </h3>
        {issues.length ? (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Issues">
            {issues.map((g) => (
              <GroupCard key={g.kind} g={g} />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">None.</p>
        )}
      </section>
      {flags.length ? (
        <section aria-labelledby="flags-list-h" className="space-y-2">
          <h3 id="flags-list-h" className="text-sm font-medium">
            Flags to review ({flags.length}){" "}
            <span className="text-muted-foreground font-normal">— data present but suspicious</span>
          </h3>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Flags to review">
            {flags.map((g) => (
              <GroupCard key={g.kind} g={g} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
