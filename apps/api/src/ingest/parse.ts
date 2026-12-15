/** Turn an uploaded file into rows keyed for the DB (ING-1..3). */
import {
  detectFileKind,
  type EspiBill,
  type EspiTou,
  type Granularity,
  parseEfergyCsv,
  parseEspi,
  parseXlsxHourly,
  RetailCustomerError,
} from "@coachpotato/core";

export type SourceKind = "efergy" | "xlsx" | "hydro_one_meter";
export type FileKindKnown = "efergy_csv" | "xlsx" | "espi_xml";

export interface KeyedRow {
  /** 1-based line (CSV) or row (xlsx) or reading index (ESPI). */
  line: number;
  sensorExternalId: string;
  /** Device-local text for Efergy/xlsx; UTC ISO instant for Green Button. */
  periodKey: string;
  kwh: number;
  /** Green Button extras, stored as raw_rows.extra_json. */
  extra?: RowExtra;
}

/** c: utility cost CAD, t: TOU code (1 on, 2 mid, 3 off), q: ESPI ReadingQuality. */
export interface RowExtra {
  c: number | null;
  t: number | null;
  q: number | null;
}

const TOU_CODE: Record<EspiTou, number> = { on: 1, mid: 2, off: 3 };

export interface ParsedUpload {
  kind: FileKindKnown;
  source: SourceKind;
  granularity: Granularity;
  sensorKind: "ct" | "meter";
  rows: KeyedRow[];
  errors: { line: number; message: string }[];
  skippedRows: number;
  /** Utility bills (Green Button UsageSummary). */
  bills?: EspiBill[];
}

export class UploadError extends Error {
  readonly statusCode = 422;
}

/** A file Coach Potato refuses to keep any trace of beyond its name (customer information). */
export class RefusedFileError extends UploadError {}

export const DEFAULT_METER_SENSOR = "hydro_one_meter";

/**
 * @param defaultCtSensor the sensor an xlsx is assigned to when none is given; the caller passes
 *   the only CT sensor in the DB, or undefined when there are none or several.
 */
export async function parseUpload(
  bytes: Uint8Array,
  opts: { sensor?: string; defaultCtSensor?: string },
): Promise<ParsedUpload> {
  const kind = detectFileKind(bytes);
  switch (kind) {
    case "efergy_csv": {
      const r = parseEfergyCsv(bytes);
      if (opts.sensor && !r.sensorIds.includes(opts.sensor)) {
        throw new UploadError(
          `The file's sensor ${r.sensorIds.join(", ")} doesn't match the chosen sensor ${opts.sensor}`,
        );
      }
      return {
        kind,
        source: "efergy",
        granularity: r.granularity,
        sensorKind: "ct",
        rows: r.rows.map((x) => ({
          line: x.line,
          sensorExternalId: x.sensorId,
          periodKey: x.deviceText,
          kwh: x.kwh,
        })),
        errors: r.errors,
        skippedRows: 0,
      };
    }
    case "xlsx": {
      const sensor = opts.sensor ?? opts.defaultCtSensor;
      if (!sensor) {
        throw new UploadError(
          "An xlsx has no sensor ID: choose the sensor it belongs to (import an Efergy CSV first, or pass `sensor`)",
        );
      }
      const r = await parseXlsxHourly(bytes);
      return {
        kind,
        source: "xlsx",
        granularity: "hour",
        sensorKind: "ct",
        rows: r.rows.map((x) => ({
          line: x.row,
          sensorExternalId: sensor,
          periodKey: x.deviceText,
          kwh: x.kwh,
        })),
        errors: r.errors.map((e) => ({ line: e.row, message: e.message })),
        skippedRows: r.skippedRows.length,
      };
    }
    case "espi_xml": {
      let r: ReturnType<typeof parseEspi>;
      try {
        r = parseEspi(bytes);
      } catch (e) {
        if (e instanceof RetailCustomerError) throw new RefusedFileError(e.message);
        throw new UploadError((e as Error).message);
      }
      const nonHourly = r.readings.find((x) => x.durationS !== 3600);
      if (nonHourly) {
        throw new UploadError(
          `Only hourly Green Button intervals are supported (found ${nonHourly.durationS} s at ${nonHourly.startUtc})`,
        );
      }
      const sensor = opts.sensor ?? DEFAULT_METER_SENSOR;
      return {
        kind,
        source: "hydro_one_meter",
        granularity: "hour",
        sensorKind: "meter",
        rows: r.readings.map((x, i) => ({
          line: i + 1,
          sensorExternalId: sensor,
          periodKey: x.startUtc,
          kwh: x.kwh,
          extra:
            x.costCad === null && x.tou === null && x.quality === null
              ? undefined
              : { c: x.costCad, t: x.tou === null ? null : TOU_CODE[x.tou], q: x.quality },
        })),
        errors: r.errors.map((message) => ({ line: 0, message })),
        skippedRows: 0,
        bills: r.bills,
      };
    }
    default:
      throw new UploadError(
        "Unrecognised file: expected an Efergy CSV, an xlsx or Green Button XML",
      );
  }
}
