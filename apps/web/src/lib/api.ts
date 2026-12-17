/**
 * Typed client for the Coach Potato API. Response shapes come from @coachpotato/core (type-only
 * imports; nothing from core is bundled into the web app).
 */

import type {
  Band,
  CostRow,
  DayPoint,
  DeliveryRateRow,
  HourlyPoint,
  IssueGroup,
  LayerChanges,
  MovedFigure,
  OverrideEffect,
  Overview,
  PlanComparison,
  Provenance,
  QualityClass,
  RateChange,
  RateTemplate,
  ValueCheck,
} from "@coachpotato/core";

export type { CostRow, DeliveryRateRow, MovedFigure, Provenance };

import type { Role, SettingKey, SettingValue } from "@coachpotato/schema";
import { trackRequest } from "./telemetry";

export class ApiError extends Error {
  /** HTTP status; 0 when the request never got an answer (network error). */
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
  /** The server couldn't be reached or a proxy in front of it is failing. */
  get unavailable(): boolean {
    return this.status === 0 || this.status === 502 || this.status === 503 || this.status === 504;
  }
}

let csrfToken: string | null = null;
export const setCsrf = (t: string | null) => {
  csrfToken = t;
};

async function request<T>(method: string, url: string, body?: unknown | FormData): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET" && csrfToken) headers["x-csrf-token"] = csrfToken;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let res: Response;
  const started = performance.now();
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: "same-origin" });
  } catch {
    trackRequest(method, url, 0, performance.now() - started, null);
    throw new ApiError(0, "Server unavailable");
  }
  trackRequest(
    method,
    url,
    res.status,
    performance.now() - started,
    res.headers.get("x-request-id"),
  );
  const text = await res.text();
  let json: unknown = null;
  if (text && res.headers.get("content-type")?.includes("json")) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (!res.ok && (res.status === 502 || res.status === 503 || res.status === 504)) {
    throw new ApiError(res.status, "Server unavailable");
  }
  if (!res.ok) {
    const msg =
      (json as { error?: string; message?: string } | null)?.error ??
      (json as { message?: string } | null)?.message ??
      res.statusText;
    throw new ApiError(res.status, msg);
  }
  return json as T;
}

export const api = {
  get: <T>(url: string) => request<T>("GET", url),
  post: <T>(url: string, body?: unknown) => request<T>("POST", url, body),
  patch: <T>(url: string, body?: unknown) => request<T>("PATCH", url, body),
  put: <T>(url: string, body?: unknown) => request<T>("PUT", url, body),
  del: <T>(url: string) => request<T>("DELETE", url),
  upload: <T>(url: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return request<T>("POST", url, fd);
  },
};

export interface User {
  id: number;
  username: string;
  role: Role;
}
export interface UserRow extends User {
  createdAt: string;
  disabledAt: string | null;
  lockedUntil: string | null;
  lastSeenAt: string | null;
  invitedBy: string | null;
}
export interface InviteRow {
  id: number;
  username: string;
  role: Role;
  createdAt: string;
  expiresAt: string;
  createdBy: string | null;
  expired: boolean;
}
export interface AuthResponse {
  user: User;
  csrfToken: string;
}

export interface SensorView {
  id: number;
  name: string;
  externalId: string;
  kind: "ct" | "meter";
  settings: {
    clockMode: ClockMode;
    clockOffsetMinutes: number | null;
    role: string;
    calibrationFactor: number;
    voltage: number;
    dropoutMinHours: number;
    edgeFactor: number;
    outlierK: number;
    serviceAmps: number;
  };
}

