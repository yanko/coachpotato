# Coach Potato — domain context

Background knowledge for building Coach Potato: the device, its export files, Ontario tariffs and the data quirks of the exports. Requirements live in [SPEC.md](SPEC.md). The original brief is [BUILD-PROMPT.md](BUILD-PROMPT.md).

The quirks were first found in a real export, which stays out of the repo. The numbers in this file describe the **synthetic fixtures** in `tests/fixtures/synthetic/` (made by `scripts/generate-fixtures.mjs` from a seeded model of a coach house and a main house on one meter), which reproduce every quirk. Local-only tests check the same rules against real exports through `COACHPOTATO_REAL_DIR` (see BOOTSTRAP).

---

## 1. The device: Efergy E-Max (firmware EFS005E_V122, CT sensor)

- 7.9" colour display. It pairs over 433 MHz ISM with an Efergy CT-clamp transmitter on the panel feed and exports CSV to a FAT32 USB stick. The display has settings for up to 4 tariffs, a monthly budget, alerts and currencies.
- **A CT monitor measures current, not energy.** Power = current × a *configured* voltage. There is no power-factor measurement, so it is **not revenue-grade**: expect a few % to 10 %+ systematic error against the Hydro One smart meter. North-American 120/240 V split-phase needs one clamp per leg and the correct voltage on the display. Coach Potato therefore supports a calibration factor, and per-sensor voltage, as editable settings.
- The transmitter sends every ~6–10 s on ~433.5 MHz. The display keeps working when Coach Potato listens passively, and the USB export stays the backup path.

### 1.1 Live decoding with rtl_433 (Phase 8, unverified)
- rtl_433 has `-R 36` "Efergy e2 classic" (reports model `Efergy-e2CT`) and `-R 63` "Efergy Optical".
- A Dec 2023 issue asked for E-Max transmitter ("EMTX") support. In Nov 2026, sample captures were added under `tests/efergy_emtx` in the rtl_433 test repo, with expected output from the e2 decoder. **Recent builds very likely decode the E-Max transmitter as `Efergy-e2CT`. This is unverified for this transmitter.** Phase 8 waits for real output from `rtl_433 -G -f 433.55M -F json`.
- Packets carry **amps, not watts**: `{"model":"Efergy-e2CT","id":53546,"battery_ok":1,"current":1.41895,"interval":6}`.
  W = A × voltage × calibration. Wh = ∫W dt over `interval`. Missed packets are detected at > 3 × the expected interval.

---

## 2. Efergy CSV export format

| File | Timestamp | Window kept on device | Fixture rows |
|---|---|---|---|
| `HH.CSV` | `"2025-12-15 00:00"` hour-beginning, naive device time | rolling ~1 year | 8,465 |
| `DD.CSV` | `"2026-11-10\0"` (**NUL byte inside the quotes**) | last 30 days | 30 |
| `MM.CSV` | `"2024-12"` | ~2 years | 23 |

- Header: `Timestamp, Energy_<sensor-id>_kWh` (the synthetic fixtures use `000000`). The six digits are the transmitter/sensor ID. Parse it from the header; several IDs can exist.
- CRLF line endings. Values are space-padded (`",   28.70"`). Timestamps are double-quoted.
- Strip control characters (the DD NUL byte) before parsing.
- Detect the file type from timestamp granularity, not the filename.
- **Hour-beginning:** an export taken at 12:37 ends with `11:00`, so the last row is the complete 11:00–12:00 hour. Configurable.
- Each export overwrites the previous window on the stick, so **Coach Potato is the long-term archive**. Overlapping imports must merge idempotently.
- Fixtures are CRLF on purpose. `.gitattributes` marks `tests/fixtures/** -text` so git never rewrites them.

---

## 3. Data problems (synthetic fixtures)

Expected HH hours 2025-12-15 00:00 → 2026-12-10 11:00: **8,652** (360 days × 24 + 12). HH rows: 8,465 (8,463 unique timestamps + 2 duplicates).

