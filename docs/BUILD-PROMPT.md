# Claude Code build prompt — "Coach Potato": Efergy E-Max energy analytics for Unraid

> Paste everything below this line into Claude Code, started in an empty repo folder.
>
> **Published copy (v0.1.0):** this is the original brief, kept for history. Personal paths, the transmitter ID and the figures measured from the author's real export were replaced with `<placeholders>` or generic wording; the real files never entered the repo. Current requirements are in [SPEC.md](SPEC.md); the committed fixtures and goldens are synthetic (SPEC §7, CONTEXT §3).

---

## 0. Role, ground rules, and how to work

You are building a self-hosted, single-container web app that ingests raw exports from an **Efergy E-Max energy monitor (firmware EFS005E_V122, CT sensor)**, stores them in a durable time series, finds holes in the data, and turns it into Ontario-specific (Hydro One / OEB) cost analytics. It runs as a Docker container on **Unraid 7.4.x** (amd64). I develop on **two machines: a MacBook with Apple M4 (arm64, Docker Desktop) and a Windows 11 x64 PC (Docker Desktop on the WSL2 backend)**. Everything has to build, run and test the same way on both (see section 8.1). Deploying to Unraid has to be a short, boring, click-by-click process (see section 8.2).

Design principle: **everything is customizable.** Any value the app gets from a file, a website or a default (prices, holidays, delivery charges, voltage, calibration, even individual readings) can be overridden manually in the UI. Raw data is never destroyed. Overrides are layered on top, audited, and reversible.

Work spec-first:

1. **Before writing any app code**, read the source material in section 1. Then create `docs/SPEC.md` (requirements and acceptance criteria), `docs/CONTEXT.md` (domain knowledge: device, tariffs, data quirks) and `docs/BOOTSTRAP.md` (how to run, test and deploy). Show me SPEC.md and wait for my OK before you start Phase 1.
2. Build in the phases in section 10. Each phase ends with passing tests and a short summary of what changed.
3. **Check every library version at install time** (`npm view <pkg> version`, official docs). Do not trust version numbers in this prompt or in your training data. Use the current stable/LTS release of everything. If a major version changed its API (Tailwind, TanStack, ECharts, Drizzle, Vite), read its current docs before using it.
4. Ask before anything destructive or outside the repo: Docker pushes, deleting files, touching my Unraid box.
5. Never make up tariff numbers. Seed only the values given in section 5, mark each one with its source and an `verified: false` flag where I say so, and make every number editable in the UI.

---

## 1. Source material — read all of it first

Folder on my Mac: `<data folder>/`

```
<TOU calculator>.xlsx                         <- my current manual cost calculator
efergy-e-max-ct-efs005e_v122/
  HH.CSV     <- hourly kWh, rolling ~365 days (one row per hour)
  DD.CSV     <- daily kWh, last 30 days only
  MM.CSV     <- monthly kWh, ~24 months
  efergy-e-max-ct-efs005e_v122.jpeg  <- device label: Model E-Max, Sensor CT, Firmware EFS005E_V122
```

Copy the three CSVs and the xlsx into `tests/fixtures/real/` (read-only originals, never modify them). They are the golden test inputs for every parser and data-quality rule below. *(Superseded in v0.1.0: real files stay outside the repo and are read by local-only tests through `COACHPOTATO_REAL_DIR`; committed tests use synthetic fixtures.)*

### 1.1 Efergy CSV format (verified byte-by-byte; your parser must handle all of this)

- Header: `Timestamp, Energy_<sensor-id>_kWh`. **`<sensor-id>` (six digits) is the transmitter/sensor ID.** Parse it out of the header and store it as `sensor_id`. Support several sensor IDs (the E-Max can pair more than one transmitter).
- Line endings are **CRLF**. Values are space-padded (`",   28.70"`). Timestamps are double-quoted.
- HH timestamps: `"2026-01-01 00:00"`, naive local time. Treat as **hour-beginning** (the export taken at 12:37 ended at `11:00`, so the last row is the complete 11:00–12:00 hour). Keep this configurable.
- DD timestamps: `"2026-01-01\0"` — **the firmware writes a NUL byte (0x00) inside the quoted date.** Strip control characters before parsing. A naive CSV parser will choke or produce `"2026-01-01\u0000"`.
- MM timestamps: `"2024-12"` (year-month).
- File type is detected by **content** (timestamp granularity), not only by filename, because people rename files.
- Each USB export overwrites the previous window. HH keeps only ~1 year rolling, DD ~30 days, MM ~2 years. **The app is the long-term archive**, so imports must merge overlapping windows idempotently.

### 1.2 Data problems already present in the real files (use them as test cases)