export interface OverviewResponse {
  sensor: SensorView | null;
  overview?: Overview;
  issueGroups?: IssueGroup[];
  conflicts?: number;
  lastImport?: { at: string; filename: string } | null;
  lastHourlyReading?: string | null;
  /** ING-10: the last stored hour per source, and the last import. */
  dataThrough?: {
    clamp: { sensor: string; key: string; startUtc: string } | null;
    meter: { sensor: string; key?: string; startUtc?: string } | null;
    lastImport: { at: string; filename: string } | null;
  };
  /**
   * EFC-10: "account" = the whole Hydro One account (the meter), used whenever a sub-unit clamp
   * has meter data; "sensor" = the sensor's own comparison (for a sub-unit: the fallback).
   */
  costs?: (PlanBrief & { source: "sensor" | "account"; subUnit: boolean }) | null;
}

export type PlanBrief = Pick<
  PlanComparison,
  "pricesAsOf" | "all" | "complete" | "cheapest" | "unpricedKwh"
> & {
  sensorId: number;
  months: { month: string; kwh: number; coverage: number; incomplete: boolean }[];
};

export interface HourlyResponse {
  sensor: SensorView | null;
  from?: string;
  to?: string;
  range?: { first: string; last: string } | null;
  points?: HourlyPoint[];
  bands?: Band[];
}
export interface DailyResponse {
  sensor: SensorView | null;
  days?: DayPoint[];
}
export interface HeatmapResponse {
  sensor: SensorView | null;
  dates?: string[];
  cells?: [number, number, number | null][];
}
export interface CostsResponse {
  sensor: SensorView | null;
  prices?: "current" | "historical";
  comparison?: PlanComparison | null;
}

export interface QualityIssueRow {
  id: number;
  sensorId: number;
  kind: string;
  start: string;
  end: string;
  hours: number;
  kwhAffected: number;
  excluded: boolean;
  detail: string | null;
}
export interface QualitySummaryResponse {
  sensor: SensorView | null;
  overview?: Overview;
  groups?: IssueGroup[];
  issues?: QualityIssueRow[];
  days?: {
    date: string;
    coverage: number;
    kwh: number | null;
    gapHours: number;
    dropoutHours: number;
    excludedHours: number;
  }[];
}

export interface ImportDiff {
  rows: number;
  keys: number;
  new: number;
  identical: number;
  conflicting: number;
  duplicatesInFile: number;
  dropoutHours: number | null;
  gapHours: number | null;
}
export interface ImportResult {
  filename: string;
  sha256: string;
  status: "dry_run" | "imported" | "already_imported" | "rejected";
  kind?: "efergy_csv" | "xlsx" | "espi_xml";
  granularity?: "hour" | "day" | "month";
  sensors?: string[];
  range?: { start: string; end: string };
  diff?: ImportDiff;
  skippedRows?: number;
  errors?: { line: number; message: string }[];
  message?: string;
  conflictSamples?: { sensor: string; periodKey: string; existing: number; incoming: number }[];
  /** ING-10: per-sensor delta (an estimate on a dry run) and its sentence. */
  delta?: ImportDelta[];
  summary?: string;
  /** EFC-9: past months whose coach-house figures this import changed, and why. */
  moved?: MovedFigure[];
  newMonths?: string[];
}
export interface ImportDelta {
  sensor: string;
  granularity: "hour" | "day" | "month";
  new: number;
  changed: number;
  unchanged: number;
  removed: number;
  kwhAdded: number;
  rangeBefore: { start: string; end: string } | null;
  rangeAfter: { start: string; end: string } | null;
  conflictsAdded: number;
  preview: boolean;
}
export interface SourceFile {
  id: number;
  filename: string;
  kind: string;
  granularity: string;
  rangeStart: string;
  rangeEnd: string;
  rowCount: number;
  importedAt: string;
  importedBy: string;
  sensors: string[];
}
export interface InboxStatus {
  enabled: boolean;
  /** Set when INBOX_DIR is configured but can't be used (e.g. not writable); the watcher pauses. */
  problem?: string;
  pollMs: number;
  pending: string[];
  recent: {
    file: string;
    storedAs: string;
    ok: boolean;
    at: string;
    error?: string;
    status?: string;
  }[];
}

// ── Phase 4 ────────────────────────────────────────────────────────────────────────────

