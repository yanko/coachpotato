/**
 * Data Health, meter section: does the clamp's clock line up with the utility meter (offset
 * detection, one-click audited apply), and which meter hours did the utility estimate (likely
 * outages, usually where the clamp dropped out too)?
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { InfoTip } from "@/components/info-tip";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { fmtDate, fmtNum2 } from "@/lib/format";
import { invalidateData, q } from "@/lib/queries";
import { useCan } from "@/lib/role";

const fmtR = (r: number | null | undefined) => (r === null || r === undefined ? "—" : r.toFixed(3));

export function MeterCheckCard({ sensorId }: { sensorId: number }) {
  const canApply = useCan("editor");
  const m = useQuery(q.meterCheck());
  const apply = useMutation({
    mutationFn: (c: { clockMode: string; clockOffsetMinutes: number | null; r: number | null }) =>
      api.post(`/api/sensors/${sensorId}/clock`, c),
    onSuccess: async () => {
      toast.success("Clock applied; the clamp's readings were re-derived");
      await invalidateData();
    },
    onError: (e) => toast.error(e.message),
  });
  if (!m.data?.meter || !m.data.detection) return null;
  const { current, detection, suggestion, estimated } = m.data;
  const best = detection.best;
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-2" data-testid="meter-check">
      <Card>
        <CardHeader className="flex-col">
          <CardTitle className="flex items-center gap-1">
            Clock check against the meter <InfoTip term="clockCheck" />
          </CardTitle>
          <CardDescription>
            Correlates the clamp with the utility meter's hours at each candidate clock. The meter
            can measure more than the clamp (a shared meter): only the timing has to agree.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            Now: <b>{current.label}</b> (r {fmtR(current.r)}).{" "}
            {best ? (
              <>
                Best match: <b>{best.label}</b> (r {fmtR(best.r)}, {best.n} hours).
              </>
            ) : (
              `Not enough overlapping hours to judge yet (needs ${detection.minHours}; ${detection.candidates[0]?.n ?? 0} so far).`
            )}
          </p>
          {suggestion && !canApply ? (
            <p className="text-muted-foreground">
              Suggested: {suggestion.label}. An editor or admin can apply it.
            </p>
          ) : suggestion ? (
            <Button
              size="sm"
              disabled={apply.isPending}
              onClick={() =>
                apply.mutate({
                  clockMode: suggestion.clock.mode,
                  clockOffsetMinutes: suggestion.clock.offsetMinutes ?? null,
                  r: suggestion.r,
                })
              }
            >
              Apply {suggestion.label}
            </Button>
          ) : best ? (
            <p className="text-muted-foreground">The current clock is already the best match.</p>
          ) : null}
          <table className="w-full text-xs tabular-nums">
            <thead>
              <tr className="text-muted-foreground text-left">
                <th className="py-1 font-normal">Clock</th>
                <th className="py-1 text-right font-normal">
                  r <InfoTip term="correlationR" />
                </th>
                <th className="py-1 text-right font-normal">
                  Hours <InfoTip term="overlapHours" />
                </th>
              </tr>
            </thead>
            <tbody>
              {detection.candidates.map((c) => (
                <tr key={c.label} className="border-t">
                  <td className="py-1">{c.label}</td>
                  <td className="py-1 text-right">{fmtR(c.r)}</td>
                  <td className="py-1 text-right">{c.n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
      {estimated?.hours ? (
        <Card data-testid="meter-estimated">
          <CardHeader className="flex-col">
            <CardTitle className="flex items-center gap-1">
              Meter estimated hours: likely outages <InfoTip term="meterEstimatedHours" />
            </CardTitle>
            <CardDescription>
              {estimated.hours} hour(s) the utility marked as estimated
              {estimated.clampMissing
                ? `; the clamp has no usable reading in ${estimated.clampMissing} of them`
                : ""}
              . Estimated hours are counted but flagged.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm">
            <p className="mb-2">Dates: {estimated.dates.map(fmtDate).join(", ")}</p>
            <ul className="text-muted-foreground max-h-48 space-y-0.5 overflow-auto text-xs tabular-nums">
              {estimated.rows.map((e) => (
                <li key={e.startUtc}>
                  {e.local} · meter {fmtNum2(e.kwh)} kWh · clamp{" "}
                  {e.clamp
                    ? e.clamp.cls === "ok"
                      ? `${fmtNum2(e.clamp.kwh)} kWh`
                      : e.clamp.cls
                    : "no row"}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
