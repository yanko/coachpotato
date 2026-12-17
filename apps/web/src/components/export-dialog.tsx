/** Excel export (SPEC ING-9): range, layer, basis and prices → GET /api/export/xlsx. */

import { useQuery } from "@tanstack/react-query";
import { FileSpreadsheet } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { calibrationIsIdentity, LAYERS, type Layer, layerLabel, useLayer } from "@/lib/layer";
import { q } from "@/lib/queries";

export function ExportButton({ first, last }: { first?: string; last?: string }) {
  const global = useLayer();
  const identity = calibrationIsIdentity(useQuery(q.sensors()).data?.sensors);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({
    from: first?.slice(0, 10) ?? "",
    to: last?.slice(0, 10) ?? "",
    layer: global as Layer,
    basis: "measured",
    prices: "current",
  });
  const p = new URLSearchParams({ layer: f.layer, basis: f.basis, prices: f.prices });
  if (f.from) p.set("from", `${f.from} 00:00`);
  if (f.to) p.set("to", `${f.to} 23:00`);
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setF((x) => ({ ...x, layer: global }));
          setOpen(true);
        }}
      >
        <FileSpreadsheet /> Export to Excel
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Export to Excel"
        description="An .xlsx with Hourly (the old Sense layout, corrected), Rates, Monthly, Plans and Data Quality sheets. Values only, no formulas; the same numbers as these pages."
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button asChild>
              <a href={`/api/export/xlsx?${p}`} download onClick={() => setOpen(false)}>
                Download
              </a>
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="ex-from">From (date)</Label>
            <Input
              id="ex-from"
              type="date"
              value={f.from}
              onChange={(e) => setF({ ...f, from: e.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ex-to">To (date, included)</Label>
            <Input
              id="ex-to"
              type="date"
              value={f.to}
              onChange={(e) => setF({ ...f, to: e.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ex-layer">Data layer</Label>
            <Select
              id="ex-layer"
              value={f.layer}
              onChange={(e) => setF({ ...f, layer: e.target.value as Layer })}
            >
              {LAYERS.map((l) => (
                <option key={l} value={l}>
                  {layerLabel(l, identity)}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ex-basis">Hours priced</Label>
            <Select
              id="ex-basis"
              value={f.basis}
              onChange={(e) => setF({ ...f, basis: e.target.value })}
            >
              <option value="measured">Measured (counted hours)</option>
              <option value="cleaned">Cleaned (incl. suspect edges)</option>
            </Select>
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="ex-prices">Prices</Label>
            <Select
              id="ex-prices"
              value={f.prices}
              onChange={(e) => setF({ ...f, prices: e.target.value })}
            >
              <option value="current">Current prices for every hour</option>
              <option value="historical">The prices in effect each hour</option>
            </Select>
          </div>
        </div>
      </Dialog>
    </>
  );
}