| # | Problem | Where | Expected app behaviour |
|---|---|---|---|
| 1 | **Missing hours (device off / no signal)** | HH: a run of **hundreds of consecutive hours absent** (~2 weeks) | Flag as `gap`. Show on coverage calendar. |
| 2 | **Zero-runs = transmitter dropout, not real zero use** | HH: a run of **~4 weeks of consecutive 0.00 hours**, plus a ~2-day run (DD shows that day = 0.00) | A house never draws 0.00 kWh for hours (the real minimum is a few tenths of a kWh per hour). Any run of ≥ N zero hours (default N=3, configurable) is `dropout`, excluded from totals by default and shown as missing. |
| 3 | **Duplicate timestamps after a device reset** | HH: two timestamps appear twice, one with two different non-zero values and one with 0.00 then a value | Flag `duplicate`. Default rule: keep the non-zero / later row, keep both raw values for audit. That day has 25 rows. |
| 4 | **No DST handling** | No missing 02:00 on 2026-03-08, no repeated 01:00 on 2026-11-01 | The device clock ignores DST. Store a `clock_mode` setting (`device_standard_time` default vs `local_with_dst`). When it is `device_standard_time`, shift to real local time before TOU bucketing in the DST months. This moves kWh between price periods. Show the dollar impact of the setting in the UI. |
| 5 | **Monthly file is missing a month** | MM.CSV has no row for one month, but HH has hundreds of kWh for it | Rebuild monthly totals from HH where HH exists. Flag MM gaps. |
| 6 | **Rollups disagree with hourly under gaps** | MM for one month shows a normal-looking total, but most of the month is dropout | Mark the month `incomplete (coverage <n>%)`. Never show it as a normal month. |
| 7 | Consistency checks that pass today | DD equals the sum of HH for all 30 days (to float error); MM equals the sum of HH for full months | Keep these as automated cross-checks. Report any future mismatch > 0.05 kWh. |

Overall roughly **one hour in eight in the last year is missing or dropout.** The dashboard has to say this up front, not hide it in a footnote.

### 1.3 My current spreadsheet (`<TOU calculator>.xlsx`) and its bugs

Sheets:
- `Grid`: hour (0–23) → summer/winter period name and price. Hours are correct for Ontario TOU (winter on-peak 7–11 & 17–19, mid 11–17; summer reversed).
- `Sense`: columns DateTime, kWh, Summer, Weekday, Pricing, Elect Cost/kWh, Hourly Cost. It currently holds the current month's hourly data so far. Those values match HH.CSV exactly. The sheet name suggests an earlier data source called "Sense".
- `Summary`: a pivot of cost by month.

Bugs the app must **not** reproduce. Put them in CONTEXT.md as "known pitfalls":
1. **Weekends and holidays are priced as peak.** `Weekday` is calculated but never used in the price lookup. Ontario TOU is off-peak all day on weekends and OEB holidays.
2. **Wrong summer season.** `MONTH>5 AND MONTH<10` gives Jun–Sep. Ontario summer is **May 1 – Oct 31**.
3. **Prices are two years old.** 7.6 / 12.2 / 15.8 ¢ are the Nov 2024 TOU prices. Since 2026-11-01 they are 9.1 / 14.6 / 18.9 ¢.
4. **Stale pivot.** `Summary` shows Jan/Feb/Mar totals from data no longer in the sheet (pivot cache was never refreshed).
5. **Energy line only.** No delivery, regulatory, Ontario Electricity Rebate or HST, so it is far from the real bill.

The app should also be able to **import this xlsx** (`Sense`-style sheet: DateTime + kWh columns) as another data source, using SheetJS or ExcelJS.

---

## 2. What the device is (put this in CONTEXT.md)

- Efergy E-Max: 7.9" colour display. It pairs wirelessly (433 MHz ISM band) with an Efergy CT-clamp transmitter on the panel feed. It exports CSV to a FAT32 USB flash drive. Settings: up to 4 tariffs, monthly budget, alerts, multiple currencies.
- **A CT monitor measures current, not energy.** Power is estimated as current × a *configured* voltage. It does not measure power factor, so it is not revenue-grade. Expect a few % to 10%+ systematic error against the Hydro One smart meter. North-American 120/240 V split-phase needs a clamp on each leg, plus the correct voltage setting on the display. **The app must support a calibration factor** (see 4.6).
- The transmitter sends roughly every 6–10 s on ~433.5 MHz. The open-source `rtl_433` decoder has Efergy decoders: `-R 36` "Efergy e2 classic", which reports model `Efergy-e2CT`, and `-R 63` "Efergy Optical". Someone opened an issue in Dec 2023 asking for E-Max transmitter ("EMTX") support. In Nov 2026, sample captures of that transmitter were added to the rtl_433 test repo under `tests/efergy_emtx`, with expected output regenerated against the e2 decoder. **So recent rtl_433 builds very likely decode the E-Max transmitter as `Efergy-e2CT`, but this must be verified against my transmitter before Phase 7 is built.**
- The decoded packet carries **current in amps, not watts**, plus `id`, `interval` (s) and `battery_ok`. Example: `{"model":"Efergy-e2CT","id":53546,"battery_ok":1,"current":1.41895,"interval":6}`. The app has to convert: W = A × configured voltage (× calibration). It also has to integrate W over the interval into Wh, handling missed packets. Both the voltage and the calibration are editable settings per sensor.
- Live reception is passive: the E-Max display keeps working, and the USB-export path stays as the backup.

