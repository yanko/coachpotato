/**
 * The global data layer (SPEC §4.9): raw → cleaned → adjusted → calibrated (default). Kept in
 * localStorage and sent as `?layer=` to every analytics request. Data Health ignores it.
 */
import { useSyncExternalStore } from "react";
import { GLOSSARY, type Term } from "./glossary";

export const LAYERS = ["raw", "cleaned", "adjusted", "calibrated"] as const;
export type Layer = (typeof LAYERS)[number];
export const DEFAULT_LAYER: Layer = "calibrated";

/** Labels here; the explanations live in the glossary (`help` is its short text). */
export const LAYER_INFO: Record<Layer, { label: string; term: Term; help: string }> = {
  raw: { label: "Raw", term: "layerRaw", help: GLOSSARY.layerRaw.short },
  cleaned: { label: "Cleaned", term: "layerCleaned", help: GLOSSARY.layerCleaned.short },
  adjusted: { label: "Adjusted", term: "layerAdjusted", help: GLOSSARY.layerAdjusted.short },
  calibrated: {
    label: "Calibrated",
    term: "layerCalibrated",
    help: GLOSSARY.layerCalibrated.short,
  },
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
