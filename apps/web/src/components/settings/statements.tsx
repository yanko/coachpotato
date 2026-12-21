/** Settings → Statements (SPEC §4.16 TS-9). Personal values never appear in server logs. */
import { useState } from "react";
import { Loading } from "@/components/empty";
import { InfoTip } from "@/components/info-tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useSetting } from "@/lib/settings";
import { field, hint, SettingCard } from "./common";

function TextSetting({
  k,
  title,
  description,
  id,
  multiline,
  maxLength,
}: {
  k:
    | "statements.issuerName"
    | "statements.issuerAddress"
    | "statements.issuerContact"
    | "statements.tenantName"
    | "statements.tenantUnit"
    | "statements.tenantAddress"
    | "statements.payment"
    | "statements.basis"
    | "statements.hstNumber"
    | "statements.prefix";
  title: string;
  description: string;
  id: string;
  multiline?: boolean;
  maxLength?: number;
}) {
  const s = useSetting(k);
  const [draft, setDraft] = useState<string | null>(null);
  if (!s.loaded) return <Loading />;
  const v = draft ?? s.value ?? "";
  return (
    <SettingCard
      title={title}
      description={description}
      isDefault={s.isDefault}
      updated={s.updated}
      onReset={() => s.reset().then(() => setDraft(null))}
    >
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void s.save(v).then(() => setDraft(null));
        }}
      >
        <div className={multiline ? "w-full space-y-1" : field}>
          <Label htmlFor={id}>{title}</Label>
          {multiline ? (
            <textarea
              id={id}
              rows={3}
              className="border-input bg-background w-full rounded-md border px-3 py-2 text-sm"
              value={v}
              maxLength={maxLength}
              onChange={(e) => setDraft(e.target.value)}
            />
          ) : (
            <Input
              id={id}
              className="w-72"
              value={v}
              maxLength={maxLength}
              onChange={(e) => setDraft(e.target.value)}
            />
          )}
        </div>
        <Button type="submit" disabled={draft === null || s.saving}>
          Save
        </Button>
      </form>
    </SettingCard>
  );
}

function DueDays() {
  const s = useSetting("statements.dueDays");
  const [draft, setDraft] = useState<string | null>(null);
  if (!s.loaded || s.value === undefined) return <Loading />;
  const v = draft ?? String(s.value);
  return (
    <SettingCard
      title="Due days"
      description="Days after issue when payment is due"
      isDefault={s.isDefault}
      updated={s.updated}
      onReset={() => s.reset().then(() => setDraft(null))}
    >
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void s.save(Number(v)).then(() => setDraft(null));
        }}
      >
        <div className={field}>
          <Label htmlFor="stmt-due">Days</Label>
          <Input
            id="stmt-due"
            type="number"
            min={0}
            max={120}
            className="w-28"
            value={v}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={draft === null || s.saving}>
          Save
        </Button>
      </form>
    </SettingCard>
  );
}

function HstMode() {
  const s = useSetting("statements.hstMode");
  if (!s.loaded || s.value === undefined) return <Loading />;
  return (
    <SettingCard
      title="HST on the statement"
      description="Pass-through recovers Hydro One's HST; charged shows HST as a landlord line"
      isDefault={s.isDefault}
      updated={s.updated}
      onReset={() => s.reset()}
    >
      <div className={field}>
        <div className="flex items-center gap-1">
          <Label htmlFor="stmt-hst-mode">Mode</Label>
          <InfoTip term="tenantHst" />
        </div>
        <Select
          id="stmt-hst-mode"
          value={s.value}
          onChange={(e) => void s.save(e.target.value as "pass_through" | "charged")}
        >
          <option value="pass_through">
            Pass-through (HST paid to Hydro One, recovered at cost)
          </option>
          <option value="charged">Charged (HST line with registration number)</option>
        </Select>
        <p className={hint}>Issuing needs an issuer name and a tenant name.</p>
      </div>
    </SettingCard>
  );
}

export function StatementSettings() {
  return (
    <div className="grid gap-4">
      <TextSetting
        k="statements.issuerName"
        id="stmt-issuer-name"
        title="Issuer name"
        description="Landlord or property name on the statement"
        maxLength={120}
      />
      <TextSetting
        k="statements.issuerAddress"
        id="stmt-issuer-address"
        title="Issuer address"
        description="Mailing address shown in the From block"
        multiline
        maxLength={500}
      />
      <TextSetting
        k="statements.issuerContact"
        id="stmt-issuer-contact"
        title="Issuer contact"
        description="Email or phone on the statement"
        maxLength={200}
      />
      <TextSetting
        k="statements.tenantName"
        id="stmt-tenant-name"
        title="Tenant name"
        description="Who the statement is addressed to"
        maxLength={120}
      />
      <TextSetting
        k="statements.tenantUnit"
        id="stmt-tenant-unit"
        title="Tenant unit"
        description="Unit label, e.g. Coach house"
        maxLength={80}
      />
      <TextSetting
        k="statements.tenantAddress"
        id="stmt-tenant-address"
        title="Tenant address"
        description="Address shown in the To block"
        multiline
        maxLength={500}
      />
      <DueDays />
      <TextSetting
        k="statements.payment"
        id="stmt-payment"
        title="Payment instructions"
        description="How the tenant should pay"
        multiline
        maxLength={2000}
      />
      <TextSetting
        k="statements.basis"
        id="stmt-basis"
        title="Basis"
        description="Short description of how the share is calculated"
        multiline
        maxLength={500}
      />
      <HstMode />
      <TextSetting
        k="statements.hstNumber"
        id="stmt-hst-number"
        title="HST registration number"
        description="Shown when HST mode is Charged"
        maxLength={40}
      />
      <TextSetting
        k="statements.prefix"
        id="stmt-prefix"
        title="Number prefix"
        description="Prefix for statement numbers (e.g. CP-2026-001)"
        maxLength={12}
      />
    </div>
  );
}