---

## 3. Architecture

One container, one process, one SQLite file. The data is tiny (~9k rows/year/sensor), so no Postgres, no Redis, no message queue.

```
apps/web     React SPA (built static, served by the API)
apps/api     Node.js (current Active LTS) + TypeScript HTTP API, ingestion, analytics, scheduler
packages/core  shared, framework-free domain logic: parsers, data-quality engine, tariff engine, bill calculator (pure TS, heavily unit-tested)
packages/schema  Zod schemas + inferred types shared by web and api
```

Suggested stack. Use current stable versions and verify them at install time:
- **Monorepo:** pnpm workspaces. TypeScript `strict`. Biome for lint and format.
- **API:** Fastify or Hono (choose one and justify it in SPEC.md) + Zod validation + OpenAPI generated from the Zod schemas. Structured logging (pino).
- **DB:** SQLite in WAL mode via Drizzle ORM (`better-sqlite3` driver, or `node:sqlite` if it is stable by now; justify the choice). Migrations checked in and run on startup.
- **Frontend:** React (latest stable) + Vite + TanStack Router (file-based) + TanStack Query + TanStack Table. Tailwind CSS (current major) + shadcn/ui components. Light and dark themes.
- **Charts:** Apache ECharts (calendar heatmap, large-series zoom, brush, dataZoom, markArea for gaps/dropouts). Thin typed wrapper components. Charts use the same colour tokens as the design system. Every chart has: a units label, a tooltip with exact values, a table/CSV fallback toggle, and a visual style for missing data that differs from zero.
- **Dates/time:** store UTC instants + the original device-local string. Do all period logic in `America/Toronto` with a proper tz library (Temporal polyfill or date-fns-tz). **No hand-rolled DST math.**
- **Holidays:** an OEB holiday list in the DB (seeded; see 5.3), editable. Not a generic "Canada holidays" package without review.
- **Testing:** Vitest (unit; `packages/core` coverage ≥ 90%), Playwright (e2e upload → dashboard), golden tests against the fixtures (synthetic since v0.1.0).
- **Weather (optional enrichment):** Open-Meteo historical archive API (free, no key) for hourly temperature. Store it locally. Location is configurable (default Ottawa, ON: 45.42, -75.70).

### 3.1 Hardware constraint you must respect
The Unraid server is a **Sandy Bridge Xeon (2012): it has AVX but NO AVX2.** Any native binary or runtime that assumes x86-64-v3 will crash with "illegal instruction". Avoid Bun's default build, Polars' default wheels, and prebuilt native modules compiled for v3. Build `linux/amd64` with plain Node and verify it in CI with `qemu-x86_64 -cpu SandyBridge` or an equivalent check. My Mac is arm64, so use `docker buildx` multi-arch (`linux/amd64,linux/arm64`).

---

## 4. Features

### 4.1 Ingestion
- **Upload page:** drag-and-drop one or many files (HH/DD/MM CSV, xlsx, Green Button XML). Each file shows: detected type, sensor ID, date range, row count, and a **dry-run diff** (new rows / identical overlap / conflicting values / duplicates / dropout rows) before commit.
- **Watched inbox folder** (`/inbox` volume, e.g. an Unraid share): auto-import new files, then move them to `/inbox/processed/` or `/inbox/failed/` with a sidecar `.log`. This lets me copy the USB stick contents onto a share and walk away.
- **Idempotent upsert** keyed by `(sensor_id, granularity, period_start)`. Every raw file is archived with its SHA-256. Re-importing the same file changes nothing.
- **Conflict policy** (configurable): when overlapping exports disagree, keep the non-dropout value. Otherwise keep the newer export. Record every conflict in an `import_conflicts` table viewable in the UI.
- **Green Button (ESPI XML) importer** for Hydro One "Download My Data" (up to 24 months of hourly smart-meter data). This is the **billing-grade ground truth** used for calibration and gap filling.
- **REST endpoint** `POST /api/ingest/readings` (JSON, API key) for live sources (rtl_433 bridge, Home Assistant). Also `POST /api/ingest/rtl433` accepts raw rtl_433 JSON lines (see 4.12).
- **Hydro One auto-sync** (see 4.8) drops Green Button XML into the same pipeline as a manual upload.
- Drag-and-drop stays the primary, always-working path, whatever automation is enabled.
- **Export:** cleaned hourly data as CSV/Parquet, and a full DB backup download.
- **Retention reminder:** HH only holds ~1 year on the device. Show a banner when the last HH import is > 30 days old ("export from the E-Max soon or you will lose hourly data from <date>").

