import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { LoadError, Loading } from "@/components/empty";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fmtDate } from "@/lib/format";
import { q } from "@/lib/queries";
import { useSetting } from "@/lib/settings";
import { field, SettingCard } from "./common";

export function HolidaySettings() {
  const y = new Date().getFullYear();
  const [span, setSpan] = useState({ from: y - 1, to: y + 1 });
  const list = useQuery(q.holidays(span.from, span.to));
  const removed = useSetting("holidays.removed");
  const extra = useSetting("holidays.extra");
  const [add, setAdd] = useState({ date: "", name: "" });
  if (list.isPending || !removed.value || !extra.value) return <Loading />;
  if (list.isError) return <LoadError error={list.error} />;
  const removedList = removed.value;
  const extraList = extra.value;
  const removedSet = new Set(removed.value);
  const toggle = (d: string) =>
    void removed.save(
      removedSet.has(d) ? removedList.filter((x) => x !== d) : [...removedList, d].sort(),
    );
  return (
    <div className="grid gap-4">
      <SettingCard
        title="Holidays"
        description="Holidays are off-peak all day for TOU and priced like weekends for ULO. The OEB list is built in, with weekend holidays moved to the observed weekday; untick one to price it as a normal day."
        isDefault={removed.isDefault && extra.isDefault}
      >
        <div className="mb-3 flex flex-wrap items-end gap-2">
          {(["from", "to"] as const).map((k) => (
            <div key={k} className={field}>
              <Label htmlFor={`hol-${k}`} className="text-xs">
                {k === "from" ? "From year" : "To year"}
              </Label>
              <Input
                id={`hol-${k}`}
                type="number"
                min={2000}
                max={2100}
                className="w-28"
                value={span[k]}
                onChange={(e) => setSpan({ ...span, [k]: Number(e.target.value) })}
              />
            </div>
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label="Holidays">
            <thead>
              <tr className="text-muted-foreground text-left text-xs">
                <th className="py-1.5 pr-3 font-medium">Priced on</th>
                <th className="py-1.5 pr-3 font-medium">Holiday</th>
                <th className="py-1.5 pr-3 font-medium">Source</th>
                <th className="py-1.5 pr-3 font-medium">Holiday pricing</th>
              </tr>
            </thead>
            <tbody>
              {list.data.holidays.map((h) => (
                <tr key={`${h.source}${h.observed}${h.name}`} className="border-t">
                  <td className="py-1.5 pr-3 whitespace-nowrap">
                    {fmtDate(h.observed)}
                    {h.observed !== h.date ? (
                      <span className="text-muted-foreground block text-xs">
                        falls on {fmtDate(h.date)}
                      </span>
                    ) : null}
                  </td>
                  <td className="py-1.5 pr-3">{h.name}</td>
                  <td className="py-1.5 pr-3">
                    {h.source === "oeb" ? (
                      <Badge variant="outline">OEB</Badge>
                    ) : (
                      <Badge variant="secondary">Added</Badge>
                    )}
                  </td>
                  <td className="py-1.5 pr-3">
                    {h.source === "oeb" ? (
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={!h.removed}
                          onChange={() => toggle(h.observed)}
                          disabled={removed.saving}
                        />
                        {h.removed ? "Normal day" : "Holiday"}
                      </label>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Remove ${h.name}`}
                        onClick={() =>
                          void extra.save(extraList.filter((x) => x.date !== h.observed))
                        }
                      >
                        <Trash2 /> Remove
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SettingCard>
      <SettingCard
        title="Add a holiday"
        description="A day your utility prices as a holiday that isn't on the OEB list."
      >
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void extra
              .save(
                [...extraList, { date: add.date, name: add.name.trim() }].sort((a, b) =>
                  a.date.localeCompare(b.date),
                ),
              )
              .then(() => setAdd({ date: "", name: "" }));
          }}
        >
          <div className={field}>
            <Label htmlFor="hol-date">Date</Label>
            <Input
              id="hol-date"
              type="date"
              value={add.date}
              onChange={(e) => setAdd({ ...add, date: e.target.value })}
              required
            />
          </div>
          <div className={field}>
            <Label htmlFor="hol-name">Name</Label>
            <Input
              id="hol-name"
              value={add.name}
              onChange={(e) => setAdd({ ...add, name: e.target.value })}
              required
            />
          </div>
          <Button type="submit" disabled={!add.date || !add.name.trim() || extra.saving}>
            <Plus /> Add
          </Button>
        </form>
      </SettingCard>
    </div>
  );
}
