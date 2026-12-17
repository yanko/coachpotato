/**
 * EFC-2: the account's rate class and plan, and the dated, editable table of Hydro One's
 * residential delivery and regulatory rates (one row per class and date range, each with its
 * source). Unknown values stay empty (null), never zero. Each save is one audited setting change.
 */
import type { DeliveryRateRow } from "@coachpotato/schema";
import { ExternalLink, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { InfoTip } from "@/components/info-tip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useSetting } from "@/lib/settings";
import { field, hint, SettingCard } from "./common";

const CLASSES = {
  UR: "UR: urban high density",
  R1: "R1: medium density",
  R2: "R2: low density",
} as const;
const PLANS = { tou: "Time-of-Use", ulo: "Ultra-Low Overnight", tiered: "Tiered" } as const;

type NumKey = {
  [K in keyof DeliveryRateRow]: DeliveryRateRow[K] extends number | null ? K : never;
}[keyof DeliveryRateRow];

/** The numeric columns, in bill order, with units. */
const COLUMNS: [NumKey, string, string][] = [
  ["serviceChargeMonthly", "Service charge", "$/month"],
  ["distributionCentsPerKwh", "Distribution volume", "¢/kWh"],
  ["transmissionNetworkCentsPerKwh", "Transmission network", "¢/kWh"],
  ["transmissionConnectionCentsPerKwh", "Transmission connection", "¢/kWh"],
  ["lossFactor", "Loss factor", "×"],
  ["wmsCentsPerKwh", "WMS (incl. CBR)", "¢/kWh"],
  ["rrrpCentsPerKwh", "Rural rate protection", "¢/kWh"],
  ["smeMonthly", "Smart meter entity", "$/month"],
  ["sssAdminMonthly", "Standard supply admin", "$/month"],
  ["drpCapMonthly", "DRP cap", "$/month"],
];

const blank = (rateClass: DeliveryRateRow["rateClass"]): DeliveryRateRow => ({
  rateClass,
  effectiveFrom: "",
  effectiveTo: null,
  serviceChargeMonthly: null,
  distributionCentsPerKwh: null,
  transmissionNetworkCentsPerKwh: null,
  transmissionConnectionCentsPerKwh: null,
  lossFactor: null,
  wmsCentsPerKwh: null,
  rrrpCentsPerKwh: null,
  smeMonthly: null,
  sssAdminMonthly: null,
  drpCapMonthly: null,
  verified: false,
  source: "",
  sourceUrl: null,
});

const fmtVal = (v: number | null) => (v === null ? "—" : String(v));

function RowDialog({
  initial,
  onSave,
  onClose,
}: {
  initial: DeliveryRateRow;
  onSave: (r: DeliveryRateRow) => Promise<unknown>;
  onClose: () => void;
}) {
  const [r, setR] = useState(initial);
  const [nums, setNums] = useState<Record<string, string>>(() =>
    Object.fromEntries(COLUMNS.map(([k]) => [k, initial[k] === null ? "" : String(initial[k])])),
  );
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const row = { ...r } as DeliveryRateRow & Record<string, unknown>;
      for (const [k] of COLUMNS) row[k] = nums[k] === "" ? null : Number(nums[k]);
      await onSave(row);
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={initial.effectiveFrom ? "Edit delivery rates" : "Add delivery rates"}
      className="max-w-2xl"
      description="Leave a value empty when you don't know it; it's treated as unknown, not zero."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy || !r.effectiveFrom}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div className={field}>
          <Label htmlFor="dr-class">Rate class</Label>
          <Select
            id="dr-class"
            value={r.rateClass}
            onChange={(e) =>
              setR({ ...r, rateClass: e.target.value as DeliveryRateRow["rateClass"] })
            }
          >
            {Object.keys(CLASSES).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </div>
        <div className={field}>
          <Label htmlFor="dr-from">From</Label>
          <Input
            id="dr-from"
            type="date"
            value={r.effectiveFrom}
            onChange={(e) => setR({ ...r, effectiveFrom: e.target.value })}
          />
        </div>
        <div className={field}>
          <Label htmlFor="dr-to">To (empty = open)</Label>
          <Input
            id="dr-to"
            type="date"
            value={r.effectiveTo ?? ""}
            onChange={(e) => setR({ ...r, effectiveTo: e.target.value || null })}
          />
        </div>
        {COLUMNS.map(([k, label, unit]) => (
          <div key={k} className={field}>
            <Label htmlFor={`dr-${k}`}>
              {label} ({unit})
            </Label>
            <Input
              id={`dr-${k}`}
              type="number"
              step="any"
              value={nums[k]}
              onChange={(e) => setNums({ ...nums, [k]: e.target.value })}
            />
          </div>
        ))}
        <div className={`${field} sm:col-span-2`}>
          <Label htmlFor="dr-source">Source</Label>
          <Input
            id="dr-source"
            value={r.source}
            onChange={(e) => setR({ ...r, source: e.target.value })}
          />
        </div>
        <label className="flex items-center gap-2 self-end text-sm">
          <input
            type="checkbox"
            checked={r.verified}
            onChange={(e) => setR({ ...r, verified: e.target.checked })}
          />
          Verified
        </label>
        <div className={`${field} sm:col-span-3`}>
          <Label htmlFor="dr-url">Source URL</Label>
          <Input
            id="dr-url"
            type="url"
            value={r.sourceUrl ?? ""}
            onChange={(e) => setR({ ...r, sourceUrl: e.target.value || null })}
          />
        </div>
      </div>
    </Dialog>
  );
}