### 4.2 Data-quality engine (pure functions in `packages/core`, run after every import)
Classify every expected hour of every sensor into: `ok`, `gap` (missing), `dropout` (zero-run ≥ N), `duplicate_resolved`, `outlier`, `estimated` (imputed), `dst_ambiguous`.
Checks:
- Missing hours; zero-runs (threshold N); duplicates; DST anomalies vs the `clock_mode` setting.
- Outliers: hour > configurable max (default: service amps × 240 V / 1000, e.g. 200 A → 48 kWh/h hard cap) or > robust z-score threshold vs the same hour-of-week (MAD-based).
- Flat-lines: identical non-zero value for ≥ 6 hours (stuck sensor).
- Cross-checks: Σ HH vs DD per day, Σ HH vs MM per month, MM missing months, Efergy vs Green Button per day (once imported).
- Coverage % per day/month/year. A month with < 90% coverage is shown as incomplete everywhere it appears.

UI: a **Data Health** page with
- a coverage calendar heatmap (365 days, colour = coverage %, hatched = dropout);
- a table of every issue with start, end, hours, kWh affected, estimated $ affected, and suggested action;
- a health score on the main dashboard ("Coverage last 12 months: 87.7% — 3 issues").

**Imputation** (opt-in, per gap, never silent): (a) leave missing; (b) same-hour-of-week median from the ±4 surrounding weeks; (c) temperature regression (kWh ~ HDD/CDD + hour-of-week), once weather is loaded; (d) Green Button meter data scaled by the calibration factor (best). Imputed values are visually distinct in every chart and excluded from "measured" totals. Totals show measured and estimated separately.

### 4.3 Tariff and bill engine (pure, versioned, effective-dated)
- Rate-plan tables with `effective_from` / `effective_to`: **TOU**, **ULO**, **Tiered**. Seasonal TOU hours and Tiered thresholds switch May 1 / Nov 1. RPP prices reset each Nov 1.
- Period classification for any instant: weekday vs weekend vs OEB holiday, season, plan.
- Full bill estimate per billing period with each line itemised:
  - **Electricity** (commodity, per plan)
  - **Delivery**: fixed monthly service charge + volumetric charges + line-loss adjustment factor. Hydro One rate classes (UR, R1, R2, acquired-utility areas) differ a lot, so **these are user-entered from a real bill**, with a "copy from my bill" form.
  - **Regulatory** (WMS etc., ¢/kWh, user-entered)
  - **Ontario Electricity Rebate** (% of pre-tax subtotal, effective-dated)
  - **HST 13%**
- Custom billing-cycle dates (Hydro One cycles are not calendar months).
- **Bill reconciliation:** I enter my actual bill total and kWh. The app shows Efergy vs bill variance and suggests a calibration factor.

### 4.4 Analytics and charts (dashboard + drill-down pages)
All pages have a global date-range picker, a sensor selector, a plan selector, and a "show estimated data" toggle.

1. **KPI tiles:** kWh and $ this billing period, projected period-end bill (run-rate + same-period-last-year shape), vs last year, current baseload (W), data coverage %.
2. **Hourly time series** with zoom/brush. markArea bands for gaps (grey) and dropouts (hatched red).
3. **Daily bars** with a 7-day moving average and a coloured cost overlay.
4. **Calendar heatmap**, one year of daily kWh (the GitHub-contributions style).
5. **Hour-of-day × day heatmap** (load shape across the year). Reveals timer loads and heating patterns.
6. **Average 24-h profile**: weekday vs weekend, split by season. Bands for p10–p90.
7. **TOU split:** stacked kWh and $ by off/mid/on-peak per month. % of use in on-peak.
8. **Plan comparison** (the money feature): rerun the whole history through TOU vs ULO vs Tiered at *current* prices and at *historical* prices. Show monthly and annual $ and which plan wins. Only use months with ≥ 90% coverage, or label them clearly.
9. **Load-shifting simulator:** sliders that move X kWh/day out of on-peak or mid-peak into off-peak or ULO overnight, with resulting $/month and $/year.
10. **Baseload / always-on tracker**: p05 of overnight hours per week. Trend line. "Always-on load costs ≈ $N/year."
11. **Peak finder:** top-N hours and days, with weekday/time. Load-duration curve.
12. **Weather normalisation** (when weather is loaded): daily kWh vs mean temperature scatter with fitted heating/cooling slopes, kWh per HDD by month (heating efficiency over time), and weather-adjusted year-over-year comparison.
13. **Year-over-year monthly** using the MM history (it reaches back to Dec 2024), clearly marking months rebuilt from HH vs MM-only.
14. **Anomaly feed:** days whose kWh is > k·MAD above the expected value for that weekday and temperature. One-click "annotate" (e.g. "guests", "heater left on").
15. **Annotations / events:** add notes to dates or ranges. They show on all time charts.
16. **Budget:** monthly $ budget with alert state (mirrors the E-Max budget feature).

