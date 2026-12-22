# Coach Potato — specification

Status: **draft for review** (2026-12-14). Source brief: [BUILD-PROMPT.md](BUILD-PROMPT.md) v2. Domain facts and synthetic fixture numbers: [CONTEXT.md](CONTEXT.md). How to run: [BOOTSTRAP.md](BOOTSTRAP.md).

Coach Potato is a self-hosted, single-container web app. It archives Efergy E-Max exports (and Hydro One Green Button data), finds holes in the data, and turns it into Ontario (Hydro One / OEB) cost analytics. It runs on Unraid 7.4.x (amd64, no AVX2) and is developed on a Mac M4 and a Windows 11/WSL2 PC.

**Principles**
1. **Raw data is never destroyed.** Layers: raw → cleaned → adjusted → calibrated. Overrides are separate rows: audited and reversible.
2. **Everything is customizable** in the UI: prices, periods, holidays, charges, calibration, thresholds, clock mode and individual readings.
3. **Honesty about data quality:** coverage is shown up front, and every estimated or incomplete number carries a badge.
4. **Never invent tariff numbers.** Unknown values are `null` and show "needs price".

---

## 1. Architecture

One container, one Node process, one SQLite file (WAL).

```
apps/web         React SPA (Vite, TanStack Router/Query/Table, Tailwind, shadcn/ui, ECharts), served by the API
apps/api         Fastify + Zod + OpenAPI, ingestion, scheduler, inbox watcher, CLI entry
packages/core    pure TS domain logic: parsers, data-quality engine, tariff engine, bill calculator, analytics
packages/schema  Zod schemas + inferred types shared by web and api
```