| # | Problem | In the fixtures | Rule |
|---|---|---|---|
| 1 | Missing hours | One gap of **189 h**, 2026-03-09 12:00 → 2026-03-17 08:00 | `gap` |
| 2 | Zero-runs (transmitter dropout) | **340 raw zero rows**: 2026-04-11 21:00 → 04-13 12:00 (40 rows) and 2026-08-20 21:00 → 09-02 08:00 (300 h). After duplicate resolution, 04-13 12:00 resolves to 0.49, so the first run is **39 h** and total dropout is **339 h**. | run ≥ N zeros (default 3) → `dropout` |
| 3 | Duplicate timestamps after a reset | `2026-03-17 09:00` = 2.35 then 0.95; `2026-04-13 12:00` = 0.00 then 0.49. 2026-04-13 has 25 rows. | keep later row unless it is 0 and the other is non-zero; keep both raw |
| 4 | No DST handling | The clock runs on fixed UTC−04:00: 2026-03-08 has a 02:00 row; 2026-11-01 has a single 01:00 | `clock_mode` (see §6) |
| 5 | MM missing a month | No `2026-06` row; HH June = 478.57 kWh | rebuild monthly from HH; flag MM gap |
| 6 | Rollups hide gaps | MM 2026-03 = 802.08 kWh, but only 554 of 744 hours are real | month `incomplete (coverage 74.5%)` |
| 7 | Cross-checks that pass | DD = Σ HH per day for all 30 days; MM = Σ HH for every full month | report mismatches > 0.05 kWh |
| 8 | Edge hours next to gaps/dropouts | 6 hours; 0.07 at 04-11 20:00 and the 2.35/0.95 duplicate at 03-17 09:00 look partial | `suspect_edge` (see §3.2) |

Other observations:
- No flat-lines (identical non-zero value ≥ 6 h) and no robust-z outliers.
- MM.CSV has 23 rows (2024-12 → 2026-11). The current month (2026-12) isn't in MM yet. MM 2025-12 is a full month, but HH only covers Dec 15–31.
- **Device rollups count raw rows.** MM and DD equal the sum of *raw* HH rows, including both duplicate rows and the suspect edges. Cross-checks compare against raw sums. Cleaned and measured totals are expected to differ from MM.

### 3.1 Coverage (measured hours = ok + kept edges)

| Month | Measured hours | Coverage | Measured kWh |
|---|---|---|---|
| 2025-12 (from 15th) | 408/408 | 100.0 % | 746.28 |
| 2026-01, 02 | full | 100.0 % | 1,357.56 / 1,237.03 |
| 2026-03 | 554/744 | **74.5 %** | 798.78 |
| 2026-04 | 680/720 | 94.4 % | 773.46 |
| 2026-05 … 07 | full | 100.0 % | 651.01 / 478.57 / 515.16 |
| 2026-08 | 477/744 | **64.1 %** | 327.64 |
| 2026-09 | 687/720 | 95.4 % | 514.34 |
| 2026-10, 11 | full | 100.0 % | 798.24 / 957.38 |
| 2026-12 (to 10th 11:00) | 228/228 | 100.0 % | 380.11 |
| **Year** | **8,122/8,652** | **93.87 %** | **9,535.56** |

Two months (Mar, Aug) are below the 90 % threshold and are shown as incomplete everywhere.

### 3.2 Suspect edges

An ok hour directly next to a gap or dropout is `suspect_edge`. It is **excluded** from measured totals when either:
- (a) kWh < `edge_factor` (per sensor, default 0.5) × the sensor's p05 of ok hours in that calendar month. If the month has < 168 ok hours, the cutoff falls back to 0.3 kWh; or
- (b) it came from a duplicate whose two values are both non-zero and differ by more than 2×.

Otherwise it is flagged and counted. All edges are listed in Data Health.

| Hour | kWh | Result |
|---|---|---|
| 2026-03-09 11:00 | 1.05 | kept |
| 2026-03-17 09:00 | 0.95 | **excluded (b)**: duplicate 2.35/0.95 |
| 2026-04-11 20:00 | 0.07 | **excluded (a)**: below cutoff 0.305 (April p05 0.61) |
| 2026-04-13 12:00 | 0.49 | kept (0.00/0.49 duplicate: zero side means a normal dropout) |
| 2026-08-20 20:00 | 0.90 | kept |
| 2026-09-02 09:00 | 0.29 | kept |

Cleaned total (ok + all edges) = 9,536.58 kWh. Measured total (default) = **9,535.56 kWh**.

---

## 4. Ontario tariffs (RPP, OEB)