### 4.5 "Coach house" allocation
Assume this CT may be measuring a sub-unit (coach house) behind a shared Hydro One meter. Make this a setting: `sensor role = whole home | sub-unit`. When it is sub-unit:
- Monthly **statement** for the unit: its kWh, energy cost by TOU period, and a configurable share of fixed charges (% or flat $). Delivery and regulatory volumetric charges pro-rated by kWh. OER and HST applied.
- Printable / PDF statement (print-optimised CSS route is enough; no heavy PDF library unless needed).
- If a second CT or Green Button whole-house data exists: main-house = total − sub-unit.

### 4.6 Calibration
- Global or per-period calibration factor (default 1.0).
- Auto-suggest from overlapping Efergy + Green Button days: robust regression through the origin. Report the fit quality.
- Show raw and calibrated values side by side when the factor ≠ 1.

### 4.7 Missing features I want proposed
In SPEC.md, add a short "Proposed extras" section (max 10) with effort estimates. Candidates: Home Assistant MQTT export, push alerts (ntfy/Gotify) for dropouts > 6 h, multi-sensor/circuit support, solar export, EV-charging detection, an appliance-signature hint from hourly shape (explicitly low-confidence at hourly resolution).

### 4.8 Hydro One auto-sync ("scraper") — brainstorm first, then build behind a feature flag
Hydro One has no public API for residential usage. What exists:
- **Green Button Download My Data** in myAccount: up to 24 months of hourly smart-meter data as ESPI XML. Download is manual, from a logged-in session.
- **Green Button Connect My Data**: OAuth access for registered third parties. Not practical for a personal app (you would have to register as a third party). Note it in CONTEXT.md as the "proper" future path.
- Community Home Assistant integrations already automate this. One (`mistenes/hydroone-greenbutton-homeassistant`) reproduces the myAccount login and calls the same Green Button XML export the portal uses. Another (`dvinceXX/home-assistant-hydro-one-green-button`) just watches a folder for XML files. **Study both repos before designing the sync**, and record what you learn about the login flow (endpoints, cookies, any MFA/CAPTCHA, rate limits) in CONTEXT.md.

Design, in order of preference (write the trade-offs in SPEC.md and let me choose):
1. **HTTP-level client** that replays the portal's own login and Green Button export requests (no browser). Fast and small. Breaks whenever Hydro One changes its login.
2. **Headless browser fallback** (Playwright + Chromium) in a **separate optional sidecar container** (`coachpotato-sync`), so the main image stays small. It logs in, opens Green Button, downloads the XML and drops it into `/inbox`.
3. **Always available:** a manual "Download from Hydro One" guide page with deep links. I download the file and drop it in.

Requirements for any automated option:
- Off by default. Admin-only to enable. The settings page says plainly that it uses my own account credentials and may break or conflict with Hydro One's terms of use.
- Credentials encrypted at rest (AES-256-GCM; key from a Docker secret or env var, never stored in the DB). Never logged. Never returned by the API.
- Schedule: at most once a day (default 06:30 local), with jitter and exponential backoff. Hard stop after 3 consecutive failures.
- MFA/CAPTCHA: never try to bypass it. Set status `needs_attention`, notify, and fall back to option 3.
- Every run is a row in `sync_runs` (start, end, result, rows imported, error), shown on the Imports page.
- Imported data is the `hydro_one_meter` source: billing-grade, used for calibration and gap filling (4.2, 4.6).

**Public price scraping (low risk, do this first):** check the OEB electricity-rates page and Hydro One's delivery-rates page weekly, and around May 1 / Nov 1 / Jan 1. Parse the prices and present any change as a **proposed rate update**. An admin approves it before it becomes effective. Never apply it automatically. If parsing fails, alert, and keep the manual price editor as the source of truth.

### 4.9 Manual overrides and adjustments (everything editable)
- Data pipeline layers: **raw** (as imported, immutable) → **cleaned** (quality rules) → **adjusted** (manual overrides, imputation) → **calibrated**. Every chart has a layer toggle. Default is calibrated.
- Editable in the UI, all effective-dated where it makes sense: RPP prices, period definitions, holidays, OER %, HST %, delivery and regulatory charges, billing cycles, sensor voltage, calibration factor, dropout threshold, outlier caps, clock mode, location.
- **Reading overrides:** select a range on any chart → set a value / scale by % / mark as excluded / mark as "real zero" (for example, the power really was off). Each override needs a reason and is stored as a separate row (`reading_overrides`). The raw value stays visible. One click reverts it.
- **Manual entry** of readings that never existed in any file: a monthly kWh from a paper bill, or a known meter read.
- A "What changed?" diff view: totals with and without overrides.

