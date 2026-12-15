/**
 * Tariffs (SPEC §4.9, TAR-*): price rows with effective dates, period rules, season, tier
 * thresholds, OER and HST. Unknown prices stay empty (null) and are marked unverified.
 */

import type { PeriodRule } from "@coachpotato/schema";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { LoadError, Loading } from "@/components/empty";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { api, type PlanId, type TariffRow } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { invalidateData, q } from "@/lib/queries";
import { useSetting } from "@/lib/settings";
import { field, hint, SettingCard } from "./common";

const PLAN_INFO: Record<PlanId, { label: string; periods: string[] }> = {
  tou: { label: "Time-of-Use", periods: ["off", "mid", "on"] },
  ulo: { label: "Ultra-Low Overnight", periods: ["ultra_low", "off", "mid", "on"] },
  tiered: { label: "Tiered", periods: ["tier1", "tier2"] },
};
const PERIOD_LABEL: Record<string, string> = {
  off: "Off-peak",
  mid: "Mid-peak",
  on: "On-peak",
  ultra_low: "Ultra-low",
  tier1: "Tier 1",
  tier2: "Tier 2",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface Draft {
  id: number | null;
  plan: PlanId;
  effectiveFrom: string;
  effectiveTo: string;
  prices: Record<string, string>;
  verified: boolean;
  source: string;
}

function PriceDialog({ draft, onClose }: { draft: Draft | null; onClose: () => void }) {
  const [d, setD] = useState<Draft | null>(draft);
  const save = useMutation({
    mutationFn: (x: Draft) => {
      const body = {
        effectiveFrom: x.effectiveFrom,
        effectiveTo: x.effectiveTo || null,
        prices: Object.fromEntries(
          Object.entries(x.prices).map(([k, v]) => [k, v.trim() === "" ? null : Number(v)]),
        ),
        verified: x.verified,
        source: x.source,
      };
      return x.id === null
        ? api.post("/api/tariffs", { plan: x.plan, ...body })
        : api.patch(`/api/tariffs/${x.id}`, body);
    },
    onSuccess: async () => {
      toast.success("Price row saved");
      onClose();
      await invalidateData();
    },
    onError: (e) => toast.error(e.message),
  });
  if (!d) return null;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`${d.id === null ? "Add" : "Edit"} ${PLAN_INFO[d.plan].label} prices`}
      description="Cents per kWh, energy only. Leave a price empty when you don't know it: costs for those hours show as unpriced, never as $0."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => save.mutate(d)}
            disabled={save.isPending || !d.effectiveFrom || !d.source.trim()}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className={field}>
          <Label htmlFor="pr-from">Effective from</Label>
          <Input
            id="pr-from"
            type="date"
            value={d.effectiveFrom}
            onChange={(e) => setD({ ...d, effectiveFrom: e.target.value })}
          />
        </div>
        <div className={field}>
          <Label htmlFor="pr-to">Effective to (empty = still in effect)</Label>
          <Input
            id="pr-to"
            type="date"
            value={d.effectiveTo}
            onChange={(e) => setD({ ...d, effectiveTo: e.target.value })}
          />
        </div>
        {PLAN_INFO[d.plan].periods.map((p) => (
          <div key={p} className={field}>
            <Label htmlFor={`pr-${p}`}>{PERIOD_LABEL[p]} (¢/kWh)</Label>
            <Input
              id={`pr-${p}`}
              type="number"
              step="0.01"
              min={0}
              value={d.prices[p] ?? ""}
              placeholder="unknown"
              onChange={(e) => setD({ ...d, prices: { ...d.prices, [p]: e.target.value } })}
            />
          </div>
        ))}
        <div className={`${field} sm:col-span-2`}>
          <Label htmlFor="pr-source">Source</Label>
          <Input
            id="pr-source"
            value={d.source}
            placeholder="e.g. OEB RPP prices, Nov 1 2026"
            onChange={(e) => setD({ ...d, source: e.target.value })}
          />
        </div>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            checked={d.verified}
            onChange={(e) => setD({ ...d, verified: e.target.checked })}
          />
          I checked these prices against the source
        </label>
      </div>
    </Dialog>
  );
}