export function DeliverySettings() {
  const rateClass = useSetting("delivery.rateClass");
  const plan = useSetting("account.plan");
  const rates = useSetting("delivery.rates");
  const [editing, setEditing] = useState<{ index: number | null; row: DeliveryRateRow } | null>(
    null,
  );
  const rows = rates.value ?? [];
  const cls = rateClass.value ?? "R1";
  const save = (index: number | null, row: DeliveryRateRow) => {
    const next = [...rows];
    if (index === null) next.push(row);
    else next[index] = row;
    next.sort(
      (a, b) =>
        a.rateClass.localeCompare(b.rateClass) || a.effectiveFrom.localeCompare(b.effectiveFrom),
    );
    return rates.save(next);
  };
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <SettingCard
          title="Rate class"
          description="Printed on the Hydro One bill; picks the delivery rates below."
          isDefault={rateClass.isDefault}
          updated={rateClass.updated}
          onReset={rateClass.reset}
        >
          <div className={field}>
            <Label htmlFor="rate-class" className="flex items-center gap-1">
              Class <InfoTip term="rateClass" />
            </Label>
            <Select
              id="rate-class"
              value={cls}
              onChange={(e) => rateClass.save(e.target.value as typeof cls)}
            >
              {Object.entries(CLASSES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </div>
        </SettingCard>
        <SettingCard
          title="Account plan"
          description="The plan the account is billed on; estimated energy uses its prices."
          isDefault={plan.isDefault}
          updated={plan.updated}
          onReset={plan.reset}
        >
          <div className={field}>
            <Label htmlFor="account-plan" className="flex items-center gap-1">
              Plan <InfoTip term="accountPlan" />
            </Label>
            <Select
              id="account-plan"
              value={plan.value ?? "tou"}
              onChange={(e) => plan.save(e.target.value as keyof typeof PLANS)}
            >
              {Object.entries(PLANS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </div>
        </SettingCard>
      </div>

      <SettingCard
        title="Delivery rates"
        description={
          <span className="flex items-center gap-1">
            Used for estimated costs when there are fewer than 3 bills to fit to.{" "}
            <InfoTip term="deliveryRates" />
          </span>
        }
        isDefault={rates.isDefault}
        updated={rates.updated}
        onReset={rates.reset}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums" aria-label="Delivery rates">
            <thead>
              <tr className="text-muted-foreground text-left text-xs">
                <th className="py-2 pr-2 font-normal">Class · dates</th>
                {COLUMNS.map(([k, label, unit]) => (
                  <th key={k} className="px-2 py-2 text-right font-normal">
                    {label}
                    <span className="block">{unit}</span>
                  </th>
                ))}
                <th className="py-2 pl-2 font-normal">Source</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr
                  key={`${r.rateClass}-${r.effectiveFrom}`}
                  className={r.rateClass === cls ? "border-t" : "text-muted-foreground border-t"}
                  data-testid="delivery-rate-row"
                >
                  <td className="py-1.5 pr-2 whitespace-nowrap">
                    <b>{r.rateClass}</b> {r.effectiveFrom} → {r.effectiveTo ?? "open"}
                    {r.verified ? null : (
                      <Badge variant="warning" className="ml-1">
                        unverified
                      </Badge>
                    )}
                  </td>
                  {COLUMNS.map(([k]) => (
                    <td key={k} className="px-2 py-1.5 text-right">
                      {fmtVal(r[k])}
                    </td>
                  ))}
                  <td className="py-1.5 pl-2 text-xs whitespace-nowrap" title={r.source}>
                    {r.sourceUrl ? (
                      <a
                        href={r.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline underline-offset-4"
                      >
                        Source <ExternalLink className="inline size-3" />
                      </a>
                    ) : r.source ? (
                      <span className="underline decoration-dotted">Source</span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-1.5 pl-2 whitespace-nowrap">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Edit ${r.rateClass} from ${r.effectiveFrom}`}
                      onClick={() => setEditing({ index: i, row: r })}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete ${r.rateClass} from ${r.effectiveFrom}`}
                      onClick={() => rates.save(rows.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setEditing({ index: null, row: blank(cls) })}
          >
            <Plus /> Add rates
          </Button>
          <p className={hint}>
            New rates usually start on January 1 or May 1; check hydroone.com/rates and the OEB rate
            order.
          </p>
        </div>
      </SettingCard>
      {editing ? (
        <RowDialog
          initial={editing.row}
          onSave={(row) => save(editing.index, row)}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}