### 4.1 Prices, ¢/kWh (seed values, effective-dated)
| Effective | TOU off/mid/on | ULO overnight/weekend-off/mid/on | Tiered T1/T2 | Verified |
|---|---|---|---|---|
| 2026-11-01 → 2027-10-31 | 9.1 / 14.6 / 18.9 | 3.7 / 9.1 / 14.6 / 37.7 | 11.2 / 13.2 | yes (OEB, 2026-10-16) |
| 2025-11-01 → 2026-10-31 | 9.8 / 15.7 / 20.3 | 3.9 / 9.8 / 15.7 / 39.1 | `null` | TOU + ULO yes; tiered no |
| 2024-11-01 → 2025-10-31 | 7.6 / 12.2 / 15.8 | `null` | `null` | TOU likely (matches xlsx); rest no |

> **TODO (unverified prices):** fill the `null` cells from the OEB historical electricity prices page (oeb.ca → Rates → Historical electricity prices) and flip `verified`. Until then the UI shows "needs price". Never guess.

### 4.2 Periods
- **TOU winter (Nov 1 – Apr 30), weekdays:** on-peak 07–11 and 17–19, mid-peak 11–17, off-peak 19–07.
- **TOU summer (May 1 – Oct 31), weekdays:** mid-peak 07–11 and 17–19, on-peak 11–17, off-peak 19–07.
- **Weekends and OEB holidays:** off-peak all day.
- **ULO (year-round):** ultra-low overnight 23–07 every day. Weekdays: on-peak 16–21, mid-peak 07–16 **and 21–23**. Weekends/holidays: off-peak 07–23.
- **Tiered:** 1,000 kWh/month winter, 600 kWh/month summer. Coach Potato scales the threshold by the fraction of the period covered (SPEC TAR-5): days in cycle ÷ days in month for billing cycles, and measured hours ÷ hours in the month for analytics. Without scaling, a month with 24 % coverage would get a full 1,000 kWh at the T1 price and understate Tiered costs (synthetic fixture year: $1,091.40 scaled vs $1,084.90 unscaled).
- RPP prices reset each Nov 1. Seasons and tier thresholds switch May 1 and Nov 1.
- **OER:** 23.5 % for 2025-11-01 → 2026-10-31; 15.7 % from 2026-11-01. **HST:** 13 %.
- Delivery (fixed + volumetric + line-loss factor) and regulatory charges vary by Hydro One rate class (UR, R1, R2, acquired areas). They are always user-entered from a real bill.

