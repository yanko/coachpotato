import { describe, expect, it } from "vitest";
import { provenanceShown } from "../src/lib/provenance.ts";

describe("Coach headline provenance (v0.6.1)", () => {
  it("reads Mostly billed from 50 % up to just under 100 % billed", () => {
    expect(provenanceShown("estimated", 0.62)).toEqual({
      shown: "mostly-billed",
      label: "Mostly billed · 62%",
    });
    expect(provenanceShown("estimated", 0.5).shown).toBe("mostly-billed");
    expect(provenanceShown("estimated", 0.999).label).toBe("Mostly billed · 99%");
  });
  it("stays Estimated under 50 %, Billed at 100 %, and as given without a share", () => {
    expect(provenanceShown("estimated", 0.49)).toEqual({ shown: "estimated", label: "Estimated" });
    expect(provenanceShown("estimated", 0)).toEqual({ shown: "estimated", label: "Estimated" });
    expect(provenanceShown("billed", 1)).toEqual({ shown: "billed", label: "Billed" });
    expect(provenanceShown("estimated")).toEqual({ shown: "estimated", label: "Estimated" });
    expect(provenanceShown("measured", 0.7)).toEqual({ shown: "measured", label: "Measured" });
  });
});
