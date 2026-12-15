import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { LoadError, Loading } from "@/components/empty";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { api, type SensorView } from "@/lib/api";
import { invalidateData, q } from "@/lib/queries";
import { useSetting } from "@/lib/settings";
import { field, hint, SettingCard } from "./common";

function InstanceName() {
  const s = useSetting("instance.name");
  const [draft, setDraft] = useState<string | null>(null);
  if (!s.loaded) return <Loading />;
  const v = draft ?? s.value ?? "";
  return (
    <SettingCard
      title="Instance name"
      description="Shown in backup file names. Factory reset asks you to type it."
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
        <div className={field}>
          <Label htmlFor="instance-name">Name</Label>
          <Input
            id="instance-name"
            className="w-64"
            value={v}
            maxLength={40}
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

function LocationSetting() {
  const s = useSetting("location");
  const [draft, setDraft] = useState<{ city: string; latitude: string; longitude: string } | null>(
    null,
  );
  if (!s.loaded || !s.value) return <Loading />;
  const cur = draft ?? {
    city: s.value.city ?? "",
    latitude: s.value.latitude?.toString() ?? "",
    longitude: s.value.longitude?.toString() ?? "",
  };
  const num = (x: string) => (x.trim() === "" ? null : Number(x));
  return (
    <SettingCard
      title="Location"
      description="For the weather comparison in a later phase. Optional; nothing is looked up yet."
      isDefault={s.isDefault}
      updated={s.updated}
      onReset={() => s.reset().then(() => setDraft(null))}
    >
      <form
        className="grid gap-3 sm:grid-cols-[1fr_10rem_10rem_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          void s
            .save({
              city: cur.city.trim() || null,
              latitude: num(cur.latitude),
              longitude: num(cur.longitude),
            })
            .then(() => setDraft(null));
        }}
      >
        <div className={field}>
          <Label htmlFor="loc-city">City</Label>
          <Input
            id="loc-city"
            value={cur.city}
            onChange={(e) => setDraft({ ...cur, city: e.target.value })}
          />
        </div>
        <div className={field}>
          <Label htmlFor="loc-lat">Latitude</Label>
          <Input
            id="loc-lat"
            type="number"
            step="0.0001"
            min={-90}
            max={90}
            value={cur.latitude}
            onChange={(e) => setDraft({ ...cur, latitude: e.target.value })}
          />
        </div>
        <div className={field}>
          <Label htmlFor="loc-lon">Longitude</Label>
          <Input
            id="loc-lon"
            type="number"
            step="0.0001"
            min={-180}
            max={180}
            value={cur.longitude}
            onChange={(e) => setDraft({ ...cur, longitude: e.target.value })}
          />
        </div>
        <Button type="submit" disabled={draft === null || s.saving}>
          Save
        </Button>
      </form>
    </SettingCard>
  );
}

function CompleteThreshold() {
  const s = useSetting("plans.completeThreshold");
  const [draft, setDraft] = useState<string | null>(null);
  if (!s.loaded || s.value === undefined) return <Loading />;
  const v = draft ?? String(Math.round(s.value * 100));
  return (
    <SettingCard
      title="Complete month"
      description="A month counts as complete, and goes into plan totals and the cheapest-plan pick, when at least this share of its hours has a counted reading."
      isDefault={s.isDefault}
      updated={s.updated}
      onReset={() => s.reset().then(() => setDraft(null))}
    >
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void s.save(Number(v) / 100).then(() => setDraft(null));
        }}
      >
        <div className={field}>
          <Label htmlFor="complete-pct">Minimum coverage (%)</Label>
          <Input
            id="complete-pct"
            type="number"
            min={50}
            max={100}
            step={1}
            className="w-32"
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

export function GeneralSettings() {
  return (
    <div className="grid gap-4">
      <InstanceName />
      <CompleteThreshold />
      <LocationSetting />
    </div>
  );
}

// ── Sensors ─────────────────────────────────────────────────────────────────────────────

const SENSOR_FIELDS: {
  key: keyof SensorView["settings"];
  label: string;
  help: string;
  step: string;
  min: number;
}[] = [
  {
    key: "calibrationFactor",
    label: "Calibration factor",
    help: "Calibrated = Adjusted × this. Compare a month with the Hydro One meter to set it (e.g. 1.04 if the clamp reads 4 % low).",
    step: "0.001",
    min: 0.001,
  },
  {
    key: "voltage",
    label: "Voltage (V)",
    help: "What the Efergy hub was set to.",
    step: "1",
    min: 1,
  },
  {
    key: "dropoutMinHours",
    label: "Dropout: minimum zero run (h)",
    help: "This many 0.00 hours in a row are treated as the sensor dropping out, not real zero use.",
    step: "1",
    min: 1,
  },
  {
    key: "edgeFactor",
    label: "Suspect edge factor",
    help: "An hour next to a gap is left out when below this × the month's 5th-percentile hour.",
    step: "0.05",
    min: 0,
  },
  {
    key: "outlierK",
    label: "Outlier threshold (MADs)",
    help: "An hour this many median absolute deviations above its hour-of-day median is flagged.",
    step: "0.5",
    min: 0.5,
  },
  {
    key: "serviceAmps",
    label: "Service size (A)",
    help: "Hours above what the service can carry are flagged as impossible.",
    step: "1",
    min: 1,
  },
];

