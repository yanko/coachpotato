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

/** Shown next to Calibrated while every sensor's factor is 1: the two layers are the same. */
export const CALIBRATED_IS_ADJUSTED = "same as Adjusted (factor 1)";

/** True when calibration changes nothing: there are sensors and every factor is 1. */
export function calibrationIsIdentity(
  sensors: readonly { settings: { calibrationFactor: number } }[] | undefined,
): boolean {
  return !!sensors?.length && sensors.every((s) => s.settings.calibrationFactor === 1);
}

/** A layer's label; Calibrated says it's the same as Adjusted when every factor is 1. */
export function layerLabel(l: Layer, identity: boolean): string {
  return l === "calibrated" && identity
    ? `${LAYER_INFO.calibrated.label} · ${CALIBRATED_IS_ADJUSTED}`
    : LAYER_INFO[l].label;
}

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