export interface SettingView<K extends SettingKey = SettingKey> {
  key: K;
  value: SettingValue<K>;
  isDefault: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}
export type SettingsMap = { [K in SettingKey]: SettingView<K> };

export type PlanId = "tou" | "ulo" | "tiered";
export interface TariffRow {
  id: number;
  plan: PlanId;
  effectiveFrom: string;
  effectiveTo: string | null;
  prices: Record<string, number | null>;
  verified: boolean;
  source: string;
  updatedAt: string;
  updatedBy: string;
}
export interface HolidayRow {
  name: string;
  date: string;
  observed: string;
  source: "oeb" | "extra";
  removed: boolean;
}

export type OverrideOp = "set" | "scale" | "exclude" | "real_zero" | "known_total";
export interface OverrideRow {
  id: number;
  sensorId: number;
  from: string;
  to: string;
  op: OverrideOp;
  value: number | null;
  reason: string;
  createdBy: string;
  createdAt: string;
  revertedAt: string | null;
  revertedBy: string | null;
  effect: OverrideEffect | null;
}
export interface OverridesResponse {
  sensor: SensorView | null;
  overrides: OverrideRow[];
}
export type ChangesResponse = { sensor: SensorView | null } & Partial<LayerChanges>;

export interface BackupInfo {
  filename: string;
  createdAt: string;
  createdBy: string;
  reason:
    | "manual"
    | "nightly"
    | "pre_restore"
    | "pre_reset"
    | "pre_rebuild"
    | "pre_migrate"
    | "pre_clear_data"
    | "pre_reset_all"
    | "cli";
  appVersion: string;
  instanceName: string;
  auditHead: string | null;
  zip: { sha256: string; size: number };
  copiedTo: string | null;
  files: Record<string, { sha256: string; size: number }>;
}
export interface MaintenanceResponse {
  info: {
    instanceName: string;
    appVersion: string;
    migrations: number;
    databaseBytes: number;
    rawFiles: number;
    rawBytes: number;
    backupsDir: string;
    backupCopyDir: string | null;
    nightly: {
      enabled: boolean;
      hour: number;
      keep: number;
      lastLocalDate: string | null;
      lastRun: {
        at: string;
        ok: boolean;
        filename: string | null;
        error: string | null;
        copyError: string | null;
      } | null;
    };
  };
  backups: BackupInfo[];
}

export type { Band, DayPoint, HourlyPoint, IssueGroup, Overview, PlanComparison, QualityClass };

export type ClockMode = "device_standard_time" | "local_with_dst" | "fixed_offset";
export interface Clock {
  mode: ClockMode;
  offsetMinutes?: number | null;
}

export type BillComponent =
  | "offPeak"
  | "midPeak"
  | "onPeak"
  | "ultraLow"
  | "tier1"
  | "tier2"
  | "delivery"
  | "regulatory"
  | "oer"
  | "hst"
  | "totalElectricity"
  | "totalCharges"
  | "amountDue";

export interface Bill {
  sensorId: number;
  periodStart: string;
  periodEnd: string;
  days: number;
  billDate: string | null;
  dueDate: string | null;
  kwh: number | null;
  totalCad: number | null;
  amountDueCad: number | null;
  equalBilling: boolean;
  energyCad: number;
  allInCentsPerKwh: number | null;
  components: Partial<Record<BillComponent, number>>;
  implied: {
    subtotalCad: number;
    oerRate: number | null;
    hstRate: number | null;
    residualCad: number | null;
  };
  lines: { note: string; amountCad: number | null; value: number | null; uom: number | null }[];
  quality: number | null;
  sourceFileId: number;
  filename: string;
}

export interface OffsetCandidate {
  clock: Clock;
  label: string;
  r: number | null;
  n: number;
}