### 4.3 OEB holidays
New Year's Day, Family Day, Good Friday, Victoria Day, Canada Day, Civic Holiday, Labour Day, Thanksgiving, Christmas, Boxing Day. Seeded for 2024–2028 and editable.
> **Weekend rule (confirmed 2026-12-14, [oeb.ca/node/672](https://oeb.ca/node/672)):** if a holiday falls on a weekend, the next weekday that is not also a holiday gets holiday prices all day. Encoded in `packages/core/src/tariff/holidays.ts` and tested (e.g. 2027: Christmas Sat → Mon Dec 27, Boxing Day Sun → Tue Dec 28; 2026: Boxing Day Sat → Mon Dec 28). In the fixture window (2025-12-15 → 2026-12-10) every holiday falls on a weekday, so the goldens don't depend on that rule: 2025-12-25/26, 2026-01-01, 02-16, 04-03, 05-18, 07-01, 08-03, 09-07, 10-12.

---

## 5. Known pitfalls from the old spreadsheet

Users may keep a manual TOU calculator workbook next to the exports. Its sheets: `Summary` (pivot), `Sense` (DateTime, kWh, Summer, Weekday, Pricing, Elect Cost/kWh, Hourly Cost), `Grid` (hour → period and price). The synthetic `calculator.synthetic.xlsx` has the same layout: `Sense` holds 2026-12-01 00:00 → 12-10 11:00 (228 rows), identical to HH.CSV.

Do **not** reproduce:
1. **Weekends and holidays priced as peak.** `Weekday` is computed but never used in the lookup.
2. **Wrong summer:** `MONTH>5 AND MONTH<10` gives Jun–Sep. Ontario summer is May 1 – Oct 31.
3. **Stale prices:** 7.6 / 12.2 / 15.8 ¢ (Nov 2024). Current: 9.1 / 14.6 / 18.9 ¢.
4. **Stale pivot:** `Summary` can show months from a cache that was never refreshed.
5. **Energy line only:** no delivery, regulatory, OER or HST.
6. **Trailing formula-only rows:** rows 230–349 of the synthetic `Sense` have formulas but no DateTime/kWh. The importer skips any row without both values.
7. **Inconsistent period labels:** `Grid` uses both "Summer Off-Peak" and "Summer-Off-Peak". Normalise period names (case, spaces, hyphens) before matching.

Reference results for Dec 1–10 2026 (synthetic): spreadsheet method = **$40.65**; current TOU with weekends off-peak = **$45.33**.

---

## 6. Clock and DST

- The device clock ignores DST (no missing 02:00 on 2026-03-08, no repeated 01:00 on 2026-11-01). The synthetic clamp runs on fixed UTC−04:00 and the synthetic meter's Green Button data lets the clock check find it (r 0.51 at UTC−04:00 vs 0.39 Toronto time vs 0.30 EST).
- **Finding (2026-12-14): the Efergy clock runs on daylight time all year, i.e. a fixed UTC−04:00.** Offset detection against the Hydro One meter's hourly Green Button data correlates clearly best at UTC−04:00, ahead of Toronto wall time and of EST (UTC−05:00). The FAT timestamps of the device's USB export agree. Set the clamp's clock to "fixed offset, −4 h" (Data Health → Clock check → Apply, audited).
- Clock modes: `device_standard_time` (fixed EST, UTC−05:00; the default for a new sensor), `fixed_offset` with `clockOffsetMinutes` (any fixed offset, e.g. −240), and `local_with_dst` (wall-clock Toronto time). Fixed-offset clocks are converted to real America/Toronto time before TOU bucketing; all conversions go through Temporal (`"-04:00"` is a fixed-offset time zone), never hand-rolled DST math.
- `offset_detection` (core `analytics/offset.ts`): Pearson r of clamp vs meter kWh over the hours joined by UTC instant, for Toronto local time and fixed UTC−07:00 … UTC−02:00. It needs ≥ 168 joined hours before naming a best clock, and suggests a change only when it beats the current clock by ≥ 0.01. The meter may measure more than the clamp (a shared meter, §8): only the timing has to agree.
- $ impact on the synthetic fixture year at 2026-11-01 prices: TOU $1,091.65 (fixed EST) vs $1,094.01 (Toronto wall time) vs $1,094.56 (fixed UTC−04:00, the synthetic clamp's real clock). The UI shows this difference.

---

## 7. Getting Hydro One meter data

Hydro One has **no public API** for residential usage.
- **Green Button Download My Data (DMD):** myAccount offers up to 24 months of hourly smart-meter data as ESPI XML. Manual download from a logged-in session. This is billing-grade ground truth for calibration and gap filling.
- **Green Button Connect My Data (CMD):** OAuth access for *registered third parties*. Not practical for a personal app, but it's the **"proper" future path** if registration ever becomes possible for individuals.

### 7.1 Community integrations (studied 2026-12-14)
**`mistenes/hydroone-greenbutton-homeassistant`** (Python/aiohttp, last push 2026-10-09). An HTTP replay of the portal login; no browser:
1. `GET https://www.hydroone.com/login` (sets cookies).
2. `GET https://www.hydroone.com/_api/lists/getbytitle('Settings')/items?$select=Key,Value&$filter=Key eq 'TivoliSignInUrl'` → the current sign-in URL (fallback `https://www.myaccount.hydroone.com/pkmslogin.form`).
3. `POST` that URL, form-encoded: `username`, `password`, `UserId=""`, `login-form-type=pwd`. A redirect URL containing `EC=0x` means the credentials were rejected.
4. **WS-Federation handoff:** auto-submit any returned HTML form that has a hidden `wresult` field (up to 4 times). If the next step still fails, `GET` the WS-Fed URL `https://www.myaccount.hydroone.com/isam/sps/wsfed/wsf?wa=wsignin1.0&wtrealm=urn:ecustomer:prod&wctx=…` and repeat the form handoff.
5. `GET https://www.hydroone.com/_vti_bin/DCEPServices/DCEPServices.svc/Customer` with header `MockedUser: ""` → JSON (`d` wrapper, sometimes double-encoded) with `Accounts[].Contracts[]`: `AccountId`, `ContractId`, `KeyMeterSerialNo`/`PODId`. It skips `BillingClass = UNM`. An HTML response or a redirect to `/login` means the session failed.
6. `POST …/DCEPServices.svc/GetGreenButtonDownloadMyData` with JSON `{AccountNumber, ContractId, FromDate: "YYYYMMDD", ToDate: "YYYYMMDD"}` → a JSON list of documents `{ResponseStatus, Content}`. `Content` is ESPI XML; only documents containing `IntervalReading` are energy, the others are customer data.
- Session hygiene: a fresh session per run, no stored cookies, redirects followed manually against a host allow-list (`www.hydroone.com`, `hydroone.com`, `www.myaccount.hydroone.com`; HTTPS only), a 20 MiB response cap and a 90 s timeout.
- **MFA/CAPTCHA: not handled.** Its README says it doesn't handle CAPTCHA or MFA prompts and may need fixes whenever the portal changes.
- Defaults: poll every 24 h, 14-day lookback, 90 days of initial history. **No rate limits are documented** anywhere, so keep to one run a day with jitter.

### 7.2 Green Button export format (Hydro One DMD, 60-minute)
Measured on a real export (structure only; values are the account holder's and stay out of the repo):
- One Atom feed: `LocalTimeParameters` (tzOffset −18000, dstOffset 3600), `UsagePoint`, one `ReadingType` (uom **72 = Wh**, powerOfTenMultiplier **−3**, intervalLength 3600, currency 124 = CAD), `MeterReading`, **daily `IntervalBlock`s**, and one **`UsageSummary` per bill**.
- `IntervalReading`: `timePeriod.start` is a **UTC epoch** (DST-correct), `value` × 10^m Wh, **`cost` in 1/100,000 CAD** (the utility's energy charge for the hour), **`tou`** 1 = on-, 2 = mid-, 3 = off-peak, and `ReadingQuality/quality` (0 valid, **8 estimated**). Estimated hours line up with clamp dropouts: likely outages or comms gaps. Coach Potato counts them and flags them.
- `UsageSummary`: `billingPeriod` (start, duration), `costAdditionalLastPeriod` (= total charges) and `costAdditionalDetailLastPeriod` lines keyed by `note`: Off-/Mid-/On-Peak Charge, Delivery Charge, Regulatory Charge, Ontario Electricity Rebate (negative), HST, Total Electricity Charges, Total Charges, Usage (unadjusted), Previous/Current Meter Read and read dates, Number of days, Bill Date, Due Date, Amount Due, plus text-only lines (rate class, pricing method). Amounts are 1/100,000 CAD (uom 80); dates are UTC epochs shown as Toronto dates. **Amount Due ≠ Total Charges means equal billing** (or a carried balance).
- The bill arithmetic: OER and HST are both percentages of the same pre-rebate subtotal (energy + delivery + regulatory); total = subtotal − OER + HST (core `billFromComponents`, checked on a real bill to the cent).
- **The customer-information export (`RetailCustomer`: name, address, phone, email, account, meter serial) is refused**: nothing is archived or stored, and the audit row keeps only the filename and the reason. Real-data tests never open it.

**`dvinceXX/home-assistant-hydro-one-green-button`** (last push 2026-11-22). No login at all: it watches a folder for DMD XML exports every 15 min, normalises to kWh, de-duplicates overlapping exports, and stores **no credentials**. This is the same model as Coach Potato's `/inbox`.

---

## 8. Site setup and assumptions

| Id | Statement | Status | Consequence if false |
|---|---|---|---|
| A1 | ~~The coach house has its own Hydro One smart meter that measures only the coach house~~ | **False (confirmed 2026-12-14):** one shared meter measures the main house + the coach house; the Efergy clamp measures the coach house only (a sub-meter) | Main house = meter − coach house; calibration against the meter is hidden; the coach-house statement allocates the shared bill (SPEC §4.5) |
| A2 | ~~The E-Max clock was set during standard time and never adjusted~~ | **Superseded (2026-12-14):** the clock runs on daylight time all year, fixed UTC−04:00 (§6) | Set the clamp to `fixed_offset` −240 |
| — | Main electrical service is **200 A** | Stated by the user | Default outlier cap 200 A × 240 V = 48 kWh/h, editable per sensor |

Because the meter is shared, the Green Button data is the coach house **plus** the main house. It is still the billing ground truth: the coach house's cost uses the meter's own hourly prices, and the bill summaries give the delivery and regulatory rates. The clamp can't be calibrated against it, but the coach house's load shape is strong enough in the meter's hourly profile for clock-offset detection (§6). The few hours where the clamp reads more than the meter (clamp error) are clipped at 0 and flagged.

---

## 9. Hardware constraints

- Unraid server: a Sandy Bridge Xeon: **AVX, no AVX2.** Anything built for x86-64-v3 crashes with "illegal instruction" (Bun default builds, some prebuilt native modules, Polars wheels). Build native modules from source for `linux/amd64` and smoke-test under `qemu-x86_64 -cpu SandyBridge`.
- Dev machines: MacBook M4 (arm64) and Windows 11 x64 with Docker Desktop on WSL2.