function SensorCard({ s }: { s: SensorView }) {
  const all = useQuery(q.sensors());
  // A sub-unit on a shared meter can't be calibrated against that meter (it measures more).
  const subUnitOnMeter =
    s.kind === "ct" &&
    s.settings.role === "sub_unit" &&
    !!all.data?.sensors.some((x) => x.kind === "meter");
  const fields = SENSOR_FIELDS.filter((f) => !(subUnitOnMeter && f.key === "calibrationFactor"));
  const [name, setName] = useState(s.name);
  const [vals, setVals] = useState<Record<string, string>>(() =>
    Object.fromEntries(SENSOR_FIELDS.map((f) => [f.key, String(s.settings[f.key])])),
  );
  const [clock, setClock] = useState(s.settings.clockMode);
  const [offsetH, setOffsetH] = useState(String((s.settings.clockOffsetMinutes ?? -240) / 60));
  const save = useMutation({
    mutationFn: () =>
      api.patch(`/api/sensors/${s.id}`, {
        name,
        settings: {
          clockMode: clock,
          clockOffsetMinutes: clock === "fixed_offset" ? Math.round(Number(offsetH) * 60) : null,
          ...Object.fromEntries(SENSOR_FIELDS.map((f) => [f.key, Number(vals[f.key])])),
        },
      }),
    onSuccess: async () => {
      toast.success("Sensor saved; its data was re-derived");
      await invalidateData();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <SettingCard
      title={`${s.name} (${s.externalId})`}
      description={`${s.kind === "ct" ? "Efergy CT clamp" : "Hydro One meter"}. Saving re-derives this sensor's readings and data-quality findings from the raw rows.`}
    >
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className={field}>
          <Label htmlFor={`s${s.id}-name`}>Name</Label>
          <Input id={`s${s.id}-name`} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className={field}>
          <Label htmlFor={`s${s.id}-clock`}>Device clock</Label>
          <Select
            id={`s${s.id}-clock`}
            value={clock}
            onChange={(e) => setClock(e.target.value as typeof clock)}
          >
            <option value="device_standard_time">
              Standard time all year (never changed for DST)
            </option>
            <option value="local_with_dst">Local time, follows DST</option>
            <option value="fixed_offset">A fixed UTC offset all year</option>
          </Select>
          <p className={hint}>
            Decides which hours are on-, mid- or off-peak. Data Health's clock check against the
            meter suggests one.
          </p>
        </div>
        {clock === "fixed_offset" ? (
          <div className={field}>
            <Label htmlFor={`s${s.id}-offset`}>UTC offset (hours)</Label>
            <Input
              id={`s${s.id}-offset`}
              type="number"
              step="0.5"
              min={-12}
              max={14}
              value={offsetH}
              onChange={(e) => setOffsetH(e.target.value)}
            />
            <p className={hint}>
              −4 = UTC−04:00 (a clock left on daylight time), −5 = standard time.
            </p>
          </div>
        ) : null}
        {subUnitOnMeter ? (
          <p className={`${hint} sm:col-span-2`} data-testid="calibration-hidden">
            Calibration against the meter doesn't apply: this clamp is a sub-unit (the coach house)
            on a shared meter that also measures the main house. The clock check on Data Health
            still works.
          </p>
        ) : null}
        {fields.map((f) => (
          <div key={f.key} className={field}>
            <Label htmlFor={`s${s.id}-${f.key}`}>{f.label}</Label>
            <Input
              id={`s${s.id}-${f.key}`}
              type="number"
              step={f.step}
              min={f.min}
              value={vals[f.key]}
              onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}
            />
            <p className={hint}>{f.help}</p>
          </div>
        ))}
        <div className="sm:col-span-2">
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save sensor"}
          </Button>
        </div>
      </form>
    </SettingCard>
  );
}

export function SensorSettings() {
  const r = useQuery(q.sensors());
  if (r.isPending) return <Loading />;
  if (r.isError) return <LoadError error={r.error} />;
  if (!r.data.sensors.length)
    return <p className="text-muted-foreground text-sm">No sensors yet: import a file first.</p>;
  return (
    <div className="grid gap-4">
      {r.data.sensors.map((s) => (
        <SensorCard key={s.id} s={s} />
      ))}
    </div>
  );
}
