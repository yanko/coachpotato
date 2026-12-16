import { AlertTriangle, CheckCircle2, CircleAlert } from "lucide-react";
import { InfoTip } from "@/components/info-tip";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { IssueGroup, Overview } from "@/lib/api";
import { fmtInt, fmtNum2, fmtPct } from "@/lib/format";
import type { Term } from "@/lib/glossary";

/** Each issue kind: its label, its glossary entry (what it is) and what to do (BUILD-PROMPT §4.2). */
export const ISSUE_INFO: Record<string, { label: string; term: Term; action: string }> = {
  gap: {
    label: "Gaps",
    term: "gap",
    action:
      "Import an export that covers these dates. Until then they count as missing, never as zero.",
  },
  dropout: {
    label: "Dropouts",
    term: "dropout",
    action: "Check the transmitter's batteries and position. These hours are treated as missing.",
  },
  duplicate: {
    label: "Duplicates",
    term: "duplicate",
    action: "Nothing to do: the later value is kept unless it is 0.00. Both raw values are stored.",
  },
  suspect_edge: {
    label: "Suspect edges",
    term: "suspectEdge",
    action:
      "Implausibly low ones are excluded from measured totals; the rest are counted and listed so you can check them.",
  },
  outlier: {
    label: "Outliers",
    term: "outlier",
    action: "Flagged only (hard-cap outliers are excluded). Check for an unusual event.",
  },
  flatline: {
    label: "Flat-lines",
    term: "flatline",
    action: "Flagged only. Check the sensor if it repeats.",
  },
  dst_anomaly: {
    label: "DST anomalies",
    term: "dstAnomaly",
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

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One row per issue kind: the counts only; what each kind means is behind its ⓘ. */
function GroupRow({ g }: { g: IssueGroup }) {
  const info = ISSUE_INFO[g.kind];
  const missing = g.kind === "gap" || g.kind === "dropout";
  return (
    <TableRow data-testid={`issue-group-${g.kind}`} data-class={g.class}>
      <TableCell className="font-medium">
        <span className="inline-flex items-center gap-1">
          {info?.label ?? g.kind}
          {info ? <InfoTip term={info.term} /> : null}
        </span>
      </TableCell>
      <TableCell>
        {g.class === "issue" ? (
          <Badge variant="outline">Issue</Badge>
        ) : (
          <Badge variant="warning">Flag</Badge>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">{fmtInt(g.count)}</TableCell>
      <TableCell className="text-right tabular-nums">{fmtInt(g.hours)} h</TableCell>
      <TableCell className="text-right tabular-nums">
        {missing ? "—" : fmtNum2(g.kwhAffected)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {g.excludedCount > 0 && !missing ? fmtInt(g.excludedCount) : "—"}
      </TableCell>
    </TableRow>
  );
}

/**
 * "Coverage, last 12 months: 87.6 %" + grade, then one compact table of the issues and flags
 * (SPEC §4.2; the class comes from core) found in the whole series, so the counts in the
 * sentence are the rows below it.
 */
export function HealthSummary({ overview, groups }: { overview: Overview; groups: IssueGroup[] }) {
  const h = overview.health;
  const issues = groups.filter((g) => g.class === "issue");
  const flags = groups.filter((g) => g.class === "flag");
  const l12 = overview.last12;
  return (
    <div className="space-y-3">
      {h && l12 ? (
        <p className="flex flex-wrap items-center gap-2 text-base" data-testid="health-line">
          <span>
            Coverage, last 12 months <InfoTip term="coverage" />:{" "}
            <b className="tabular-nums">{fmtPct(l12.coverage)}</b> —{" "}
            {plural(issues.length, "issue", "issues")}, {plural(flags.length, "flag", "flags")} to
            review
          </span>
          {gradeBadge(h.grade)}
        </p>
      ) : null}
      {groups.length ? (
        <div className="overflow-x-auto rounded-lg border">
          <Table aria-label="Issues and flags">
            <TableHeader className="bg-muted/60">
              <TableRow>
                <TableHead>Type</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead className="text-right">Count</TableHead>
                <TableHead className="text-right">Hours</TableHead>
                <TableHead className="text-right">kWh affected</TableHead>
                <TableHead className="text-right">Excluded</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...issues, ...flags].map((g) => (
                <GroupRow key={g.kind} g={g} />
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">No issues or flags.</p>
      )}
    </div>
  );
}