function PriceRows() {
  const r = useQuery(q.tariffs());
  const [edit, setEdit] = useState<Draft | null>(null);
  if (r.isPending) return <Loading />;
  if (r.isError) return <LoadError error={r.error} />;
  const open = (row: TariffRow | null, plan: PlanId) =>
    setEdit({
      id: row?.id ?? null,
      plan,
      effectiveFrom: row?.effectiveFrom ?? "",
      effectiveTo: row?.effectiveTo ?? "",
      prices: Object.fromEntries(
        PLAN_INFO[plan].periods.map((p) => [p, row?.prices[p]?.toString() ?? ""]),
      ),
      verified: row?.verified ?? false,
      source: row?.source ?? "",
    });
  return (
    <SettingCard
      title="Electricity prices"
      description="Each row applies from its date; the Costs page uses the row in effect today (“current”) or the one in effect each hour (“historical”). Unverified rows are marked everywhere they're used."
    >
      <div className="grid gap-6">
        {(Object.keys(PLAN_INFO) as PlanId[]).map((plan) => {
          const rows = r.data.rows.filter((x) => x.plan === plan);
          return (
            <section key={plan} className="min-w-0" aria-label={`${PLAN_INFO[plan].label} prices`}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="font-medium">{PLAN_INFO[plan].label}</h3>
                <Button size="sm" variant="outline" onClick={() => open(null, plan)}>
                  <Plus /> Add row
                </Button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground text-left text-xs">
                      <th className="py-1.5 pr-3 font-medium">From</th>
                      <th className="py-1.5 pr-3 font-medium">To</th>
                      {PLAN_INFO[plan].periods.map((p) => (
                        <th key={p} className="py-1.5 pr-3 text-right font-medium">
                          {PERIOD_LABEL[p]} ¢
                        </th>
                      ))}
                      <th className="py-1.5 pr-3 font-medium">Status</th>
                      <th className="py-1.5 pr-3 font-medium">Source</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody className="tabular-nums">
                    {[...rows].reverse().map((row) => (
                      <tr key={row.id} className="border-t">
                        <td className="py-1.5 pr-3 whitespace-nowrap">
                          {fmtDate(row.effectiveFrom)}
                        </td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">
                          {row.effectiveTo ? fmtDate(row.effectiveTo) : "now"}
                        </td>
                        {PLAN_INFO[plan].periods.map((p) => (
                          <td key={p} className="py-1.5 pr-3 text-right">
                            {row.prices[p] ?? (
                              <span className="text-muted-foreground">unknown</span>
                            )}
                          </td>
                        ))}
                        <td className="py-1.5 pr-3">
                          {row.verified ? (
                            <Badge variant="good">Verified</Badge>
                          ) : (
                            <Badge variant="warning">Unverified</Badge>
                          )}
                        </td>
                        <td
                          className="text-muted-foreground max-w-64 truncate py-1.5 pr-3"
                          title={row.source}
                        >
                          {row.source}
                        </td>
                        <td className="py-1.5 text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => open(row, plan)}
                            aria-label={`Edit ${PLAN_INFO[plan].label} prices from ${row.effectiveFrom}`}
                          >
                            <Pencil />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      </div>
      {edit ? (
        <PriceDialog key={`${edit.plan}${edit.id}`} draft={edit} onClose={() => setEdit(null)} />
      ) : null}
    </SettingCard>
  );
}

// ── Period rules ────────────────────────────────────────────────────────────────────────

type PeriodsKey = "tariff.periods.tou" | "tariff.periods.ulo";

function PeriodRules({ k, plan }: { k: PeriodsKey; plan: "tou" | "ulo" }) {
  const s = useSetting(k);
  const [draft, setDraft] = useState<{ defaultPeriod: string; rules: PeriodRule[] } | null>(null);
  if (!s.loaded || !s.value) return <Loading />;
  const cur = draft ?? {
    defaultPeriod: s.value.defaultPeriod,
    rules: s.value.rules as PeriodRule[],
  };
  const periods = PLAN_INFO[plan].periods;
  const set = (i: number, patch: Partial<PeriodRule>) =>
    setDraft({ ...cur, rules: cur.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const hours = Array.from({ length: 25 }, (_, h) => h);
  return (
    <SettingCard
      title={`${PLAN_INFO[plan].label} periods`}
      description="The first rule that matches an hour wins; hours no rule matches get the default period. Hours are local clock hours, “to” not included. Weekends and holidays count as “weekend / holiday”."
      isDefault={s.isDefault}
      updated={s.updated}
      onReset={() => s.reset().then(() => setDraft(null))}
    >
      <div className="grid min-w-0 gap-3">
        <div className="overflow-x-auto">
          <table
            className="w-full min-w-[40rem] text-sm"
            aria-label={`${PLAN_INFO[plan].label} period rules`}
          >
            <thead>
              <tr className="text-muted-foreground text-left text-xs">
                <th className="py-1 pr-2 font-medium">Season</th>
                <th className="py-1 pr-2 font-medium">Days</th>
                <th className="py-1 pr-2 font-medium">From</th>
                <th className="py-1 pr-2 font-medium">To</th>
                <th className="py-1 pr-2 font-medium">Period</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {cur.rules.map((r, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rules have no identity besides position
                <tr key={i} className="border-t">
                  <td className="py-1 pr-2">
                    <Select
                      aria-label="Season"
                      value={r.season}
                      onChange={(e) => set(i, { season: e.target.value as PeriodRule["season"] })}
                    >
                      <option value="any">Any</option>
                      <option value="summer">Summer</option>
                      <option value="winter">Winter</option>
                    </Select>
                  </td>
                  <td className="py-1 pr-2">
                    <Select
                      aria-label="Days"
                      value={r.dayType}
                      onChange={(e) => set(i, { dayType: e.target.value as PeriodRule["dayType"] })}
                    >
                      <option value="any">Any day</option>
                      <option value="weekday">Weekdays</option>
                      <option value="weekend_holiday">Weekend / holiday</option>
                    </Select>
                  </td>
                  <td className="py-1 pr-2">
                    <Select
                      aria-label="From hour"
                      value={r.fromHour}
                      onChange={(e) => set(i, { fromHour: Number(e.target.value) })}
                    >
                      {hours.slice(0, 24).map((h) => (
                        <option key={h} value={h}>
                          {String(h).padStart(2, "0")}:00
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="py-1 pr-2">
                    <Select
                      aria-label="To hour"
                      value={r.toHour}
                      onChange={(e) => set(i, { toHour: Number(e.target.value) })}
                    >
                      {hours.slice(1).map((h) => (
                        <option key={h} value={h}>
                          {String(h).padStart(2, "0")}:00
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="py-1 pr-2">
                    <Select
                      aria-label="Period"
                      value={r.period}
                      onChange={(e) => set(i, { period: e.target.value })}
                    >
                      {periods.map((p) => (
                        <option key={p} value={p}>
                          {PERIOD_LABEL[p]}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="py-1 text-right">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label="Remove rule"
                      onClick={() =>
                        setDraft({ ...cur, rules: cur.rules.filter((_, j) => j !== i) })
                      }
                    >
                      <Trash2 />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setDraft({
                ...cur,
                rules: [
                  ...cur.rules,
                  {
                    season: "any",
                    dayType: "weekday",
                    fromHour: 7,
                    toHour: 11,
                    period: periods[0] as string,
                  },
                ],
              })
            }
          >
            <Plus /> Add rule
          </Button>
          <div className={field}>
            <Label htmlFor={`${plan}-default`} className="text-xs">
              Default period
            </Label>
            <Select
              id={`${plan}-default`}
              value={cur.defaultPeriod}
              onChange={(e) => setDraft({ ...cur, defaultPeriod: e.target.value })}
            >
              {periods.map((p) => (
                <option key={p} value={p}>
                  {PERIOD_LABEL[p]}
                </option>
              ))}
            </Select>
          </div>
          <Button
            className="ml-auto"
            disabled={draft === null || s.saving}
            onClick={() =>
              void s
                .save({ ...s.value, ...cur } as Parameters<typeof s.save>[0])
                .then(() => setDraft(null))
            }
          >
            Save rules
          </Button>
        </div>
      </div>
    </SettingCard>
  );
}

function SeasonAndTiers() {
  const summer = useSetting("tariff.summer");
  const tiers = useSetting("tariff.tierThresholds");
  const [sd, setSd] = useState<{ from: number; to: number } | null>(null);
  const [td, setTd] = useState<{ winter: string; summer: string } | null>(null);
  if (!summer.value || !tiers.value) return <Loading />;
  const s = sd ?? summer.value;
  const t = td ?? { winter: String(tiers.value.winter), summer: String(tiers.value.summer) };
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <SettingCard
        title="Summer season"
        description="Months (inclusive) that use the summer TOU/ULO rules and the summer tier threshold."
        isDefault={summer.isDefault}
        updated={summer.updated}
        onReset={() => summer.reset().then(() => setSd(null))}
      >
        <div className="flex flex-wrap items-end gap-2">
          {(["from", "to"] as const).map((k) => (
            <div key={k} className={field}>
              <Label htmlFor={`summer-${k}`}>{k === "from" ? "First month" : "Last month"}</Label>
              <Select
                id={`summer-${k}`}
                value={s[k]}
                onChange={(e) => setSd({ ...s, [k]: Number(e.target.value) })}
              >
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </Select>
            </div>
          ))}
          <Button
            disabled={sd === null || summer.saving}
            onClick={() => void summer.save(s).then(() => setSd(null))}
          >
            Save
          </Button>
        </div>
      </SettingCard>
      <SettingCard
        title="Tier thresholds"
        description="kWh per month billed at the Tier 1 price before Tier 2 applies (pro-rated for partial months)."
        isDefault={tiers.isDefault}
        updated={tiers.updated}
        onReset={() => tiers.reset().then(() => setTd(null))}
      >
        <div className="flex flex-wrap items-end gap-2">
          {(["winter", "summer"] as const).map((k) => (
            <div key={k} className={field}>
              <Label htmlFor={`tier-${k}`}>
                {k === "winter" ? "Winter (kWh)" : "Summer (kWh)"}
              </Label>
              <Input
                id={`tier-${k}`}
                type="number"
                min={1}
                className="w-32"
                value={t[k]}
                onChange={(e) => setTd({ ...t, [k]: e.target.value })}
              />
            </div>
          ))}
          <Button
            disabled={td === null || tiers.saving}
            onClick={() =>
              void tiers
                .save({ winter: Number(t.winter), summer: Number(t.summer) })
                .then(() => setTd(null))
            }
          >
            Save
          </Button>
        </div>
      </SettingCard>
    </div>
  );
}

function PercentRows({
  k,
  title,
  description,
}: {
  k: "tariff.oer" | "tariff.hst";
  title: string;
  description: string;
}) {
  const s = useSetting(k);
  const [draft, setDraft] = useState<
    { effectiveFrom: string; effectiveTo: string; percent: string; source: string }[] | null
  >(null);
  if (!s.value) return <Loading />;
  const rows =
    draft ??
    s.value.map((r) => ({
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo ?? "",
      percent: String(r.percent),
      source: r.source,
    }));
  const set = (i: number, patch: Partial<(typeof rows)[number]>) =>
    setDraft(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <SettingCard
      title={title}
      description={description}
      isDefault={s.isDefault}
      updated={s.updated}
      onReset={() => s.reset().then(() => setDraft(null))}
    >
      <div className="grid gap-2">
        {rows.map((r, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity besides position
            key={i}
            className="grid grid-cols-2 gap-2 sm:grid-cols-[9rem_9rem_6rem_1fr_auto] sm:items-end"
          >
            <div className={field}>
              <Label htmlFor={`${k}-${i}-from`} className="text-xs">
                From
              </Label>
              <Input
                id={`${k}-${i}-from`}
                type="date"
                value={r.effectiveFrom}
                onChange={(e) => set(i, { effectiveFrom: e.target.value })}
              />
            </div>
            <div className={field}>
              <Label htmlFor={`${k}-${i}-to`} className="text-xs">
                To
              </Label>
              <Input
                id={`${k}-${i}-to`}
                type="date"
                value={r.effectiveTo}
                onChange={(e) => set(i, { effectiveTo: e.target.value })}
              />
            </div>
            <div className={field}>
              <Label htmlFor={`${k}-${i}-pct`} className="text-xs">
                %
              </Label>
              <Input
                id={`${k}-${i}-pct`}
                type="number"
                step="0.1"
                min={0}
                max={100}
                value={r.percent}
                onChange={(e) => set(i, { percent: e.target.value })}
              />
            </div>
            <div className={field}>
              <Label htmlFor={`${k}-${i}-src`} className="text-xs">
                Source
              </Label>
              <Input
                id={`${k}-${i}-src`}
                value={r.source}
                onChange={(e) => set(i, { source: e.target.value })}
              />
            </div>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Remove row"
              onClick={() => setDraft(rows.filter((_, j) => j !== i))}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setDraft([...rows, { effectiveFrom: "", effectiveTo: "", percent: "", source: "" }])
            }
          >
            <Plus /> Add row
          </Button>
          <Button
            className="ml-auto"
            disabled={draft === null || s.saving}
            onClick={() =>
              void s
                .save(
                  rows.map((r) => ({
                    effectiveFrom: r.effectiveFrom,
                    effectiveTo: r.effectiveTo || null,
                    percent: Number(r.percent),
                    source: r.source,
                  })),
                )
                .then(() => setDraft(null))
            }
          >
            Save
          </Button>
        </div>
        <p className={hint}>
          Used by the bill estimate (Phase 6); energy-only costs don't include it.
        </p>
      </div>
    </SettingCard>
  );
}

export function TariffSettings() {
  return (
    <div className="grid gap-4">
      <PriceRows />
      <PeriodRules k="tariff.periods.tou" plan="tou" />
      <PeriodRules k="tariff.periods.ulo" plan="ulo" />
      <SeasonAndTiers />
      <div className="grid gap-4">
        <PercentRows
          k="tariff.oer"
          title="Ontario Electricity Rebate"
          description="Percent credit on the bill before HST."
        />
        <PercentRows
          k="tariff.hst"
          title="HST"
          description="Percent tax on the bill after the rebate."
        />
      </div>
    </div>
  );
}