export interface MeterCheck {
  meter: { id: number; name: string; hours: number } | null;
  current: { clock: Clock; label: string; r?: number | null };
  detection?: { candidates: OffsetCandidate[]; best: OffsetCandidate | null; minHours: number };
  suggestion?: OffsetCandidate | null;
  estimated?: {
    hours: number;
    clampMissing: number;
    dates: string[];
    rows: {
      startUtc: string;
      local: string;
      kwh: number;
      clamp: { cls: QualityClass; kwh: number | null } | null;
    }[];
  };
}

export interface PeriodPart {
  kwh: number;
  energyCad: number;
  allInCad: number;
}

export type StatementRow = CostRow;

export interface CoachRates {
  deliveryFixedPerDay: number;
  deliveryCentsPerKwh: number;
  regulatoryCentsPerKwh: number;
}

export type CoachReport =
  | { available: false; reason: string }
  | {
      available: true;
      clamp: { id: number; name: string };
      meter: { id: number; name: string } | null;
      clock: Clock;
      estimate: boolean;
      by: "month" | "bill";
      billsAvailable: boolean;
      /** First and last day with coach-house kWh. */
      dataRange: { from: string; to: string } | null;
      plan: "tou" | "ulo" | "tiered";
      fixedCharge: {
        mode: "not_included" | "kwh_share" | "half" | "fixed_percent" | "none";
        percent: number | null;
      };
      /** EFC-3: how estimated hours get delivery and regulatory rates. */
      rateMethod: "settings" | "fit" | "table";
      rateClass: "UR" | "R1" | "R2";
      rates: CoachRates | null;
      ratesSource: "settings" | "bills" | "table";
      derivedRates: (CoachRates & { deliveryMaxErrorCad: number; bills: number }) | null;
      overlap: {
        hours: number;
        coachKwh: number;
        meterKwh: number;
        kwhShare: number | null;
        energyCostShare: number | null;
      };
      warnings: string[];
      mainHouse: {
        negativeResidualHours: number;
        monthly: {
          month: string;
          meterKwh: number;
          coachKwh: number;
          mainKwh: number;
          estimatedKwh: number;
          unknownHours: number;
        }[];
      } | null;
      statement: { rows: StatementRow[]; total: StatementRow };
    };

export interface KeptItem {
  label: string;
  value: string;
}
export interface RevertItem {
  label: string;
  current: string;
  default: string;
}
export interface DataCounts {
  files: number;
  readings: number;
  rawRows: number;
  bills: number;
  conflicts: number;
  qualityIssues: number;
  overrides: number;
}
export interface ClearDataPreview {
  deleted: DataCounts;
  kept: KeptItem[];
}
export interface ResetAllPreview {
  deleted: DataCounts & { sensors: number };
  reverted: RevertItem[];
  kept: KeptItem[];
  instanceName: string;
}
export interface CleanSlateResult {
  safetyBackup: string;
  deleted: DataCounts;
  kept: KeptItem[];
  reverted?: RevertItem[];
}

// ── Rate sources (SPEC §4.15) ──────────────────────────────────────────────────────────────

export type { RateChange, RateTemplate, ValueCheck };

export interface RateSourceView {
  id: number;
  name: string;
  url: string;
  enabled: boolean;
  version: number;
  template: RateTemplate;
  versions: {
    version: number;
    savedAt: string;
    savedBy: string;
    note: string | null;
    template: RateTemplate;
  }[];
  updatedAt: string;
  updatedBy: string;
}

/** One source's fetch + parse (Test and Check). */
export interface RateRun {
  sourceId: number | null;
  name: string;
  url: string;
  fetchedUrl: string | null;
  ok: boolean;
  error: string | null;
  parse: { ok: boolean; checks: ValueCheck[]; errors: string[] } | null;
  changes: RateChange[];
}

export interface RateCheck {
  checkId: string;
  checkedOn: string;
  sources: (RateRun & { hasChanges: boolean })[];
}

export interface LatestImport {
  latest: { importOrder: number; filename: string; importedAt: string; importedBy: string } | null;
}
