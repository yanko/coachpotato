import { describe, expect, it } from "vitest";
import { calibrationIsIdentity, layerLabel } from "../src/lib/layer.ts";

const sensor = (calibrationFactor: number) => ({ settings: { calibrationFactor } });

describe("Calibrated layer label (v0.6.1)", () => {
  it("says it's the same as Adjusted while every factor is 1", () => {
    expect(calibrationIsIdentity([sensor(1), sensor(1)])).toBe(true);
    expect(layerLabel("calibrated", true)).toBe("Calibrated · same as Adjusted (factor 1)");
    expect(layerLabel("adjusted", true)).toBe("Adjusted");
  });
  it("is plain Calibrated when any factor differs, or before there are sensors", () => {
    expect(calibrationIsIdentity([sensor(1), sensor(1.04)])).toBe(false);
    expect(calibrationIsIdentity([])).toBe(false);
    expect(calibrationIsIdentity(undefined)).toBe(false);
    expect(layerLabel("calibrated", false)).toBe("Calibrated");
  });
});
