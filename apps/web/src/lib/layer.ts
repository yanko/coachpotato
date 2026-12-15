/**
 * The global data layer (SPEC §4.9): raw → cleaned → adjusted → calibrated (default). Kept in
 * localStorage and sent as `?layer=` to every analytics request. Data Health ignores it.
 */
import { useSyncExternalStore } from "react";

export const LAYERS = ["raw", "cleaned", "adjusted", "calibrated"] as const;
export type Layer = (typeof LAYERS)[number];
export const DEFAULT_LAYER: Layer = "calibrated";

export const LAYER_INFO: Record<Layer, { label: string; help: string }> = {
  raw: { label: "Raw", help: "Every reading as imported, problems and all; gaps stay missing." },
  cleaned: { label: "Cleaned", help: "Duplicates resolved; dropouts and suspect hours left out." },
  adjusted: { label: "Adjusted", help: "Cleaned, plus your overrides." },
  calibrated: { label: "Calibrated", help: "Adjusted, times the sensor's calibration factor." },
};

const KEY = "coachpotato-layer";
const listeners = new Set<() => void>();

function read(): Layer {
  const v = localStorage.getItem(KEY);
  return (LAYERS as readonly string[]).includes(v ?? "") ? (v as Layer) : DEFAULT_LAYER;
}

export function setLayer(l: Layer) {
  localStorage.setItem(KEY, l);
  for (const f of listeners) f();
}

export function useLayer(): Layer {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    read,
    () => DEFAULT_LAYER,
  );
}