### 4.10 Backup, restore, reset, rebuild
- **Backup:** one-click and scheduled (nightly, keep N). Output is a single `.zip` with the SQLite snapshot (`VACUUM INTO`), the raw-file archive, settings JSON and a `manifest.json` (app version, schema version, checksums, created_by). Downloadable from the UI. Optionally copied to a second path (another Unraid share or a NAS mount).
- **Restore:** upload a backup zip → validate checksums → auto-backup the current state first → restore → run migrations if the schema is older. Admin only.
- **Rebuild from raw** ("rerun from scratch, keep my files"): wipe all derived tables (readings, quality issues, aggregates), re-import every archived raw file in original import order, re-apply overrides, recompute. Shows progress. Re-importing must be deterministic: the same files give the same DB hash (tested).
- **Factory reset:** wipe everything, including users, then return to the first-run wizard. Requires typing the instance name to confirm, and always takes an automatic backup first.
- A **CLI inside the container** for when the UI is unreachable: `docker exec coachpotato coachpotato backup|restore <file>|rebuild|reset-admin-password|factory-reset`.

### 4.11 Users, roles, audit (phased)
- **First run:** no default credentials. The app opens a setup wizard that creates the **admin** account (username + password, argon2id hashing, minimum length enforced) before anything else is reachable. The setup endpoint locks permanently once an admin exists.
- **Phase A:** single admin; login, logout, sessions (httpOnly, SameSite=Lax, secure when served over HTTPS), password change, the CLI reset from 4.10.
- **Phase B:** more users. Roles: `admin` (everything, including users, backup/restore/reset, sync credentials), `editor` (imports, overrides, rates, bills), `viewer` (read-only). Admin creates users or sends one-time invite links. Users can be disabled, not deleted (keeps the audit trail intact).
- **Audit log** for every mutating action, from every user and from the system (sync runs, scheduled backups, scraper proposals): timestamp, actor, role, IP, action, entity type and id, before/after JSON diff, request id. **Append-only:** no update or delete through the API. Each row stores a hash of the previous row (tamper evidence). Admin UI to filter, search and export to CSV. Retention configurable, default forever (the data is tiny).
- Login attempts (success and failure) are audited. Rate-limit and lock out after repeated failures.
- **Phase C (optional):** OIDC login (e.g. Authentik or Cloudflare Access) mapped to local users. Trust the `Cf-Access-Authenticated-User-Email` header only when that is explicitly enabled.

### 4.12 Live capture (optional hardware, Phase 7)
Two hardware routes. Both feed `POST /api/ingest/rtl433`:
1. **USB SDR dongle on the Unraid box** + an `rtl_433` sidecar container. Use the maintained `hertzg/rtl_433` image, flags like `-R 36 -f 433.55M -F json` (verify the real frequency with `-A` first), and output to our HTTP endpoint or an MQTT broker. Only works if the Unraid box is within radio range of the transmitter (433 MHz carries through a few walls).
2. **ESP32 + CC1101 radio module next to the panel**, running ESPHome (community projects exist for decoding Efergy CT transmitters this way), posting to the same endpoint over WiFi. Use this when the server is too far away.

App behaviour: auto-discover new transmitter IDs (pending approval), store raw packets for 7 days, roll them up into 1-minute and hourly readings, detect missed packets (expected interval × 3), and mark the live source as preferred over USB exports for overlapping hours. Live view: current W, today's kWh, a sparkline, and the time since the last packet (alert if > 5 min).

---

## 5. Seed data

### 5.1 Ontario RPP prices (¢/kWh). Seed as effective-dated rows.
| Effective | TOU off / mid / on | ULO overnight / weekend-off / mid / on | Tiered T1 / T2 | Verified |
|---|---|---|---|---|
| 2026-11-01 → 2027-10-31 | 9.1 / 14.6 / 18.9 | 3.7 / 9.1 / 14.6 / 37.7 | 11.2 / 13.2 | true (OEB announcement Oct 16 2026) |
| 2025-11-01 → 2026-10-31 | 9.8 / 15.7 / 20.3 | 3.9 / 9.8 / 15.7 / 39.1 | **verify** | TOU+ULO true, tiered false |
| 2024-11-01 → 2025-10-31 | 7.6 / 12.2 / 15.8 | **verify** | **verify** | TOU likely (matches my xlsx), rest false |

Unverified cells: seed as `null`, show "needs price" in the UI, and add a TODO in CONTEXT.md linking to the OEB historical prices page.

### 5.2 Periods
- **TOU winter (Nov 1–Apr 30)**, weekdays: on-peak 07–11 and 17–19, mid-peak 11–17, off-peak 19–07. **Summer (May 1–Oct 31)**, weekdays: mid-peak 07–11 and 17–19, on-peak 11–17, off-peak 19–07. Weekends and holidays: off-peak all day.
- **ULO (year-round):** ultra-low overnight 23–07 every day. On-peak weekdays 16–21. Mid-peak weekdays 07–16 and 21–23. Weekend/holiday off-peak 07–23.
- **Tiered residential thresholds:** 1,000 kWh/month winter, 600 kWh/month summer.
- **OER:** 23.5% for 2025-11-01 → 2026-10-31; 15.7% from 2026-11-01. HST 13%.