- Node: current Active LTS (26.x, pinned in `.node-version`). pnpm workspaces, TS `strict`, Biome.
- Time: store UTC instants plus the original device-local text. All period logic is in `America/Toronto` using the **built-in `Temporal` of Node 26** (typed through TypeScript 7's `esnext` lib), with **no polyfill** and no extra tz library. No hand-rolled DST math.
- Heavy aggregation happens in SQL or `packages/core`, never in React.
- Optional sidecars, each a separate image: `coachpotato-sync` (Playwright, §4.8 option 2) and `rtl_433` (§4.12). The main app runs without them.

---

## 2. Decisions

Versions were checked with `npm view` on 2026-12-14 and will be rechecked at install time.

### D1. HTTP framework: **Fastify** (5.12.x) — recommended
| | Fastify | Hono (5.0.x) |
|---|---|---|
| Runtime fit | Node-native; we only ever run on Node | Runtime-agnostic (web standards); on Node needs `@hono/node-server` |
| Logging | pino built in, request ids, redaction | Bring your own pino middleware |
| Uploads | `@fastify/multipart`, streaming, size limits | `parseBody` buffers in memory; streaming needs extra work |
| Security | `@fastify/helmet`, `rate-limit`, `csrf-protection`, `cookie`, `secure-session`: mature | Built-in middleware covers some of it, CSRF is origin-check only |
| Reverse proxy | `trustProxy` option → correct client IP for audit | Manual header handling |
| OpenAPI from Zod | `fastify-type-provider-zod` + `@fastify/swagger` | `@hono/zod-openapi` (excellent, arguably nicer DX) |
| Static SPA | `@fastify/static` | `serveStatic` from the node adapter |
| Size/speed | Larger dependency tree; plenty fast | Smaller and very fast |

**Why Fastify:** the app is a long-lived Node process with streamed uploads, cookie sessions, CSRF, rate-limited login, a reverse proxy and an audit log that needs the real client IP. Fastify has maintained first-party plugins for every one of those. Hono's advantages (edge portability, bundle size) don't matter in a single container.
**Trade-off accepted:** a slightly heavier dependency tree, and Zod→OpenAPI wiring through a community type provider. Verify at install that it supports the current Zod major.

### D2. SQLite driver: **better-sqlite3** (13.2.x) via Drizzle ORM — recommended
- `node:sqlite` loads in Node 26 but is **still flagged experimental** (`--no-experimental-sqlite` in `node --help`).
- Drizzle's `drizzle-orm/node-sqlite` driver exists **only in the 1.0.0-beta line** (beta.22 on 2026-12-14). The stable `drizzle-orm` 0.45.4 has no `node-sqlite` export.
- So by the rule "use node:sqlite only if stable and supported", the answer is **better-sqlite3**.

| | better-sqlite3 | node:sqlite |
|---|---|---|
| Stability | Mature, synchronous, fast | Experimental in Node 26 |
| Drizzle | Stable driver | Beta-only driver |
| Native build | Yes: AVX2/glibc risk | None (in Node binary) |
| Online backup | `.backup()` and `VACUUM INTO` | `backup()` and `VACUUM INTO` |

**Mitigation for the native-module risk:** build better-sqlite3 **from source** in the Docker build stage (slim Debian, gcc defaults to baseline x86-64), never use a prebuilt binary in the amd64 image, and **always run the AVX2-free smoke test** (OPS-6, with its negative control). The smoke test is required whichever driver is used.

*Found in Phase 2:* better-sqlite3 13 bundles prebuilt binaries **inside the npm package** (`prebuilds/<os>-<arch>.node`, no download step), so `npm_config_build_from_source` has no effect. `scripts/build-native.mjs` runs `node-gyp rebuild --force_build=1` (writes `build/Release`, which the loader prefers) and proves the compiled binary is the one that loads; the release image adds `--strip-prebuilds` so nothing can fall back to a bundled binary.
**Revisit** when Drizzle 1.0 is stable and `node:sqlite` leaves experimental. The switch is confined to `apps/api/src/db/client.ts`.

### D3. Chart wrapper: **own thin typed `<EChart>` component** — recommended
- One ~100-line React component on `echarts/core` with modular registration (only the charts and components we use). It owns init and dispose, `ResizeObserver`, a theme built from the design-system CSS tokens (light and dark), `setOption` with `notMerge` control, and event bridging (brush, dataZoom, click).
- Per-chart **option builders** in TS (`buildHourlySeries(data, issues, tokens)`) are pure and unit-testable without a DOM.
- Shared pieces: missing-data style (gaps as grey markArea, dropouts hatched red, `null` breaks lines, so missing ≠ 0), units label, exact-value tooltip formatter, and a `<ChartFrame>` with a table/CSV fallback toggle.

| | Own wrapper | echarts-for-react 3.1 |
|---|---|---|
| ECharts 6 support | Direct | Yes (peer `^6`) |
| Tree-shaking | Full control (core + registered parts) | Needs its `core` entry; easy to pull all of ECharts by mistake |
| Typing | Strict `EChartsCoreOption` / composed option types | Loose `option: any`-ish props |
| Maintenance | We own ~100 lines | Third-party release cadence |

**Trade-off accepted:** we own the lifecycle code and its tests. That's small and easy to test.

### D4. Hydro One auto-sync (§4.8) — **decided 2026-12-14: 3 always, 1 default behind the flag, 2 fallback**
All automated options share the §4.8 requirements: off by default, admin-only, plain warning about own credentials and terms of use, AES-256-GCM credentials (key from Docker secret/env, never in DB, never logged or returned), at most daily (default 06:30 ± jitter), exponential backoff, hard stop after 3 consecutive failures, MFA/CAPTCHA → `needs_attention` + notify + fall back to option 3 (never bypass), one `sync_runs` row per run, data stored as source `hydro_one_meter`. The XML goes through the **same pipeline as a manual upload**.

| | 1. HTTP-level client (in main app) | 2. Headless browser sidecar `coachpotato-sync` | 3. Manual guide + drop file |
|---|---|---|---|
| How | Replays the portal requests (CONTEXT §7.1): Tivoli login → WS-Fed handoff → `Customer` → `GetGreenButtonDownloadMyData` | Playwright + Chromium logs in like a user, opens Green Button, downloads XML into `/inbox` | Guide page with deep links; you download and drag-drop or copy into `/inbox` |
| Proven | Yes: mistenes HA integration (Oct 2026) | Generic technique | Always |
| Size / cost | ~0 extra; a few hundred lines of TS | Separate image, ~1 GB+ (Chromium), more RAM at run time | none |
| Fragility | Breaks when login endpoints, Tivoli/WS-Fed flow or the `DCEPServices` API change | Survives backend endpoint changes; breaks on UI redesigns and selector changes | none |
| JS-only checks / bot detection | Fails if the portal adds JS challenges | Handles JS; still must stop at CAPTCHA/MFA | n/a |
| Terms-of-use risk | Automated access with your own credentials | Same | none |
| Credentials stored | Yes (encrypted) | Yes (encrypted, passed to sidecar per run) | No |
| AVX2 concern | none | Chromium on Sandy Bridge works (AVX only), but must be smoke-tested | none |

**Decision:** ship **3 first** (Phase 3, always available, whatever automation is enabled). Build **1** as the default automated mode behind the flag (Phase 7). Build **2** as the fallback sidecar (Phase 7, after 1), used if 1 breaks or Hydro One adds JS-only login checks. The settings page lets an admin pick `sync_mode = off | http | browser` (default `off`). Option 1 is small, fast, uses no browser image, and the mistenes code proves the flow exists today. **Note:** Green Button Connect My Data (OAuth, registered third parties) is the "proper" path. It isn't available to individuals today; see CONTEXT §7.

**Public price scraping** (built in v0.6.0 as §4.15, changed from the plan): not scheduled in the app; an admin clicks "Check for rate updates", and a monthly CI job watches the pages instead. The parse becomes a **rate proposal** that an admin must approve. Never auto-apply. Parse failure → reported plainly, nothing changes; the manual editor remains the source of truth.

### D5. Clock-offset detection (`offset_detection`) — built (moved up from Phase 6)
Clock modes: `device_standard_time` (fixed UTC−05:00), `fixed_offset` + `clockOffsetMinutes` (any fixed offset, −720…+840), `local_with_dst`. `offset_detection` joins the clamp's counted hours to the meter's hours by UTC instant for Toronto local time and fixed UTC−07:00 … UTC−02:00, and ranks them by Pearson r (the meter may measure more than the clamp: only the timing has to agree). A best clock needs ≥ 168 joined hours; a change is suggested only when it beats the current clock by ≥ 0.01. Data Health → "Clock check against the meter" shows every candidate and applies the suggestion with one click (`POST /api/sensors/:id/clock`, audited as `sensor.clock.apply` with the r that motivated it; re-derives the sensor; reversible the same way). On the real data the clamp clock is fixed UTC−04:00 (CONTEXT §6).

---

## 3. Data-quality rules (packages/core)

Every expected hour per sensor gets exactly one class: `ok`, `gap`, `dropout`, `duplicate_resolved`, `suspect_edge` (kept or excluded), `outlier`, `flatline`, `estimated`, `dst_ambiguous`.

| Rule | Default | Setting |
|---|---|---|
| Gap | expected hour with no row | — |
| Dropout | run of ≥ N consecutive 0.00 hours | `dropout_min_hours` (3), per sensor |
| Duplicate | same timestamp twice. Keep the later row unless it is 0 and the other is non-zero. Keep all raw values | `duplicate_policy` |
| Suspect edge | ok hour adjacent to a gap or dropout. **Excluded** if (a) kWh < `edge_factor` × the month's p05 of ok hours for that sensor (fallback 0.3 kWh if < 168 ok hours), or (b) it came from a duplicate with both values > 0 differing > 2×. Otherwise kept and flagged | `edge_factor` (0.5), `edge_fallback_kwh` (0.3), `edge_dup_ratio` (2), per sensor |
| Outlier | **Hard:** > cap (service A × 240 V / 1000; default 200 A → 48 kWh/h) → excluded. **Soft:** robust z = 0.6745 × (x − median) ÷ MAD > k against the same hour-of-week ±4 weeks, with MAD floored at max(MAD, 1 × median, 0.2 kWh) because hourly load is on/off-heavy → flagged, still counted. Fixture year: 4 soft outliers (summer spikes of 4–6.6 kWh vs a ~0.4 median), 0 hard | `service_amps` (default 200, editable per sensor), `outlier_k` (6), `outlier_mad_floor_rel` (1), `outlier_mad_floor_kwh` (0.2), `outlier_window_weeks` (4) |
| Flat-line | identical non-zero value ≥ 6 h | `flatline_hours` |
| DST anomaly | missing/duplicated hour at the DST switch vs `clock_mode` | `clock_mode` |
| Cross-checks | Σ raw HH vs DD per day; Σ raw HH vs MM per month; MM missing months; Efergy vs Green Button per day | tolerance 0.05 kWh |
| Coverage | measured hours / expected hours per day/month/year. < 90 % → incomplete everywhere | `incomplete_threshold` (90 %) |

Totals: **raw** (all rows as imported) ⊇ **cleaned** (ok + all edges) ⊇ **measured** (ok + kept edges, the default). Estimated values (imputation) are reported separately and never mixed into measured totals.

**Imputation** (opt-in per gap, never silent): leave missing | same hour-of-week median from ±4 weeks | temperature regression | Green Button × calibration.

---

## 4. Functional requirements and acceptance criteria

IDs are referenced from tests (`it("ING-3 …")`).

### 4.1 Ingestion
- **ING-1** Parse HH/DD/MM CSV (CRLF, padded values, quoted timestamps, NUL bytes), detected by content. Sensor ID comes from the header. *AC:* all fixtures parse; renamed files are still detected; DD dates have no control characters.
- **ING-2** Parse xlsx (`Sense`-style DateTime + kWh) with **ExcelJS**. Read cached cell values (not formulas); convert Excel serial dates as device-local naive time. Skip rows missing either value. Normalise period labels. *AC:* fixture xlsx → 324 rows, identical to HH Dec 1–14.
- **ING-3** Parse Green Button ESPI XML (Hydro One DMD) as source `hydro_one_meter` (format: CONTEXT §7.2). Intervals keep the utility's `cost` (CAD), `tou` code and quality: `readings.cost_cad`, `readings.tou_code`, and ReadingQuality 8 → class `estimated` (counted, flagged). Each `UsageSummary` becomes an `actual_bills` row with every detail line, normalised components and an equal-billing flag (newest import wins per meter and period; `GET /api/bills`). A customer-information (`RetailCustomer`) file is refused before anything is archived (audit `import.refuse`: filename and reason only). Meter hours enter the hourly analytics as fixed-EST device text, so plan comparison runs on meter data (Costs → Source: Account). *AC:* synthetic fixture tests (`tests/fixtures/synthetic/espi-hourly.synthetic.xml`, generated by `scripts/generate-fixtures.mjs` with the real structure); local-only real tests (`pnpm test:real`, `COACHPOTATO_REAL_DIR`) check TOU classification against `tou` for every hour, energy cost against the utility's interval cost, all bills and their components, the bill formula, plan comparison on meter data and the offset detection.
- **ING-4** Upload page: multi-file drag-and-drop, per file type, sensor, range, rows, and a **dry-run diff** (new / identical / conflicting / duplicates / dropout) before commit.
- **ING-5** Idempotent import. Raw file archived by SHA-256; re-importing an identical file is a no-op. Every raw row is kept (`raw_rows`, immutable). `readings` are **derived**: recomputed from raw rows for the affected sensor on every import or settings change, keyed by `(sensor_id, granularity, period_key)`. *AC:* importing all fixtures twice → identical DB content hash (`dbContentHash`: data tables only, natural keys, no surrogate IDs or wall-clock times); a fresh DB with the same imports gets the same hash.
  - *Refinement (Phase 2):* the key is `period_key`, the device-local text for Efergy/xlsx and the UTC instant for Green Button, not `period_start_utc`, because `period_start_utc` of a device hour depends on the sensor's `clock_mode` and would change identity when the mode is switched. `source` isn't in the key: an xlsx and an Efergy CSV of the same sensor describe the same reading and are compared (and conflict) rather than stored twice; `readings.source` records which file kind supplied the kept value.
- **ING-6** Conflict policy: prefer non-dropout (non-zero), then newer export (later data range end), then the later import. Every disagreement (> 0.0005 kWh) between files goes in `import_conflicts` (kept value and file, other value and file, reason), visible in the UI. Conflicts are derived too, so they always describe the current raw data.
- **ING-7** `/inbox` watcher: import, then move to `processed/` or `failed/` with a sidecar `.log`. It **polls** (default 5 s) rather than using fs.watch, which is unreliable on Docker bind mounts and SMB shares, and only imports a file once its size and mtime are unchanged between two scans. Name clashes get a timestamp suffix; nothing is overwritten. An inbox that isn't readable and writable never stops the server: the watcher pauses with one log warning, `GET /api/inbox` reports the `problem`, and scanning resumes once it is fixed.
- **ING-8** `POST /api/ingest/readings` (JSON) and `POST /api/ingest/rtl433` (JSON lines), with hashed, scoped, revocable API keys.
- **ING-9** Export cleaned hourly CSV/Parquet and a full backup download.
  - *Excel export (Phase 4, built):* `GET /api/export/xlsx?from&to&layer&basis&prices` returns an .xlsx (ExcelJS, written in `packages/core/src/export/workbook.ts`) for a chosen range and layer. Sheets: **Hourly** (the old Sense layout with corrected prices, plus Quality, Counted and Override columns), **Rates** (the price rows used, with effective dates and verified flags), **Monthly** (kWh, coverage %, TOU/ULO/Tiered $, TOU split, incomplete months marked), **Plans** (totals, cheapest, parameters) and **Data Quality** (issues, flags, overrides). Values come from `packages/core`; there are no formulas. Every sheet has a frozen header, filters and number formats. *AC:* the exported totals equal the API and golden totals (core and API tests). Phase 6 adds Bill and Coach-house statement sheets.
- **ING-10** Import delta summary: see §4.13.
- **ING-11** Banner when the last HH import is > 30 days old, naming the date from which hourly data will be lost. (Was ING-10 before v0.3.0; not built yet.)

### 4.2 Data quality — as §3. Data Health page: coverage calendar (365 days, hatched dropout), issue table (start, end, hours, kWh, est. $, suggested action, including every suspect edge), dashboard health score.

**Health score (as built, Phase 3):** the coverage of the last 12 months, i.e. a fixed 8,760-hour window ending at the last reading: included hours ÷ 8,760. Grade `good` ≥ 95 %, `fair` ≥ 80 %, else `poor`. Synthetic fixtures: 92.7 %, fair, 3 issues, 1 flag.

**Issue vs flag (definition):** every data-quality finding is one of two classes, set in `packages/core` (`groupClass`) and shown as two separate lists, each headed by its own count, so a count always equals the cards listed under it.
- **Issue:** data that is *missing or ambiguous*, i.e. the hour has no trustworthy reading or more than one: `gap`, `dropout`, `duplicate`.
- **Flag:** data that is *present but suspicious*, listed for review: `outlier`, `flatline`, `suspect_edge`, `dst_anomaly`. A flag can still change totals (implausible suspect edges and hard-cap outliers are excluded); the card says so.
The Data Health table lists every individual finding of both classes ("All findings").

**Date windows:** every total states the window it covers. Dashboard KPIs, coverage and peak hour: the last 12 months (8,760 h ending at the last reading); always-on load: the last 30 days; issues and flags: the whole series. Data Health totals: the whole series. Plan totals: complete months (≥ 90 % coverage), listed by name, never scaled to a year: the complete months skew to winter, so ×12/n would overstate the year. The est. $ column is deferred to Phase 6 (it needs the bill engine and imputation).

### 4.3 Tariff and bill engine
- **TAR-1** Effective-dated TOU, ULO and Tiered plans. Season switches May 1 / Nov 1. Prices from seeds (CONTEXT §4), `null` = needs price.
- **TAR-2** Classify any instant: weekday/weekend/OEB holiday, season, plan period. Holiday weekend-observance rule verified on oeb.ca and tested.
- **TAR-3** Itemised bill: commodity, delivery (fixed + volumetric + line loss, user-entered per rate class), regulatory, OER %, HST %. Custom billing cycles.
- **TAR-4** Reconciliation: actual bill total + kWh → variance and suggested calibration.
- **TAR-5** Tiered threshold scaling. The seasonal threshold (1,000 winter / 600 summer kWh/month) is scaled by the fraction of the period actually covered:
  - **Billing cycles (bill estimate):** the cycle threshold is Σ over the cycle's calendar-month parts of (season threshold for that part × days in the part ÷ days in that month). Season changes (May 1, Nov 1) are handled because each part uses its own season. The tiers are then applied **once**, to the cycle's total kWh against that summed threshold, not per part.
  - Setting `tier_proration` (effective-dated, editable): `calendar_month_parts` (default, as above) | `daily` (threshold ÷ days-in-year × 12 per day, summed by season). It exists so the method can be adjusted when reconciling against a real bill in Phase 6.
  - *AC (cycle spanning seasons):* cycle 2026-10-20 → 2026-11-19 inclusive (31 days) → Oct part 12 days × 600/31 = 232.26 + Nov part 19 days × 1,000/30 = 633.33 → threshold **865.59 kWh**. With 1,000 kWh in the cycle at 11.2/13.2 ¢ → **$114.69** (865.59 kWh at T1, 134.41 kWh at T2).
  - **Analytics / plan comparison (calendar months):** threshold × (measured hours ÷ hours in the calendar month, in real local time, so 743 in March and 721 in November when shifted; days × 24 in `local_with_dst`). Partial months at the data edges are scaled the same way, which is equivalent to scaling by days present.
  - The unscaled result is still computed and shown as a secondary value ("unscaled thresholds") so the effect is visible.
  - *AC:* fixture goldens (§7) give scaled Tiered $1,091.40 (default) and unscaled $1,084.90. Dec 2025 factor = 0.548 (408/744), Mar 2026 = 0.745 (554/744), Aug 2026 = 0.641 (477/744), Dec 2026 = 0.306 (228/744). A full 100 %-coverage month gives factor 1.000. A synthetic 15-day cycle in a 30-day winter month gives a 500 kWh threshold.

### 4.4 Analytics — the 16 views in BUILD-PROMPT §4.4, with global date range, sensor, plan, layer and "show estimated" controls. Plan comparison uses only months with ≥ 90 % coverage, or labels them.

**Delivered in Phase 3 (Web v1):** views 1 (hourly series with gap/dropout/excluded shading and zoom), 2 (daily bars with 7-day mean; calendar heatmap), 3 (hour × day load shape), 4 (monthly plan comparison; the winner is decided on complete months only, incomplete months are faded, starred and labelled), 5 (TOU split), 7 (KPI tiles: last-12-months kWh, average per measured day, always-on load = p05 of 00–05 h over the last 30 days, peak hour). Every chart has units, exact tooltips, a table view and CSV export; missing data is hatched, never drawn as zero. Aggregation lives in `packages/core/src/analytics/` (`series.ts`, `plans.ts`). Not yet: the global sensor/plan/layer selectors and "show estimated" (no imputation or layers yet; one CT sensor is picked automatically), and views 6, 8–16.

**Tooltips and glossary (v0.2.0, built):** every metric (KPI tiles, chart cards, Data Health totals and issue kinds, data layers, plan cards, coach-house statement columns, clock check, import results) has an ⓘ (`components/info-tip.tsx`, Radix Popover): it opens after 400 ms of mouse hover, on keyboard focus (Escape closes) and on tap (tap outside closes), and links to its entry on the Glossary page (`/glossary`, filterable). All text comes from `apps/web/src/lib/glossary.ts`; it explains meaning and method and names settings instead of tariff numbers. `term` is a required, typed prop on `Kpi` and `ChartCard`. *AC:* `apps/web/test/glossary.test.ts` (every referenced key exists, every entry is used, none empty or duplicated, no prices or OER/HST rates); Playwright `01e-glossary` (every rendered ⓘ on every page resolves; hover timing on a fake clock; keyboard; touch; glossary page).

### 4.5 Coach house on a shared meter — `sensor.role = whole_home | sub_unit`, **default `sub_unit`** (built in the Part 3 update)
- **A1 is false** (CONTEXT §8, confirmed 2026-12-14): there is **one** Hydro One meter for the property, measuring the main house **plus** the coach house. The Efergy clamp measures the coach house only, so it is a sub-meter on that shared meter.
- **Join:** clamp hours are joined to meter hours by UTC instant using the clamp's clock (`fixed_offset`, `local_with_dst` or standard time). A clamp hour counts when it has a value and is included (ok, kept edges, outliers within the cap).
- **Main house = meter − coach house** is a first-class series (Coach house page, monthly chart and table). Hours where the clamp reads more than the meter are clipped at 0 and flagged `negative_residual` (clamp error).
- **Gap estimation** (setting `coach.gapEstimation`, default **off**, toggle on the page): for an hour the clamp missed, coach = max(0, meter − main-house profile[month, hour of day]). The profile comes from overlap hours; a month with < 50 % clamp coverage borrows the nearest months until it has enough. Estimated kWh are marked "estimated" everywhere.
- **Statement**, per calendar month or per real bill period (from the Green Button UsageSummaries), optionally limited to a date range:
  - kWh and all-in cost split into off/mid/on, with totals and percentages;
  - energy = coach kWh × the utility's own hourly price (interval cost ÷ interval kWh);
  - delivery (volumetric part) and regulatory = coach kWh × ¢/kWh; OER = −% of the pre-rebate subtotal (effective-dated `tariff.oer`); HST = % of the same subtotal (`tariff.hst`);
  - the delivery rates are **derived** from the bills by least squares (delivery = $/day × days + ¢/kWh × kWh; regulatory = ¢/kWh × kWh, no intercept) and shown with their largest per-bill error. They are editable (`coach.rates`; null = derive) with a "re-derive" button;
  - fixed monthly charge (`coach.fixedCharge`): **default `not_included`** (the account's $/day charge is shown separately), or `kwh_share` | `half` (50/50) | `fixed_percent` | `none`. A split share gets OER and HST like the rest;
  - rows with < 90 % clamp coverage are marked **estimated**;
  - the same columns go in the Excel export (Coach-house sheet).
- **Plan advice comes from the account.** Hydro One prices the whole account on one plan, so when the clamp is a `sub_unit` and meter data exists, the Dashboard "Cheapest plan" card compares plans on the meter's hours and says "for the whole Hydro One account" (`GET /api/analytics/overview` returns `costs.source = "account"`), and Costs & Plans opens on **Account (meter)**. The clamp view stays available, labelled "Coach house only — informational; the plan applies to the whole account". A `whole_home` clamp, or no meter data, keeps the clamp as the source.
- API: `GET /api/coach?by=month|bill&from&to&estimate`.

### 4.6 Calibration — global or per-period factor (default 1.0). Raw vs calibrated shown side by side when ≠ 1. For a **sub-unit on a shared meter** calibration against the meter does not apply (the meter also measures the main house), so the field is hidden with an explanation. Clock-offset detection (D5) still works, because the coach house's load shape is visible in the meter's hourly profile. Calibration stays for a `whole_home` clamp.

### 4.8 Hydro One sync — see D4.

### 4.9 Overrides — layers raw → cleaned → adjusted → calibrated, with a layer toggle on every chart (default calibrated). `reading_overrides` (set / scale / exclude / real_zero, reason required, one-click revert). Manual readings (e.g. monthly kWh from a paper bill). "What changed?" diff.
- *As built (Phase 4):* **raw** counts every non-gap hour as recorded; **cleaned** is the stored readings; **adjusted** applies active overrides in creation order **on read** (a rebuild can't lose them); **calibrated** multiplies adjusted by the sensor's `calibrationFactor`. Ops: `set` (kWh for every hour in range), `scale` (% of counted hours), `exclude`, `real_zero` (gap/dropout hours become a counted 0), `known_total` (spreads total − measured evenly over gap/dropout hours; it warns instead when the difference is negative or there are no gaps). Creating one returns its effect (hours, kWh before/after, warning). Revert sets `reverted_at`; rows are never deleted. Data Health and the health score always use the cleaned layer. The header's layer select is stored per browser and sent as `?layer=`. Usage → "Adjust this range" opens Adjustments with the zoomed hours.
- *Settings (built):* every number is editable and audited, with "Restore default" (`PUT /api/settings/:key`, `null` = default): instance name, complete-month threshold, TOU/ULO period rules, summer months, tier thresholds, OER, HST, extra/removed holidays, nightly backup on/hour/keep. Price rows (`tariff_prices`) are edited per plan with effective dates; overlapping rows are refused; unknown prices stay `null` and rows carry `verified` + source. Sensors: name, clock mode, calibration factor, dropout/edge/outlier settings (saving re-derives that sensor). *v0.6.1:* every setting and control must change some output (an API response, a file or a job's result); `apps/api/test/settings-effect.test.ts` fails for a setting without a proven effect, and `apps/web/test/settings-editors.test.ts` for one without an editor. Location (no weather yet) and the sensor voltage (imported files already carry the hub's kWh; only live capture would use it) were removed from the UI for that reason. The Calibrated layer reads "same as Adjusted (factor 1)" while every factor is 1.
- *Deferred:* manual readings, per-period calibration, effective-dated period definitions (Phase 6).

### 4.10 Backup / restore / rebuild / reset
- **OPS-1** Backup zip: `VACUUM INTO` snapshot + raw archive + settings JSON + `manifest.json` (app/schema version, checksums, created_by). Nightly, keep N. Optional second path.
- **OPS-2** Restore: validate checksums → auto-backup current → restore → migrate.
- **OPS-3** Rebuild from raw: wipe derived tables, re-import in original order, re-apply overrides. *AC:* deterministic DB hash.
- **OPS-4** Factory reset: type the instance name; takes an automatic backup first.
- **OPS-5** CLI: `coachpotato backup | restore <file> | rebuild | reset-admin-password | factory-reset`.
- *As built (Phase 4):* backups are `CONFIG_DIR/backups/coachpotato-[name-]YYYYMMDD-HHMMSS-<reason>.zip` (Toronto time) with a `.json` sidecar; reasons manual, nightly, pre_restore, pre_rebuild, pre_reset, cli. The manifest records format version, app version, applied migrations, audit head hash and a SHA-256 per file. `BACKUP_COPY_DIR` copies each new backup to a second folder. Nightly: once per local day at/after `backup.hour`, pruning nightly backups beyond `backup.keep`. Restore refuses non-zips, missing manifests, checksum mismatches, a failing SQLite integrity check or a newer schema, and changes nothing in that case; it swaps the database in-process (a proxy DB handle) and migrates. Rebuild checks each archived file's SHA-256 and gives an identical `dbContentHash` (which covers overrides, settings and tariff prices). Factory reset starts a new audit chain whose first row names the safety backup. CLI (`pnpm coachpotato …`, `node apps/api/src/cli.ts`): with the server running it calls loopback-only `/api/control/:command` using the token in `CONFIG_DIR/control.json` (mode 600, new per start); otherwise it opens the files directly.
- *v0.6.1:* the Backups card says where backups go, whether a second copy (`/backup-copy`) is set, and the last nightly run with its result. Each nightly attempt is recorded in `backups/nightly-status.json`; a failure is audited once per Toronto day (`backup.nightly_failed`) and retried on the next tick; a failing second copy keeps the backup and is recorded. **Download database (.sqlite)** (admin, `GET /api/maintenance/database?copy=without-credentials|full`): a `VACUUM INTO` copy; without credentials, password hashes are blanked, sessions (with their CSRF tokens) deleted, invite and reset token hashes replaced, then the copy is vacuumed again; audited as `database.download`. `docs/DATA-MODEL.md` describes every table and column; it's generated from the Drizzle schema by `scripts/data-model.mjs`, and CI fails when it's out of date.

### 4.11 Users, roles, audit
- **AUTH-1** First-run wizard creates the admin (argon2id, minimum length 12). The setup endpoint locks once an admin exists. No default credentials. argon2id comes from Node 26's built-in `crypto.argon2` (m = 19 MiB, t = 2, p = 1, PHC string), so there's no native password-hashing addon to build or check for AVX2.
- **AUTH-2 (Phase A)** Sessions (httpOnly, SameSite=Lax, Secure over HTTPS), password change, login rate limit and lockout. Session tokens are stored only as SHA-256. Mutating requests need the session's `X-CSRF-Token` and, when an `Origin` header is present, the same origin. Login: 10 requests/min per IP; 5 failures lock the account for 15 min with the same generic error (no username probing). A password change ends the user's other sessions.
- **AUTH-3 (Phase B)** Roles admin / editor / viewer, invites, disable (never delete).
  - *As built (v0.2.0):* roles nest. **Viewer** reads everything a dashboard shows, including the Excel/CSV export, imports list and inbox status. **Editor** adds imports, overrides, sensor/clock, settings and tariff edits, and rebuild from raw. **Admin** adds users and invites, backups (create, download, restore), factory reset, backup settings (`backup.*`) and the audit log.
  - Every route declares `config.access` (`public`, `viewer`, `editor`, `admin`, or `control` for the CLI token). One `onRequest` hook enforces it after the session lookup and CSRF check, before body validation, so a refused role gets 401/403, never a 400. A route without `access` is refused with a 500 (fail closed); plugin routes (API docs, static web files) are public by URL prefix. The UI hides what a role can't use; it never decides access.
  - *AC:* `apps/api/test/access.test.ts` discovers every route from the app, fails on a route without `access` or one missing from its hand-written table, and runs the full role × route matrix (anonymous, viewer, editor, admin, a disabled user's leftover session, a session without CSRF).
  - **Invites:** an admin picks the username and role; the app shows a one-time link `…/invite#<token>` once, to copy. Token: 32 random bytes; only its SHA-256 is stored (`invites`). Valid 7 days, revocable. The token is in the URL fragment, which browsers never send to the server, so it can't reach request logs; the page posts it in the body. Accepting sets the password (AUTH-1 rules) and signs in. Nothing is emailed; the app makes no outbound requests other than the admin-started rate checks (RS-5).
  - **Reset links:** an admin issues `…/reset#<token>` (`password_resets`, SHA-256 only), valid 24 h; a new link revokes the previous one; none for a disabled user. Using it sets the password, clears a lockout, and ends all of that user's sessions. `coachpotato reset-admin-password` (OPS-5) stays the way back in when no admin can sign in.
  - Invite accept/preview and reset/preview are public and rate-limited like login (10/min per IP); every unusable link gets the same message.
  - **Disable/enable:** disabling sets `disabled_at`, deletes the user's sessions and voids open reset links; the session lookup also refuses a disabled user. Role changes apply on the user's next request (the role is read per request). The last active admin can't be disabled or demoted (checked inside the write transaction).
  - **Audit:** `user.invite_create|invite_refused|invite_revoke|invite_accept`, `user.role_change|role_change_refused`, `user.disable|disable_refused|enable`, `user.reset_link_create`, `auth.password_reset`, and `…_failed` variants for unusable links. No token or hash is written to the audit log.
  - Migration `0004_auth3_invites_resets` only adds the two tables (a test applies it to a v0.1.x database and checks every existing table, index and trigger is unchanged and every row kept); the usual `pre_migrate` backup is written first.
- **AUTH-4 (Phase C, optional)** OIDC; trust `Cf-Access-Authenticated-User-Email` only when enabled.
- **AUD-1** Every mutating action by users and the system writes an append-only `audit_log` row (actor, role, IP, action, entity, before/after diff, request id, `prev_hash`). No update or delete API. CSV export. *AC:* hash chain verifies; tampering is detected.
  - *As built (Phase 2):* `hash = sha256(prev_hash + canonical row)`; SQLite triggers refuse UPDATE/DELETE. Handlers write specific actions (`auth.login`, `import.commit`, `sensor.update` …); an `onSend` backstop writes `request.rejected` for any mutating request refused before a handler (401/403/429). Refused requests are audited too. The acceptance test discovers every mutating route from the app, so a new route fails it until it's covered. *Limit:* deleting the newest rows can't be detected from the DB alone; `GET /api/audit/verify` returns the head hash, and backups record it (Phase 4).

### 4.13 Observability (v0.3.0)
Audit and logs are separate. The **audit log** (AUD-1) is permanent and tamper-evident: who changed what. **Logs** are disposable and rotate: what the server and the browser did, for diagnosing problems. Every response carries an `X-Request-Id`; audit rows, server log lines and client network events record it, which links the three. The app still makes no outbound requests other than the admin-started rate checks (RS-5).

- **ING-10** Import delta summary. At commit, the derived readings of each affected sensor and granularity are compared before and after: new, changed, unchanged and removed periods, the range before and after, conflicts added and kWh added (`computeDelta`, `packages/core/src/ingest/delta.ts`). The dry run estimates the same from the file against what is stored (`previewDelta`: "Will add 27 hours …"). One plain sentence per sensor (`describeDelta`) is shown on the Imports page (preview and result), stored in the `import.commit` audit row (`after.delta`, `after.summary`) and written to the inbox `.log` sidecar (`summary`). The Dashboard shows **Data through**: the clamp's last stored hour (device clock), the meter's (Toronto time) and the last import. *AC:* a synthetic rolling-window export pair (`tests/fixtures/synthetic/rolling/day1|day2`, sensor 000000, made by `scripts/generate-fixtures.mjs`: day 2 = day 1 minus its first 24 hours plus 27 new hours, DD one day later, MM byte-identical) gives exactly 27 new hours, keeps the 24 dropped ones, 0 conflicts, MM "already imported" (core, API and Playwright tests). A local-only test runs the same check on two real consecutive exports when `COACHPOTATO_REAL_DATA_DIR` names a folder of dated export folders; its expected values come from the files themselves.
- **AUD-2** Audit page (admin): **Activity → Audit**. A timeline grouped by day (Toronto); each row is one plain-English sentence (actor, action, target, key numbers). Filters: user, category (sign-in, imports, settings, users, backups, maintenance, system), outcome (success / refused), date range, text. A detail panel shows a field-by-field before/after diff, IP, the actor's role at the time, the request ID (links to Logs filtered by it) and the raw JSON. The chain-integrity badge comes from `GET /api/audit/verify`; CSV export stays. Keyset pagination (newest first), fast with 100k rows.
- **LOG-1** Server logs: stdout as before (Unraid's `docker logs`), plus NDJSON files in `CONFIG_DIR/logs/`, one per day, rotated by size. Retention: 14 days or 50 MB in total, whichever comes first (`logs.retentionDays`, `logs.maxMb`, editable in Settings → Maintenance, audited). An in-memory ring buffer feeds the live view. Request lines for the log endpoints themselves and the health check are kept off the Logs page (they stay on stdout).
- **LOG-2** Client logs: the web app records, each with a category and a one-line summary: `error` (exceptions with stack), `unhandled_rejection`, `console` (error and warn), `network` (method, route path without query values, status, duration, request ID; never bodies), `navigation` (from → to), `interaction` (clicks on buttons, links and tabs by accessible name and page; never typed values or input contents), `performance` (page load; API calls over 2 s) and `app` (version, session start, visibility). Sent in batches (every 5 s or 20 events, `sendBeacon` on page hide), at most 100 events a minute per page, to `POST /api/logs/client`. Signed-in events are tagged with user and role; events before sign-in are accepted as anonymous with a tighter rate limit.
- **LOG-3** Logs page (admin): **Activity → Logs**. Columns time, source (server / client), category, level, user, summary; a legend for the categories; filters for source, category, level, user and text; a live stream (SSE) with Pause / Resume and an "N new" counter while paused; a request ID opens every server line, client event and audit row for that request; the filtered view exports as NDJSON.
- *As built (AUD-2, LOG-3):*
  - `apps/api/src/audit-view.ts` maps each action to a category, an outcome (refused when the status is ≥ 400, or the action is `*_failed`, `*_refused`, `*_rejected`, `*.reject`, `*.refuse`, a lockout, `request.rejected` or `import.error`) and a sentence. Actions without a template read "actor: action words (entity)".
  - `GET /api/audit` takes `user`, `category`, `outcome`, `from`/`to` (Toronto dates), `q` and `before`/`limit` (keyset by id, at most 500). It filters in SQL and returns the user list with the first page.
  - A test seeds 100k rows and keeps every filter under 750 ms.
  - Web: `/activity/audit` and `/activity/logs` (`?requestId=`), admin-only in the nav. Other roles get a 403 notice on the page, and the API refuses them anyway.
  - The live view holds at most 2,000 streamed rows; older ones are paged from the store.
  - Static files (`/assets/…`) are logged to stdout only, never to the Logs page.
- **LOG-4** Redaction: passwords, session and CSRF tokens, cookies, `Authorization` headers and invite/reset tokens never reach a log. URLs lose their fragment and query values; keys that name secrets are replaced with `[redacted]`, and token-shaped strings in free text are masked. *AC:* one test sends secrets through every path (server request logging, client events, console messages, URLs, nested data) and finds none in the log files, the ring buffer or the API.
- *Access:* log and audit reads are admin; `POST /api/logs/client` is public and rate-limited; the route/role matrix covers them.
- *As built (LOG-1, 2, 4):* `apps/api/src/logs/store.ts` (files `coachpotato-<UTC date>-<part>.ndjson`, a part is at most 10 MB or a fifth of the size cap; ring buffer 5,000 entries; if the folder can't be written, logs stay in memory with one stdout warning), `redact.ts` (LOG-4), `routes/logs.ts`. Fastify's own request logging is replaced by one `request completed` line per request (method, path with query values replaced, status, time), written to stdout and the store; `/api/logs*` and `/api/health` stay off the Logs page. `POST /api/logs/client` (batches of up to 50 events) skips the CSRF token (the Origin check stays) and never writes audit rows, not even for refusals, so a public endpoint can't fill the audit log; 60 requests a minute per signed-in user, 10 per IP before sign-in. The user and role come from the session cookie, never from the event. `apps/web/src/lib/telemetry.ts` captures the browser side.

### 4.14 Efergy-first costing (v0.5.0)
Every number works with the Efergy data alone; Hydro One data enriches it and never gates it. Built after a clean slate on real data changed figures twice. The diagnosis: the reset silently returned the clamp's clock (UTC−04:00 → EST) and gap estimation (on → off) to their defaults, the Coach house page needed the meter, and the Dashboard's plan card switched from the clamp to the whole account when meter data arrived.

- **EFC-1 Provenance.** Each figure carries a badge: **Measured** (clamp kWh), **Estimated** (computed from published prices and rates, or a gap fill) or **Billed** (from a Hydro One bill and the meter's own hourly prices). A row that mixes billed and estimated hours is Estimated, with the billed share in its tooltip.
- **EFC-2 Delivery rates table.** A dated, editable table of Hydro One residential delivery and regulatory rates per rate class (UR, R1, R2). Each row holds:
  - the monthly service charge;
  - the distribution volume charge (net of credit adjustments);
  - retail transmission network and connection (¢/kWh, adjusted) and the line loss factor;
  - WMS (with CBR) and RRRP (¢/kWh, adjusted);
  - the Smart Metering Entity charge and the standard supply admin charge ($/month);
  - the Distribution Rate Protection cap ($/month, R1 and R2);
  - verified, source and source URL.

  Unknown values are `null`. It's stored as the `delivery.rates` setting (audited per change), with `delivery.rateClass` (default R1) and `account.plan` (default TOU; the plan the account is billed on, used for estimated energy). Seeds: OEB rate order EB-2025-0030 (effective 2026-01-01, riders to 2026-12-31) cross-checked with hydroone.com/rates-and-billing.
- **EFC-3 Estimated costs.** The rates for an estimated hour are $/day + ¢/kWh, from the first of:
  1. `coach.rates` (Settings);
  2. a fit to the bills (≥ 3 bills; robust, Huber-weighted least squares of delivery on days and kWh, regulatory on kWh);
  3. the published table: fixed per day = (service charge, capped by DRP, + SME) × 12 ÷ 365; delivery ¢/kWh = distribution volume + (network + connection) × loss factor, plus line losses = energy × (loss factor − 1); regulatory ¢/kWh = (WMS + RRRP) × loss factor.

  Energy uses the clamp kWh × the dated RPP price for the account's plan and the hour's period (Tiered: the tier-1 price). OER and HST are as before. Each row names the method it used.
- **EFC-4 Billed costs.** An hour is billed when a bill period covers its date and the meter has that hour: energy at the meter's own hourly price, delivery and regulatory at that bill's own volumetric rates. The bill's rates are (bill delivery − fixed per day × days) ÷ kWh, and regulatory ÷ kWh, with the fixed per day from the method above. Billed rows also show the estimate for the same hours and the difference (estimated vs billed), so the estimate's accuracy is visible.
- **EFC-5 Rate coverage warning.** When any costed date falls outside the delivery table or the RPP table, the nearest row is used and a warning names the dates, e.g. "Delivery rates after 2026-12-31 not set — check hydroone.com/rates and the OEB".
- **EFC-6 Coach statement without the meter.** The statement is defined by the clamp's hours (Toronto time through the clamp's clock), not the meter's, so it's available with Efergy data alone; unbilled months appear as Estimated, never blank. The fixed-charge option works the same way. Its kWh share uses the meter where it has the hour, else the measured share over the overlap; with no meter at all, "kWh share" has no value and says so. Main house vs coach house still needs the meter.
- **EFC-7 Gap estimation.** Clamp gaps (with `coach.gapEstimation` on) take the best available method per hour:
  1. **estimated (meter)**: the meter minus the main house's [month, hour] profile, as before, where the meter has the hour;
  2. **estimated (pattern)**: the mean of the same local hour of the week over the surrounding ±4 weeks of measured clamp hours (at least 2 samples).

  An hour with neither stays missing. The statement shows the kWh of each kind.
- **EFC-8 Clock proposals.** The clock never changes automatically. When the meter correlation suggests another offset, Data Health shows a proposal with the evidence (r per candidate, hours compared); applying it is a click, audited with r. The Dashboard links to the proposal while it's pending.
- **EFC-9 Import moves.** Imports never change past numbers silently. Around each committed import the API snapshots, per month, the coach-house cost with its provenance and the clamp kWh. The import summary, its audit row and the inbox `.log` list every month that moved, from what to what and why, e.g. "Nov 2026 coach cost: $142.00 estimated → $151.00 billed". Reasons: now billed / no longer billed (provenance changed), new clamp readings (measured kWh changed), gap estimate changed (meter or pattern fills changed), prices or rates (naming the new rate method when it changed, e.g. "rates now: Fit to 4 bills"). Months the import adds are counted, not listed.
- **EFC-10 Plan card.** The price plan applies to the whole account and the coach house can't choose its own, so when meter data exists the Dashboard's cheapest plan and Costs & Plans lead with the whole account (the meter). Without meter data, the clamp's own comparison is the fallback, labelled "coach house only — estimate; the plan applies to the whole account". An import that brings the first meter data therefore changes the card's subject, by design; Costs & Plans keeps the clamp view one click away.
- **EFC-11 Two kinds of clean slate.** Both admin-only and audited, both behind their own confirmation screen, and both write a backup first (`…-pre-clear-data.zip` / `…-pre-reset-all.zip`), whose filename the result shows so it can be restored.
  1. **Clear data, keep settings** removes imported files, readings, raw rows, bills, conflicts, quality issues and overrides. Its confirmation lists, from the live database, "Will be deleted" (counts) and "Will be kept" (the actual values: each sensor's clock, gap estimation, coach options, edited tariff and delivery rate rows, rate class and plan, users, log retention and the rest of the non-default settings). Sensors stay, so a re-import keeps their settings.
  2. **Reset everything (start from 0)** also returns every setting, the tariff and delivery tables and the sensors to their defaults. Users and the audit log stay. Its confirmation lists every value that will revert (current → default) and needs the instance name typed.

  The audit row records the kept or reverted list. The CLI `factory-reset` (everything, users included) is unchanged.
- **EFC-12 Download link.** On the Hydro One data page, the Imports page and the stale-data banner, the button "Download from Hydro One" opens https://www.hydroone.com/myaccount/green-button-download-my-data in a new tab (the user signs in there). Three lines say: sign in; the Green Button icon under Account Strength; download up to 24 months and drop the XML here or into the inbox share.

*AC:*
- Synthetic Efergy-only data gives non-empty costs on every page with Estimated badges.
- Adding the synthetic Green Button file switches the covered periods to Billed, and the import result lists the moved months.
- Unit tests cover the calibration fit (≥ 3 bills, robust to one bad bill), pattern gap fill and the rate-table boundary warning.
- Golden: on the synthetic set, estimated vs billed coach cost for the billed periods is within the tolerance stated in §7.
- Local-only: the same checks on real data (`pnpm test:real`).

### 4.15 Rate sources and "Check for rate updates" (v0.6.0)
Published prices and delivery rates change once or twice a year. An admin can fetch them from the official pages on demand, see what would change and approve it. Nothing is applied without that approval, and nothing is fetched without a click.

- **RS-1 Sources (Settings → Rate sources, admin).** A list of `{name, url, enabled, template}`, seeded with the OEB electricity-rates page (RPP prices: TOU, ULO, Tiered) and Hydro One's rates page (residential year-round delivery and regulatory rates). Sources can be added, edited, disabled and removed. Each template save is a new numbered version (kept, audited); any version can be restored by saving it again. A reset (clean slate "Reset everything") returns the seed sources.
- **RS-2 Templates (declarative JSON, never executed).** A template says which dated table it fills (`rpp` or `delivery`), the source type (`html-table` or `pdf-text`), how to find each value (a CSS selector, an index and a "text before" regex to pick a table, then a row and a column regex per cell; for PDFs, a regex per value inside a section), the unit of each value (¢ or $, per kWh or per month, factor), how to read the effective date (a regex and a date format, from the page or the text above a table), how to end the row (open, N months, or the end of the row it replaces), and a validation range per value. A value can be the sum of several cells (e.g. Hydro One's credit and cost adjustments); "N/A" and "-" count as absent in a sum and as a failure for a single value. Delivery fields the page doesn't list are named in `carryOver` and kept from the row in effect, shown as kept. Schema and a worked example: `docs/RATE-TEMPLATES.md`.
- **RS-3 Test.** Per source, a dry run: fetch, parse and validate, then show every parsed row and each validation result. Nothing is saved. A template can be pasted, imported from a file and exported to one.
- **RS-4 Check for rate updates (button, admin).** Fetches every enabled source, on click only. The result lists per source either the error, in plain words, or a diff against the stored dated tables: new rows, changed values (old → new), rows that would be end-dated, unchanged rows, effective dates and source URLs. **Apply** writes the approved sources' changes in one transaction; a check is refused if the tables changed after it. A source whose parse failed or failed validation contributes nothing: a partial parse is never applied. Applied rows are `verified` and name the source, URL and check date. Both the check and the approval are audited.
- **RS-5 Fetching.** Only `https` URLs from the source list. Private, loopback, link-local, CGNAT, multicast and reserved addresses are refused, for every redirect hop too (at most 5); the connection goes to the address that was checked. 20 s timeout, 5 MB limit, no cookies, no credentials, only a generic `User-Agent` and `Accept`; nothing about the user or the instance is sent. **The app makes outbound requests only when an admin clicks "Check for rate updates" or "Test", and only to the listed sources.**
- **RS-6 Monthly CI check.** A scheduled GitHub Actions job runs the seed templates against the live pages and opens (or comments on) an issue when a page no longer parses or its rates differ from the shipped seeds.
- *AC:* parser unit tests on saved page snapshots (`tests/fixtures/rates/`), including a changed rate, a missing table, a value outside its range, a wrong unit and a PDF; fetch tests refuse `http`, private and loopback addresses and a redirect to a private address; API tests: test saves nothing, check + apply writes the rows and audit, a failed source changes nothing, a stale check is refused, viewers and editors get 403; Playwright: edit, test and save a template, run a check, review the diff and apply it.

### 4.16 Tenant statements (v0.7.0)
A statement turns the coach-house figures for a period into a document for the tenant: a numbered PDF, laid out like a utility bill but issued by the landlord. It is **not** Hydro One branded: no Hydro One logo, colours or name as issuer.

- **TS-1 Same numbers as the Coach page.** A statement's figures are the `total` row of the coach statement engine (`coachReport` with `from`/`to` and, for a bill period, `by = bill`), with the same provenance, gap estimation setting and rates. The charges table lists energy per TOU period (kWh × average ¢/kWh = $), delivery, regulatory, the OER credit, HST, the fixed-charge share, adjustments and the total. Lines are rounded to the cent by largest remainder, so they add up exactly to the rounded total; each line stays within a cent of its exact value. *AC:* a test proves the PDF's total and lines reconcile to `/api/coach` for the same period to the cent.
- **TS-2 Periods.** A calendar month (default: the last complete month), a bill period (from the imported bills) or a custom date range. "At a glance": kWh, average per day, vs the previous period (same length, just before) and vs the same period a year earlier, each "—" without data. 13-month usage bars end with the statement's month and are labelled with month initials, the year shown once on each side of the year boundary ("N", "D '25", "J '26", …); estimated months are lighter, partial months (fewer days with data than the month has) are drawn as outlines, months without data are hatched. Page 2 has daily bars; days without data are hatched, never zero.
- **TS-3 Lifecycle.** Admin and editor create, regenerate, issue and void; viewers view and download. A **draft** stores only its parameters (period, fixed-charge override) and always shows the current figures (an HTML preview built from the same document model as the PDF). **Issue** assigns the next number `<prefix>-<year>-<NNN>` (year of the issue date in Toronto; numbers are never reused, voided ones included), stores an immutable snapshot (the document model as JSON, the PDF and its SHA-256) and is audited. An issued statement never changes: database triggers refuse any change to its number, period, snapshot or PDF, and its deletion; its status only moves forward (draft → issued → void), and a void statement's reason is fixed too. Issuing writes in one transaction that re-checks the number and the other statements, so two issues at once get different numbers. **Void** needs a reason and is audited; the statement stays listed as void, and its PDF stays downloadable unchanged. **Re-issue** starts a new draft with the same parameters, linked to the voided one. Two issued (non-void) statements can't overlap.
- **TS-4 True-up.** When a statement is issued, every earlier issued, non-void statement is recomputed with its stored parameters. If its total now differs from what it settled at (its issued total plus adjustments already carried by later non-void statements) by a cent or more, the new statement adds "Adjustment for statement <no.> (<reason>): ±$X", itemized by line (energy, delivery, regulatory, OER, HST, fixed share). Reason: "estimated, now billed" when the billed share rose since the statement was last settled (the brief's "estimated → billed"; the embedded font has no arrow), else "rates or data changed". Each adjustment is stored with its exact per-line figures and the billed share it settles to. The adjustment is part of the total due. Statements may be issued for estimated periods; there is no payment ledger (statements stand alone).
- **TS-5 HST.** Default **pass-through**: the HST Hydro One charged on the coach house's usage is a line, "HST paid to Hydro One on this usage (recovered at cost)", added to the total like every other line (its detail shows the rate and the pre-rebate subtotal); the landlord adds no HST of their own. If the landlord is registered, **charged** mode shows "HST 13% (no. …)" as a line. The total is the same either way.
- **TS-6 Fixed charge.** Off by default: a statement charges no share of the account's fixed monthly charge, whatever the Coach page shows. A draft can choose one (kWh share, half, fixed %). The reconciliation test uses the Coach page with the same choice.
- **TS-7 Layout.** Page 1: issuer and tenant blocks, statement no., issue date, period, due date (issue date + `statements.dueDays`), an "Amount due" box, at a glance, 13-month bars, the charges table; estimated lines carry a footnote mark. Page 2: daily usage, "How this is calculated" (sub-meter, kWh of gaps estimated and their share, rate methods and the Hydro One bills used, provenance), the Hydro One bills referenced (bill period; the dates covered, e.g. "Nov 1–5, 5 of 30 days" or "All 30 days"; the bill's total; "Charged on this statement", the coach-house usage for those days; and a line for days no bill covers yet), payment instructions, contact. Every page's footer: "Prepared by <issuer> from this household's Hydro One bills. This is not a bill from Hydro One." + statement no. + "Page x/y". Addresses keep their line breaks. The HTML preview is always light (white background, light colour scheme), like the paper. Filename `coach-house-statement-<no.>.pdf`.
- **TS-8 PDF.** Rendered on the server with pdfmake (pure JavaScript, on pdfkit; no browser, no native code), fonts embedded, charts drawn as vectors, nothing fetched. The issue time is the PDF's creation date and is kept in the snapshot, so a snapshot re-renders to the same bytes. Must pass OPS-6 and the LAN smoke.
- **TS-9 Settings → Statements** (admin): issuer name, address and contact; tenant name, unit and address; due days (default 14); payment instructions; basis text (default "Coach-house share of the household's Hydro One bills, measured by the in-house energy monitor, per our lease"); HST mode and number; numbering prefix (default `CP`). Issuing needs an issuer name and a tenant name.
- **TS-10 Personal details.** Issuer and tenant details are never written to server logs, and their audit rows record which fields changed, not the values. They never enter the repo; tests and screenshots use "Sample Landlord" and "Sample Tenant". Issued statements are records: "Clear data" and "Reset everything" keep them (drafts are deleted); a factory reset or a restore replaces them with the database.
- *AC:* API tests: reconciliation to the cent (month, bill period, custom range, fixed-charge override); true-up math after bills arrive (estimated → billed) and after a rate change, with no second adjustment once settled; void and re-issue (new number, link, voided adjustments don't count as settled); immutability (the trigger refuses updates; an issued snapshot and PDF are unchanged after a re-import and a rebuild); numbering per year; overlap refused; roles. PDF text extraction finds the total, the lines, the statement no. and the footer on every page. Playwright: create → preview → issue → download, and void → re-issue.

### 4.17 Version and About (v0.8.0)
- **AB-1 Version label.** The sidebar footer shows the version on every page, `v<semver> · <short commit>` (`· dev` for a build without metadata); the sign-in pages show `v<semver>` only (from the public `/api/health`). The label is a button that opens the "About Coach Potato" dialog (keyboard accessible; Escape closes and focus returns to the label).
- **AB-2 Build metadata.** Injected at build time, never fetched: Docker build args `APP_VERSION`, `GIT_COMMIT`, `BUILD_DATE` (UTC ISO) become environment variables and the OCI labels `org.opencontainers.image.version/revision/created`. CI and the release workflow pass them; a local build keeps the defaults (`dev` / `unknown`) and the app reports a dev build with the `package.json` version and no commit or date.
- **AB-3 `GET /api/about`** (viewer): `app` (version, dev flag, commit and its GitHub link, build date, release-notes link to `releases/tag/v<version>`, repository, MIT licence with the LICENSE copyright line, the README credit) and `components`. Admins also get `runtime`: Node.js, platform (Docker names, e.g. `linux/arm64`), OS, uptime, time zone, server time; SQLite version, applied migrations and the latest one, database size, config path, inbox path and whether it's writable, the backup copy (folder, writable, last copy); the host (`Unraid` when `HOST_OS=Unraid`, else `Docker` or `Not in a container`, with `HOST_HOSTNAME` / `HOST_CONTAINERNAME`), PUID/PGID/UMASK and the uid:gid Node runs as, `UPLOAD_MAX_MB`, `LOG_LEVEL`, `TRUST_PROXY`, port. The block is an allow-list of named fields: no generic environment dump, tokens, session data or passwords; other roles don't receive it at all.
- **AB-4 Open-source components.** Every third-party package shipped, plus the Node.js runtime and the base image (read from the Dockerfile) and bundled assets (Roboto in pdfmake, pdf.js in unpdf), with version, licence and homepage. `scripts/third-party-notices.mjs` writes `apps/api/src/about/components.json` and `THIRD_PARTY_NOTICES.md` from the same tree; CI's `--check` fails if either drifts. The dialog's table has a filter, sortable columns, a count ("295 components") and a link to the full notices (`GET /api/about/notices`, viewer).
- **AB-5 Diagnostics.** Admins can copy a plain-text block (app, runtime, database, container) for bug reports: the same allow-list, minus the host name. The copy works on plain http (no async clipboard API there). No update check and no outbound requests.
- *AC:* API tests for the response shape, the viewer/editor response without `runtime`, the exact allow-listed keys, and no secret-looking keys or values for any role; the components list equals the notices tables row for row; CI builds the image with the build args and checks `/api/about` (PR image: version and commit through the LAN smoke, which also opens the dialog and copies diagnostics on plain http; release images: each platform, natively, reports the tag's version and commit); e2e for the label, the dialog per role, the filter, sorting, Escape, with light, dark and phone screenshots.

### 4.12 Live capture (Phase 8) — auto-discover transmitter ids (pending approval). Raw packets kept 7 days. A → W (voltage × calibration) → Wh integrated over `interval`, with missed-packet detection (> 3 × interval). 1-minute and hourly rollups. Live source preferred over USB for overlapping hours. Live page shows W, today's kWh, a sparkline, and the time since the last packet (alert > 5 min).

### Non-functional
- Responsive, keyboard accessible, WCAG AA, dark-mode charts. CAD, kWh 2 dp, $ 2 dp, ¢/kWh 1 dp.
- Security headers, CSRF, upload size limit, file-type sniffing, `trustProxy` for a reverse proxy or tunnel, secrets only from env or Docker secrets.
- Image: slim Debian with Node 26, non-root, < 250 MB **compressed** (the registry/pull size, as `docker image ls` reports it; the Node binary alone is about 150 MB unpacked, so the unpacked size can't meet it; 0.1.0: about 100 MB compressed, 300 MB unpacked), `HEALTHCHECK` on `/api/health`, entrypoint runs migrations (taking a backup first if a migration is pending). Multi-arch amd64 + arm64. AVX2-free smoke test (OPS-6).

### OPS-6. AVX2-free smoke test (release gate)
Goal: prove that the **published amd64 image** runs on a CPU without AVX2. On an x86 runner, amd64 code runs natively on the host CPU (which has AVX2), so the test must go through QEMU's x86 emulator with the CPU model `SandyBridge` (AVX, no AVX2). QEMU ≥ 7.2 checks CPUID features in its x86 decoder and raises `#UD` (SIGILL) for instructions the chosen model lacks. The negative control below proves this holds for the QEMU build in use.

**Primary harness: arm64 runner + binfmt + `QEMU_CPU`** (job on `ubuntu-24.04-arm`):
1. `docker/setup-qemu-action` (registers `qemu-x86_64` through binfmt_misc); log `qemu-x86_64 --version` and fail if < 8.0.
2. Pull the just-built `linux/amd64` image by digest.
3. `docker run --platform linux/amd64 -e QEMU_CPU=SandyBridge …` runs, in order:
   - `node -e "require('better-sqlite3')(':memory:').prepare('select sqlite_version() v').get()"` (loads the native module and executes SQLite code);
   - the real entrypoint against a temp `/config`: migrations, then `GET /api/health` = 200, then one write and one read through the API;
   - `coachpotato backup` (exercises `VACUUM INTO`).
   Any exit code 132 (SIGILL) or "illegal instruction" in the logs fails the job.
4. Confirm the variable actually reached QEMU: `docker run --platform linux/amd64 -e QEMU_CPU=SandyBridge <image> grep -m1 'model name' /proc/cpuinfo` must not show the runner's CPU, and `grep -c avx2 /proc/cpuinfo` must be 0. (qemu-user fakes `/proc/cpuinfo` for the emulated model.)

Implemented by `scripts/ops6.mjs --harness binfmt|chroot` with the control binaries from `docker/ops6/`; both harnesses run in the release gate, and both run in pull-request CI on the same image (chroot in `Image + OPS-6 (fallback harness)`, binfmt in `OPS-6 (primary harness)` on `ubuntu-24.04-arm`). Commands run with `--init`, never as PID 1: QEMU ends a guest that hits an illegal instruction by sending SIGILL to itself, which the kernel drops for PID 1, so QEMU would hang instead of exiting 132. Every docker command has a time limit, so a hang fails the gate quickly.

**Fallback harness: rootfs + explicit qemu** (any runner, also usable locally; the script does this inside a native Debian helper container with Debian's static `qemu-user`, so it also works on Apple silicon, where Docker Desktop's Rosetta ignores `QEMU_CPU`): `docker create` the amd64 image → `docker export` → untar to `rootfs/`, copy `qemu-x86_64-static` into it, then `sudo chroot rootfs /qemu-x86_64-static -cpu SandyBridge /usr/local/bin/node <smoke script>`. (`qemu-x86_64 -cpu SandyBridge -L rootfs …` also works, but chroot avoids path-redirection surprises with `dlopen` of `.node` files.)

**Negative control (mandatory; without it the test is invalid):** a tiny C program, built in the same CI job, with one AVX2 instruction kept alive by `volatile` (`_mm256_add_epi32` on runtime data), compiled `-static -O2 -mavx2` for x86-64. Packaged as a scratch amd64 image (primary harness) and as a binary in the rootfs (fallback). Expected:
- under the harness with `SandyBridge` → **must die with SIGILL (exit 132)**;
- the same program built without `-mavx2` (SSE2 path) → must exit 0 (positive control);
- the `-mavx2` binary under `QEMU_CPU=Haswell` → must exit 0 (proves the binary itself is fine).
If the AVX2 binary does *not* fail under `SandyBridge`, the job fails with "harness does not enforce CPU model". The app smoke test result is then meaningless.

*AC:* release workflow blocks the GHCR push unless the negative control, the positive controls and the app smoke test all pass. Scripts live in `scripts/avx2-smoke/` as Node scripts plus the C source; the shell steps are in the workflow YAML (CI only runs on Linux).
- Unraid: `PUID=99`, `PGID=100`, `UMASK=022`, `TZ=America/Toronto`, `/config`, `/inbox`, port 8080.
- Cross-platform dev (8.1): `docker compose up` on both machines, `node_modules` in a named volume, no bash-only scripts.

---

## 5. Data model (refined from BUILD-PROMPT §6)

- `sensors`(id, external_id, name, role (default `sub_unit`), meter_link (Hydro One contract/meter id it is compared against), voltage, calibration_factor, clock_mode, dropout_min_hours, edge_factor, edge_fallback_kwh, edge_dup_ratio, service_amps, status pending|active)
- `source_files`(id, filename, sha256 unique, kind hh|dd|mm|xlsx|espi|rtl433|manual, sensor_id, range_start, range_end, imported_at, import_order, stats_json, archive_path)
- `raw_rows`(source_file_id, line_no, device_local_text, kwh): **immutable**, including duplicates (source of truth for rebuild)
- `readings`(sensor_id, source efergy|hydro_one_meter|live|manual, granularity h|d|m, period_start_utc, device_local_text, kwh, source_file_id, quality, quality_detail) unique(sensor_id, granularity, period_key) (see ING-5); raw rows in `raw_rows`
- `import_conflicts`, `quality_issues`(sensor_id, kind, start, end, hours, kwh_affected, detail_json, resolved_by)
- `reading_overrides`(sensor_id, range_start, range_end, op set|scale|exclude|real_zero, value, reason, created_by, created_at, reverted_at)
- `rate_plans`, `rate_prices`(plan, period, effective_from, effective_to, cents_per_kwh nullable, source, verified), `rate_periods`, `holidays`, `bill_components`, `billing_cycles`, `actual_bills`, `rate_proposals`
- `weather_hourly`, `annotations`, `settings`(key, value, effective_from)
- `users`, `sessions`, `invites`(token_hash, username, role, expires_at, used_at, used_by, revoked_at), `password_resets`(token_hash, user_id, expires_at, used_at, revoked_at), `api_keys`(hash, scope), `audit_log`(append-only, prev_hash)
- `sync_runs`, `sync_credentials`(ciphertext, iv, tag), `live_packets`(7-day TTL), `backups`

Effective-dated settings are versioned rows, so history reprices correctly.

---

## 6. API surface

REST/JSON, Zod-validated, OpenAPI at `/api/docs`.

Since v0.2.0 the "admin-only" notes below are replaced by per-route roles (AUTH-3, §4.11): reads are `viewer`, data edits `editor`, users/backups/reset/audit `admin`. Users (v0.2.0, admin): `GET /api/users`, `PATCH /api/users/:id` (role), `POST /api/users/:id/disable|enable|reset-link`, `GET/POST /api/invites`, `POST /api/invites/:id/revoke`. Public, rate-limited: `POST /api/auth/invite/preview|accept`, `POST /api/auth/reset/preview`, `POST /api/auth/reset`.

As built through Phase 3 (all admin-only): `GET /api/analytics/overview` (KPIs, health, issue groups, conflicts, last import, plan summary), `GET /api/analytics/hourly?from&to` (`YYYY-MM-DD HH:MM`, device time; default the last 14 days), `/api/analytics/daily`, `/api/analytics/heatmap`, `/api/analytics/costs?basis=measured|cleaned&prices=current|historical`, `GET /api/quality/summary`, `GET /api/inbox` (enabled, `problem` when the folder can't be used, pending files, the 20 latest processed/failed logs). With a built web app (`WEB_DIST`, default `apps/web/dist`) the API also serves the SPA on the same port: any GET outside `/api/` that isn't a file gets `index.html`.

Green Button (admin-only): `GET /api/bills?sensor`; `GET /api/analytics/meter-check?sensor` (offset detection + the meter's estimated hours vs the clamp); `POST /api/sensors/:id/clock` (audited `sensor.clock.apply`); `?sensor=<meter>` on the analytics routes.

Phase 4 (admin-only, every mutation audited): `?layer=raw|cleaned|adjusted|calibrated` on the analytics routes; `GET /api/analytics/changes`; `GET/POST /api/overrides`, `POST /api/overrides/:id/revert`; `GET /api/settings`, `PUT /api/settings/:key`; `GET/POST /api/tariffs`, `PATCH /api/tariffs/:id`; `GET /api/holidays?from&to`; `GET /api/export/xlsx`; `GET /api/maintenance`, `POST /api/backups`, `GET /api/backups/:name/download`, `POST /api/backups/:name/restore`, `POST /api/backups/restore-upload?confirm=true`, `POST /api/maintenance/rebuild`, `POST /api/maintenance/factory-reset`; `POST /api/control/:command` (CLI only).

Planned: Uploads (`?dryRun=true`), readings (granularity, range, sensor, layer, include_estimated), quality summary/issues, analytics (profile, heatmap, tou-split, plan-compare, baseload, peaks, anomalies, weather-normalised, offset-detection), tariffs, holidays, bills + reconcile, overrides, annotations, settings, rate proposals, sync (status, run now, credentials write-only), users/invites/api-keys, audit (read/export), backup/restore/rebuild/reset, ingest endpoints, `/api/health`.

---

## 7. Golden tests (replaces BUILD-PROMPT §5.4)

All committed goldens run on the **synthetic fixtures** (`tests/fixtures/synthetic/`, regenerated byte-identically by `node scripts/generate-fixtures.mjs`; a test runs `--check`). The structure follows from how `scripts/fixtures/site.mjs` builds each quirk; the costs were computed by Coach Potato and the measured TOU row was cross-checked by an independent calculator (same kWh, $ and split). The same rules were first checked against a real export; those checks now run only locally (`pnpm test:real` with `COACHPOTATO_REAL_DIR`) and their expected values live outside the repo.

Structure:
- HH range 2025-12-15 00:00 → 2026-12-10 11:00 (device clock fixed UTC−04:00). 8,465 rows; 8,652 expected hours.
- One gap of 189 h (2026-03-09 12:00 → 03-17 08:00).
- 2 duplicate timestamps. 340 raw zero rows in runs of 40 and 300. After resolution, **339** dropout hours (runs of 39 and 300).
- 6 suspect edges: **exactly** 2026-03-17 09:00 (0.95, rule b) and 2026-04-11 20:00 (0.07, rule a) excluded; the other 4 kept.
- Measured hours 8,122; coverage **93.87 %**. Mar 2026 **74.5 %**, Aug **64.1 %** → incomplete. Apr 94.4 %, Sep 95.4 %.
- DD = Σ raw HH per day (30 days). MM = Σ raw HH for every full month. No MM row for 2026-06 (HH 478.57 kWh).
- xlsx `Sense`: 228 rows = HH; 120 formula-only rows skipped.

Costs: 2026-11-01 prices for the whole year, energy only, OEB holidays applied, gaps/dropouts/excluded edges left out. Tiered by calendar month with seasonal thresholds **scaled by coverage** (TAR-5); the unscaled Tiered value is a secondary assertion. Tolerance ±$0.02.

| Total | clock | kWh | TOU | ULO | Tiered (scaled) | Tiered (unscaled, secondary) | off/mid/on % |
|---|---|---|---|---|---|---|---|
| **Measured (default)** | **device_standard_time** | **9,535.56** | **$1,091.65** | **$1,269.59** | **$1,091.40** | $1,084.90 | **69.5 / 14.9 / 15.6** |
| Measured | local_with_dst | 9,535.56 | $1,094.01 | $1,289.02 | $1,091.37 | $1,084.86 | 69.1 / 15.2 / 15.7 |
| Measured | fixed UTC−04:00 | 9,535.56 | $1,094.56 | $1,298.95 | $1,091.35 | — | 69.1 / 15.1 / 15.8 |
| Cleaned | device_standard_time | 9,536.58 | $1,091.83 | $1,269.73 | $1,091.51 | $1,085.02 | 69.5 / 14.9 / 15.6 |
| Cleaned | local_with_dst | 9,536.58 | $1,094.20 | $1,289.16 | $1,091.48 | $1,084.97 | 69.1 / 15.2 / 15.7 |

Tiered scale factors (measured, unshifted): Dec 2025 0.548 · Jan, Feb 1.000 · Mar 0.745 · Apr 0.944 · May–Jul 1.000 · Aug 0.641 · Sep 0.954 · Oct, Nov 1.000 · Dec 2026 0.306.

- Dec 1–10 2026, current TOU, weekends off-peak: **$45.33** (228 h). Spreadsheet method (old prices, no weekend rule): **$40.65**.
- Holiday weekend observance doesn't affect these numbers (all holidays in the window fall on weekdays). It has its own unit tests.

Shared meter (§4.5), synthetic Green Button export Jan–Apr 2026 (2,879 h, 6 estimated, 4 bills totalling $410.21 / $337.33 / $342.52 / $290.81, the second on equal billing):
- Our TOU at the prices of the day reproduces the meter's interval costs (< $0.05).
- Clock check: UTC−04:00 r 0.512 > Toronto time 0.386 > EST 0.298 (n 2,649).
- Overlap at UTC−04:00: 2,649 h, coach 4,165.20 kWh of 7,906.135 kWh (52.68 % of kWh, 53.16 % of energy cost), coach energy $519.96; 61 negative-residual hours.
- Derived rates: delivery $1.2989/day + 3.1862 ¢/kWh (largest error < $1; the bills were made with $1.15/day + 3.4 ¢/kWh ± $1 noise), regulatory 0.6100 ¢/kWh (made with 0.61).
- Derived rates use a robust (Huber) fit and need at least 3 bills.
- By bill period, with gap estimation (§4.14): coach 4,510.48 kWh, of which 345.28 estimated (meter) for 230 missing hours (the model's true load was 341.53); off 3,103.52, mid 597.35, on 809.61 kWh. All four periods are Billed; usage all-in $656.42. The March bill period's kWh is Estimated (meter fills).
- **Estimated vs billed (EFC-4 golden):** the estimate for the same hours (RPP price of the day × line loss, plus rates fitted to the 4 bills) is within **$0.50 per bill period** (largest $0.44) and **$0.10 overall** ($656.49 estimated vs $656.42 billed, 0.01 %). Asserted in `apps/api/test/meter.test.ts`. On the local real export the same check runs at < 3 % per period and < 1 % overall.
- Efergy alone (§4.14): every month of the clamp's range has a statement row, Estimated, priced from the published R1 table; the clamp starting in December 2025 raises "Delivery rates (R1) before 2026-01-01 not set". Adding the Green Button file turns Jan–Apr Billed and lists every moved month (`apps/api/test/efergy-first.test.ts`, `01c-meter` e2e).

---

## 8. Phases (BUILD-PROMPT §10)

1. **Core + parsers + dev env:** monorepo on Mac + Windows, parsers (HH/DD/MM/xlsx/ESPI), DQ engine, tariff engine + seeds. *AC:* all §7 goldens pass; `packages/core` coverage ≥ 90 %. Real-export tests are local-only (`COACHPOTATO_REAL_DIR`) and don't block the phase.
2. **API + DB + ingestion + admin auth (Phase A) + audit:** schema, migrations, first-run admin, dry-run upload, inbox, conflicts. *AC:* double import → identical DB hash; every mutating endpoint writes an audit row.
3. **Web v1:** setup wizard, dashboard, charts with gap shading, calendar heatmap, Data Health, Imports, Costs & Plans, manual Hydro One guide page. *AC:* Playwright: first-run admin → upload the 3 synthetic CSVs → health 92.7 % and the 3 issue groups (gap, dropout, duplicates) plus suspect edges.
4. **Customization + data safety:** overrides and layers, backup/restore/rebuild/reset + CLI, Settings page (moved up from Phase 6), Excel export (ING-9). *AC:* rebuild → identical DB hash; restore round trip; damaged backups refused; export totals = API totals; Playwright covers override, layer toggle, settings, export, backup and rebuild.
5. **Packaging + Unraid:** Dockerfile, compose, template, CI → GHCR, AVX2-free smoke test with negative control (OPS-6), `docs/DEPLOY-UNRAID.md`. *Stop for deployment.*
6. **Insights + multi-user** (needs the rate class + one recent bill, and ideally the Green Button export, before it starts): bills, calibration, weather, simulator, coach house, annotations, anomaly feed, `offset_detection` (D5), users/roles (Phase B), public price scraping with approvals.
7. *(Optional)* **Hydro One auto-sync** (D4): HTTP client first (default mode behind the flag), then the Playwright `coachpotato-sync` fallback sidecar.
8. *(Optional)* **Live capture** after rtl_433 output is confirmed.
9. **Observability + import verification (v0.3.0):** §4.13: import delta summary and "Data through" (ING-10), Activity → Audit (AUD-2) and Logs (LOG-1..4), request IDs. *AC:* §4.13; Playwright: an import shows its delta, a forced client error reaches Logs within 5 s, a click shows as an interaction, Pause stops the stream, a viewer gets 403 on Activity, the audit detail diff renders.
10. **Efergy-first costing (v0.5.0):** §4.14 (EFC-1..12). *AC:* §4.14.
11. **Rate sources (v0.6.0):** §4.15 (RS-1..6). *AC:* §4.15.

---

## 9. Proposed extras (§4.7)

| # | Extra | Effort |
|---|---|---|
| 1 | Push alerts (ntfy/Gotify) for dropouts > 6 h, sync failures, stale HH export | S |
| 2 | Home Assistant MQTT export (hourly kWh, cost, coverage as sensors) | M |
| 3 | Multi-sensor / per-circuit support with a sum-of-circuits vs main check | M |
| 4 | "Stale export" reminder calendar file (ICS) for the 30-day USB routine | S |
| 5 | EV-charging detection (sustained 6–11 kW blocks overnight) with $ per session | M |
| 6 | Solar / net-metering export support (bi-directional Green Button) | M |
| 7 | Appliance-signature hints from hourly shape (explicitly low confidence) | M |
| 8 | Heating-degree-day budget forecast for the rest of winter | S |
| 9 | Read-only public share link for coach-house statements (signed, expiring) | S |
| 10 | Green Button Connect My Data client, if Hydro One opens third-party registration to individuals | L |

---

## 10. Open questions

None at the moment.

### Answered 2026-12-14
| # | Question | Answer | Where it's applied |
|---|---|---|---|
| Q1 | Hydro One sync option | 3 (manual) always, 1 (HTTP client) default behind the flag, 2 (Playwright sidecar) fallback | D4, Phase 7 |
| Q2 | Green Button export for a fixture | Received; it stays out of the repo. Committed tests use a synthetic export that mirrors its structure (`green-button.synthetic.xml`); real-data tests run locally through `COACHPOTATO_REAL_DIR` | ING-3, Phase 1 AC |
| Q3 | Rate class + one recent bill | Later, **before Phase 6** | Phase 6 prerequisite |
| Q4 | What the CT measures | The coach house. Default role `sub_unit`, a sub-meter on the property's **shared** Hydro One meter (A1 is false). Main house = meter − coach house; calibration against the meter is hidden; `offset_detection` still compares the clamp with the meter | 4.5, 4.6, D5, CONTEXT §8 |
| Q5 | Service size | 200 A main service. 200 A stays the default outlier cap (48 kWh/h), editable per sensor | §3 outlier rule |
| Q6 | xlsx library | ExcelJS | ING-2 |
| Q7 | Tiered proration across months/seasons | Sum the per-month-part thresholds, then apply the tiers once to the cycle total. The method is a setting (`tier_proration`), to be tuned in Phase 6 | TAR-5 |

### Pending inputs (not blocking Phase 1)
- ~~Green Button export~~ received (ING-3, D5 and §4.5 are built and tested locally).
- ~~Confirmation of assumption A1~~: A1 is false, the meter is shared (§4.5).