### 5.3 Holidays
Seed the OEB TOU holiday list for 2024–2028 (New Year's Day, Family Day, Good Friday, Victoria Day, Canada Day, Civic Holiday, Labour Day, Thanksgiving, Christmas, Boxing Day). Check against the OEB website how holidays that fall on a weekend are observed, and encode that rule with tests.

### 5.4 Golden numbers to assert in tests
*(Replaced in v0.1.0: the measured values are not published. SPEC §7 lists the goldens on the synthetic fixtures, which have the same structure: one long gap, two zero-runs, two duplicate timestamps, DD ≡ Σ HH per day, plan costs at 2026-11-01 prices with OEB holidays, and the spreadsheet-method comparison.)*

---

## 6. Data model (starting point; refine it in SPEC.md)
`sensors`(id, external_id "<sensor-id>", name, role, voltage_note, calibration_factor) ·
`readings`(sensor_id, granularity h|d|m, period_start_utc, device_local_text, kwh, source_file_id, quality, is_estimated) unique(sensor_id, granularity, period_start_utc) ·
`source_files`(id, filename, sha256, kind, sensor_id, range_start, range_end, imported_at, stats_json) ·
`import_conflicts` · `quality_issues`(sensor_id, kind, start, end, hours, kwh_affected, resolved_by) ·
`rate_plans`, `rate_prices`, `rate_periods`, `holidays`, `bill_components`, `billing_cycles`, `actual_bills` ·
`weather_hourly` · `annotations` · `settings` ·
`reading_overrides`(range, op set|scale|exclude|real_zero, value, reason, created_by, reverted_at) ·
`users`, `sessions`, `invites`, `api_keys`(hashed) · `audit_log`(append-only, prev_hash) ·
`sync_runs`, `sync_credentials`(encrypted) · `rate_proposals`(scraped, pending approval) · `live_packets`(7-day TTL) · `backups`(manifest index).

---

## 7. API (REST, JSON, Zod-validated, OpenAPI at `/api/docs`)
Uploads with dry-run (`?dryRun=true`), readings query (granularity, range, sensor, include_estimated), quality summary/issues, analytics endpoints (profile, heatmap, tou-split, plan-compare, baseload, peaks, anomalies, weather-normalised), tariffs CRUD, bills CRUD and reconcile, annotations CRUD, settings, export, backup, `/healthz`.
Do heavy aggregation in SQL or `packages/core`, not in React.

---

## 8. Unraid packaging and ops
- Multi-stage Dockerfile on a slim Debian Node LTS base (not Alpine, if a native SQLite module needs glibc). Final image is non-root, < 250 MB, has a `HEALTHCHECK`, and an `ENTRYPOINT` that runs migrations.
- Unraid conventions: env `PUID=99`, `PGID=100`, `UMASK=022`, `TZ=America/Toronto`. Volumes `/config` (SQLite, backups, logs) → `/mnt/user/appdata/coachpotato`, and `/inbox` → a share path. Port `8080` (configurable, so it doesn't clash with other containers on the host).
- Ship `unraid/coachpotato.xml` (Community Applications style template: icon, WebUI link, port, paths, variables with descriptions).
- `docker-compose.yml` for local dev on the Mac (hot reload for web and api), and a `docker-compose.prod.yml`.
- GitHub Actions: lint, typecheck, test, buildx multi-arch, push to GHCR on tag. Add an AVX2-free smoke test for the amd64 image.
- **Backups:** see 4.10. **An Unraid array may have no parity**, so the default second backup path should point at another share, and DEPLOY-UNRAID.md must say why.
- **Security:** auth is always on (4.11). The app may sit behind a tunnel or reverse proxy, so it must work correctly there (trust-proxy setting, correct client IP in the audit log). API keys (hashed, revocable, scoped to ingest) for machine endpoints. Default security headers, CSRF protection, upload size limit, file-type sniffing. Secrets come from env or Docker secrets, never from the image.
- **Sidecars are optional compose services/templates:** `coachpotato-sync` (Playwright, 4.8) and `rtl_433` (4.12). The main app must run fine without them.

### 8.1 Cross-platform development (Mac M4 + Windows 11)
- One command on both machines: `docker compose up` gives hot-reloading web + api. `pnpm` also works natively (via corepack) for people who don't want containers.
- `.gitattributes` with `* text=auto eol=lf` (the Efergy fixtures are CRLF on purpose: mark `tests/fixtures/** -text` so git never rewrites them). `.editorconfig`.
- Windows: document cloning the repo **inside the WSL2 filesystem** (`\\wsl$\...`), not under `C:\`. Bind mounts from NTFS are slow and break file watching. Set polling-based watching only as a fallback flag.
- No bash-only scripts in the main workflow: use `package.json` scripts or small Node scripts. If a shell script is needed, provide both `.sh` and `.ps1`.
- `node_modules` in a named Docker volume so arm64 and amd64 native modules never collide.
- Optional VS Code Dev Container definition.
- CI runs on `ubuntu-latest`. The release workflow builds `linux/amd64` + `linux/arm64` with buildx. Locally, either machine can build the amd64 image for Unraid (`docker buildx build --platform linux/amd64`).

### 8.2 Deploying to Unraid — must be dead simple. Write `docs/DEPLOY-UNRAID.md` with screenshots-level steps.
Primary path (no terminal needed after the first time):
1. GitHub Actions publishes `ghcr.io/<me>/coachpotato:<version>` and `:latest` on every git tag. Image is public (no secrets inside), so Unraid needs no registry login. Document the private-image alternative.
2. One-time: put `unraid/coachpotato.xml` on the Unraid flash (`/boot/config/plugins/dockerMan/templates-user/my-coachpotato.xml`), or add my GitHub template repo to Community Applications.
3. Unraid **Docker tab → Add Container → Template: coachpotato** → review the paths (`/mnt/user/appdata/coachpotato`, inbox share) and port → **Apply**. Open the WebUI → first-run admin wizard.
4. **Updating:** Docker tab → "check for updates" → "apply update". The app runs migrations on start and takes an automatic backup before any migration.
5. **Rollback:** change the template tag to the previous version → Apply → (optional) restore the pre-migration backup.

Also document: Compose Manager plugin alternative (for running the sidecars together), and an offline path (`docker save` on the Mac/PC → copy → `docker load` on Unraid) for when GHCR is unavailable.
For the rtl_433 sidecar: USB passthrough (`--device=/dev/bus/usb/...`), and blacklisting the DVB kernel drivers (`dvb_usb_rtl28xxu` etc.) on the Unraid host so the container can claim the dongle. Note where Unraid persists `modprobe.d` config across reboots; verify this for Unraid 7.x before writing it down.
Include a `scripts/release` helper: bump version → tag → push, with the CI publishing the image.

---

## 9. UX
- Pages: Dashboard · Live (when enabled) · Usage (time series + heatmaps) · Costs & Plans · Data Health · Imports (drag-and-drop, inbox, sync runs) · Adjustments (overrides) · Bills & Calibration · Coach House (when enabled) · Settings (sensors, tariffs, holidays, delivery charges, location, sync, rate proposals) · Admin (users, audit log, API keys, backup/restore/rebuild/reset).
- First-run wizard: **create admin** → upload files → review data-health report → pick plan and rate class → enter one recent bill (optional) → dashboard.
- Destructive actions (restore, rebuild, reset, deleting overrides) show exactly what will happen, require confirmation, and say which automatic backup was taken.
- Every number that comes from estimated or incomplete data carries a small badge and a tooltip that explains why.
- Responsive (usable on a phone). Keyboard accessible. WCAG AA contrast. Charts readable in dark mode.
- Currency CAD. kWh to 2 decimals, $ to 2 decimals, ¢/kWh to 1 decimal.

---

## 10. Phases and acceptance criteria
1. **Core + parsers + dev env:** monorepo scaffold that works on Mac M4 and Windows 11 (8.1), `packages/core` parsers for HH/DD/MM/xlsx/Green Button XML, data-quality engine, tariff engine with seeds. All golden tests in 5.4 pass. No UI yet.
2. **API + DB + ingestion + admin auth (4.11 Phase A) + audit log:** SQLite schema, migrations, first-run admin setup, upload with dry-run, inbox watcher, idempotent re-import test (import all fixtures twice → identical DB hash), conflicts table. Every mutating endpoint writes an audit row from day one.
3. **Web app v1:** setup wizard, dashboard KPIs, hourly/daily charts with gap shading, calendar heatmap, Data Health page, Imports page with drag-and-drop, Costs & Plans with plan comparison. Playwright e2e: first-run admin → upload the three CSVs → dashboard shows coverage ≈ 87–88% and the 3 issue groups.
4. **Customization + data safety:** overrides and layers (4.9), backup/restore/rebuild/factory reset + CLI (4.10), editable everything.
5. **Packaging + Unraid deploy (8, 8.2):** Dockerfile, compose, Unraid XML template, CI → GHCR, AVX2-free check, DEPLOY-UNRAID.md. *Stop here and let me deploy it before going further.*
6. **Insights + multi-user:** bills, calibration, weather, simulator, coach-house statements, annotations, anomaly feed; users/roles/invites (4.11 Phase B); public price scraping with approval flow (4.8).
7. *(Optional)* **Hydro One auto-sync sidecar** (4.8): only after I approve the design from your SPEC.md brainstorm.
8. *(Optional)* **Live capture** (4.12): only after I confirm my transmitter decodes (I'll run `rtl_433 -G -f 433.55M -F json` and send you the output).

When done with each phase: run the full test suite and typecheck, and give me a summary with anything you deferred or are unsure about.
