# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Planned
- Replace ExcelJS (unmaintained; its transitive dependencies are held on patched versions by pnpm overrides).

## [0.8.0] - 2026-12-22

### Added
- **Version and About** (SPEC §4.17): the sidebar footer shows the version and commit on every page (`v0.8.0 · f169f29`), the sign-in pages show the version. Clicking it opens "About Coach Potato": version, commit (linked), build date, release notes, licence and credit for everyone; for admins also the runtime and environment (Node.js, platform, OS, uptime, time zone, SQLite and migrations, database size, config and inbox paths, backup copy, Unraid/Docker detection, PUID/PGID/UMASK, upload limit, log level, trust proxy, port) and "Copy diagnostics" for bug reports. Only named fields are shown: no secrets, no environment dump.
- Every open-source component shipped in the image, with version, licence and homepage, in a filterable, sortable table: the packages plus Node.js, the base image, Roboto and pdf.js. Generated with THIRD_PARTY_NOTICES.md from one source; CI fails on drift.
- Build metadata in the image: `APP_VERSION`, `GIT_COMMIT` and `BUILD_DATE` build args, as environment variables and OCI labels. CI and the release workflow check that a built image reports its version and commit.

### Fixed
- Dialogs opened from an ordinary button return focus to it when they close.

## [0.7.0] - 2026-12-21

### Added
- **Tenant statements** (SPEC §4.16): a Statements page and numbered two-page PDFs for the coach-house tenant.
  - Pick a calendar month (default: the last complete month), an imported bill period or a custom range; the HTML preview is built from the same document as the PDF. Issuing assigns the next number (`CP-<year>-<NNN>`), stores an immutable snapshot (figures, PDF and SHA-256) and is audited. Void with a reason and re-issue under a new number; viewers can preview and download.
  - Figures come from the coach statement engine and reconcile to the Coach house page to the cent (lines rounded by largest remainder). Charges by TOU period, delivery, regulatory, OER, HST (by default "HST paid to Hydro One on this usage (recovered at cost)"; or charged with a registration number), an optional fixed-charge share (off unless chosen per statement) and adjustments.
  - True-up: when an issued period's figures change (estimated → billed, new rates), the next statement adds an itemized "Adjustment for statement …" line, once.
  - Page 1: issuer and tenant (addresses keep their line breaks), amount due and due date, at a glance, 13-month bars (month initials, partial months outlined, missing months hatched), charges. Page 2: daily bars (missing days hatched), how it's calculated, the Hydro One bills referenced (dates covered, e.g. "Nov 1–5, 5 of 30 days", bill total, charged on this statement), payment and contact. Every page says it's prepared by the landlord and isn't a bill from Hydro One.
  - Server-side PDF with pdfmake: embedded fonts, vector charts, nothing fetched.
  - Settings → Statements: issuer, tenant, due days, payment instructions, basis, HST mode and number, numbering prefix. Personal fields are audited as "set / not set", never their values. Clear data and Reset everything keep issued statements.
  - Database triggers keep issued and void statements unchanged: status only moves draft → issued → void.

## [0.6.1] - 2026-12-17

### Added
- Pages refresh by themselves when the inbox imports a file, with a short "New data imported — updated" notice naming it.
- Settings → Backups (admin): **Download database (.sqlite)**, a consistent copy of the database. By default without credentials (password hashes, sessions, invite and reset links blanked); **Full copy** keeps them, with a warning. Audited.
- The Backups card says where backups go, whether a second copy is set ("Not set — backups live only in appdata; map /backup-copy to another share"), and when the last nightly backup ran and how it went, failures included.
- `docs/DATA-MODEL.md`: a diagram and one line per table and column, generated from the database schema (`node scripts/data-model.mjs`); CI checks it's up to date.
- Hydro One 2025 delivery rates (UR, R1, R2, from the OEB 2025 rate order, with sources), so December 2025 is no longer priced with 2026 rates. Instances that never edited their delivery table get them automatically; an edited table is kept as it is.

### Changed
- Coach house: the headline reads **Mostly billed · N %** when at least half the kWh are billed; the header shows the data's own first and last day rather than whole months.
- The **Billed** badge's ⓘ explains that each bill's delivery line is split into fixed and per-kWh parts by a fit to all bills, so billed months can shift slightly when more bills arrive.
- The Calibrated layer reads "same as Adjusted (factor 1)" while every calibration factor is 1.
- Clear data's Done dialog has a single **Close** button.
- A failing second backup copy no longer fails the backup itself; it's shown on the card and audited.

### Removed
- Two settings that changed nothing: **Location** (there's no weather data yet) and the sensor **Voltage** field (imported files already carry the hub's kWh; a scale error is what the calibration factor is for). Every remaining setting and control now has a test proving it changes something.

### Fixed
- Leaving a page while a large chart (the Usage heatmap) was still painting on a slow machine logged an error ("Cannot read properties of null").
- The Ontario Distribution Rate Protection cap for July 2025 – June 2026 is $42.88; it was $44.47 (the amount from July 2026) for all of 2026.

## [0.6.0] - 2026-12-17

### Added
- **Check for rate updates** (Settings → Rate sources, admin): reads the OEB electricity-prices page and Hydro One's rates page, shows what differs from the stored prices and delivery rates (new, changed and end-dated rows, with effective dates and the page address), and applies only what you approve. A page that doesn't parse completely is reported and changes nothing. Both the check and the approval are audited.
- Rate sources are editable: each has a declarative JSON template (where the values are, their units, effective-date rules and sanity ranges) with Test (a dry run that saves nothing), Save (numbered, audited versions), import, export and paste. `docs/RATE-TEMPLATES.md` describes the format; `node scripts/rate-template.mjs inspect|test` helps write one.
- A monthly CI job runs the shipped templates against the live pages and opens an issue when a page stops parsing or the rates change.
- Slow tests (over 2 s locally, 8 s on CI) are listed as warnings and in the CI job summary.

### Changed
- Outbound requests: Coach Potato now goes online only when an admin clicks **Check for rate updates** or **Test**, and only to the listed sources (https, public addresses; no cookies, credentials or personal data). It made none before.

### Fixed
- Tests remove the temp folders they create (also when a test fails), and a test run fails if one is left behind. Before, every run left its databases and uploads in the system temp folder, so local real-data runs left copies of real data there. The e2e server removes its folder on shutdown too.

## [0.5.0] - 2026-12-17

### Added
- Efergy-first costing (SPEC §4.14): every number works with the Efergy data alone; Hydro One data enriches it and never gates it.
  - Provenance badges: Measured, Estimated or Billed on the coach-house statement, its KPIs, the plan card and Costs & Plans.
  - The coach-house statement no longer needs the meter. Unbilled months are Estimated: clamp kWh × the dated RPP price for the account's plan, plus line losses, delivery and regulatory charges, OER and HST. Each row names the rates it used.
  - Delivery and regulatory rates for estimated hours come from your own rates in Settings, else a robust fit to at least 3 bills, else the new dated, editable Hydro One delivery-rate table (Settings → Delivery rates; UR, R1, R2, seeded from the OEB 2026 rate order with source links). A warning names dates the table doesn't cover.
  - Billed periods use the meter's hourly prices and each bill's own rates, and show billed − estimate for the same hours.
  - Rate class and account plan settings.
  - Clamp gaps can be filled from the weekly pattern (the same hour of the week over ±4 weeks) where the meter can't help; the statement shows kWh by source.
  - Imports list the months whose coach-house cost or kWh they moved, from what to what and why ("Jan 2026 coach cost: $199.09 estimated → $197.35 billed (now billed)"), in the import result, the audit log and the inbox log.
  - Two clean slates in Settings → Backups & maintenance, each with its own confirmation built from the live database: "Clear data, keep settings" (deleted / kept lists) and "Reset everything" (every setting current → default; type the instance name). Both write a `pre-clear-data` / `pre-reset-all` backup first and name it.
  - "Download from Hydro One" button with three steps on the Hydro One data page, Imports and the stale-data banner.
  - The Dashboard links to the clock check's proposal while one is pending (the clock still changes only when you apply it).
  - `CLIENT_LOG_RATE_PER_MIN` sets the browser-log rate limit (default 60).

### Changed
- Plan advice without meter data: the Dashboard and Costs & Plans show the clamp's own comparison, labelled "coach house only — estimate; the plan applies to the whole account". With meter data they still lead with the whole account.
- The fit of delivery rates to the bills is robust to one bad bill and needs at least 3 bills.

## [0.4.1] - 2026-12-16

### Added
- Dashboard reminder when the Hydro One meter data is more than 35 days old, to download a new Green Button file (up to 24 months) into the inbox. Dismissing it hides it until the meter data moves to a new date.
- Deploy guide: mapping the `coachpotato-inbox` share on a Mac and on Windows, and saving browser downloads straight into it.

### Fixed
- Coach house statement fits a 1360 px window with the sidebar open; each period's $ and % sit under its kWh.
- The inbox leaves browser downloads in progress (`.crdownload`, `.part`, `.download`, `.tmp`) alone instead of moving them to `failed/`.

## [0.4.0] - 2026-12-16

### Changed
- UI refresh in the shadcn/ui dashboard style. No feature, API or data changes.
  - Collapsible left sidebar in groups (Overview, Data, Activity, Settings): icons when collapsed (Ctrl/⌘ B), a sheet on phones; role-based hiding unchanged.
  - Top bar with a breadcrumb, the data layer, the theme toggle and a user menu (account, sign out). Usage's date range moved there, as a range button with presets.
  - KPI cards: a short label with its ⓘ, a big number and one short line. Explanations live in the glossary, on every page. The Dashboard's average per measured day shows the last 30 days against the 30 before.
  - Chart cards: title, unit and ⓘ, with Chart/Table/CSV always top-right (icon-only on phones); skeletons while loading; "No data yet — import a file" instead of a blank chart.
  - Charts use the page font and the app's popover style for tooltips, in light and dark.
  - Data health's issues and flags are a compact table (type, count, hours, kWh affected, excluded).
  - Tables have a sticky header, sortable columns, a filter box and pages of 25 rows.
  - Settings tabs and the Activity tabs use the same tab style.

### Fixed
- Browser click logs name a control once ("Activity", not "ActivityActivity") and an audit row as "Audit entry #N" instead of its whole text.
- Audit wording: a password reset from the command line names the account once ("The command line reset the password of “…”."), and a sensor clock change names the sensor.
- The Audit page's user filter lists accounts and system actors only, not names typed at a failed sign-in.

## [0.3.0] - 2026-12-16

### Added
- Import delta summary (ING-10): the dry run says what an import will add ("Will add 27 hours (… kWh) …"), and the result what it added, changed and kept, with any new conflicts and the new end of the data. The same sentence goes in the import's audit row and the inbox `.log` file.
- Dashboard "Data through": the last stored hour of the clamp and of the meter, and the last import, so a new export's effect is visible.
- Server logs (LOG-1): besides the container log, NDJSON files in `/config/logs`, rotated daily and by size, kept 14 days or 50 MB by default (Settings → Backups & maintenance → Log retention, audited). One line per request with the user, status and time; query values are never written.
- Browser logs (LOG-2): errors with stack, unhandled rejections, console errors and warnings, API calls (path, status, time, request ID), page changes, clicks on buttons, links and tabs (by name, never typed values), slow loads and API calls, and session starts, sent in batches to the server. Before sign-in they're accepted anonymously, at a lower rate.
- Redaction (LOG-4): passwords, session and CSRF tokens, cookies, Authorization headers and invite/reset tokens never reach a log; a test sends secrets through every path.
- Every response carries `X-Request-Id`, also recorded in audit rows, server log lines and browser network events.
- **Activity** (admins): **Audit** is a day-by-day timeline with one plain sentence per entry. It has filters (user, category, outcome, dates, text), a detail panel (field-by-field changes, IP, role at the time, raw JSON), the chain-integrity badge and the CSV export (AUD-2). **Logs** shows server and browser logs live, with Pause/Resume, filters, a category legend and NDJSON export. A request ID shows every log line and audit row for that request (LOG-3).

### Fixed
- Under the development server (React StrictMode), leaving a page with a large chart such as the hour × day heatmap could throw "Cannot read properties of null (reading 'layerStack')"; charts now render on the renderer's next frame.
- The Copy button for invite and reset links failed when the app was opened over plain http on a LAN address (the clipboard API only exists on HTTPS or localhost); it now falls back to selecting and copying the link.

### Changed
- Import summaries show meter hours in Toronto time instead of a UTC timestamp.
- The main navigation wraps to a second line instead of hiding items off the right edge.
- The Dashboard overview's last hourly reading is now the selected sensor's last stored hour (it used to compare clamp and meter file ranges, whose time formats don't sort together).

## [0.2.0] - 2026-12-16

### Added
- Multiple users with roles (SPEC AUTH-3): **admin** (everything), **editor** (imports, overrides, settings, rebuild; no users or backups) and **viewer** (read-only, exports included). The API enforces every role on every route; the UI only hides what a role can't use.
- Users page: one-time invite links (7 days) and password-reset links (24 h) for an admin to copy, change roles, disable/enable (never delete). Disabling ends the user's sessions; the last active admin can't be disabled or demoted. Only token hashes are stored, tokens live in the URL fragment, nothing is emailed, and the public link endpoints are rate-limited like login. Every action is audited.
- Your account page: role and password change, for every role.
- An ⓘ next to every metric (tiles, charts, health figures, plans, the coach-house statement, clock check, import results): its explanation opens after a short hover, on keyboard focus, or with a tap. All the text lives in one glossary file, also shown on a new Glossary page. Tests check that every ⓘ resolves to an entry and that the glossary names no tariff numbers.
- Database migration `0004_auth3_invites_resets` (new tables only; a backup is written before it runs).

### Fixed
- The container no longer exits at startup when `/inbox` isn't writable (e.g. started without an `/inbox` mount, where Docker's anonymous volume was root-owned). An unusable inbox now pauses with one log warning, the Imports page says why, and it resumes once the folder is writable. The image's `/inbox` is owned by 99:100, so an unmounted inbox works for the default user.
- `scripts/release.mjs prepare` keeps `### Planned` under Unreleased instead of moving it into the release section.
- CI on `main` pushes: the audit route-coverage test timed out under load (Vitest's 5 s default). That file now allows 30 s.

### Changed
- `OPS-6 (primary harness)` is a required check on `main`.

## [0.1.1] - 2026-12-15

### Fixed
- Black page when opened at a LAN address over plain HTTP (e.g. `http://192.0.2.10:8080`): the default security headers included CSP `upgrade-insecure-requests`, so browsers fetched every asset over https and nothing loaded. Browsers exempt localhost, so tests missed it. The page's and the API docs' policies no longer upgrade requests, and HSTS is off (a TLS proxy in front can add it). CI now loads the built image through the container's bridge IP in Chromium (`scripts/lan-smoke.mjs`).

## [0.1.0] - 2026-12-15

First public version.

### Changed
- Renamed from Wattson before first release.
- Release flow for a protected `main`: `scripts/release.mjs prepare` commits the version bump on a release branch for a pull request, and `scripts/release.mjs tag` tags the merged commit. Branch and tag rulesets are documented in `docs/BRANCH-PROTECTION.md`.

### Security
- pnpm overrides move ExcelJS's transitive `unzipper` (≥ 0.12.5), `uuid` (≥ 11.1.1) and `glob` (≥ 14.0.6), and drizzle-kit's dev-only `esbuild` (≥ 0.25), to patched versions; `packages/core/test/xlsx-deps.test.ts` checks ExcelJS still reads, writes and round-trips with them.
- The secret scan covers the full history on a push that creates a branch (it used to fail on a root commit), and can be run by hand.

### Fixed
- OPS-6 primary harness: commands run with `docker run --init`, since QEMU as PID 1 hangs on SIGILL instead of exiting 132 (this hung the first release run). Every docker command in `scripts/ops6.mjs` has a time limit. Pull-request CI now runs the primary harness too, on an arm64 runner.

### Added
- Parsers for Efergy E-Max `HH.CSV`, `DD.CSV` and `MM.CSV`, the hourly sheet of a TOU calculator workbook (`.xlsx`), and Hydro One Green Button XML (hourly intervals with cost, TOU code and quality, plus bill summaries).
- Data-quality engine: gaps, dropouts, duplicates, suspect edges, outliers, flat-lines, DST anomalies, daily and monthly cross-checks, coverage and a health score.
- Tariff engine: effective-dated TOU, ULO and tiered prices from OEB sources, OEB holidays with the weekend rule, coverage-scaled tier thresholds, OER and HST, and the bill formula.
- Clock modes (fixed EST, fixed offset, Toronto wall time) and clock-offset detection against the meter.
- Shared-meter support: main house = meter − clamp, delivery and regulatory rates derived from bills, a per-month or per-bill sub-unit statement, and optional gap estimation. With a sub-unit clamp, plan advice (Dashboard card, Costs default) comes from the whole account's meter; the clamp view is labelled informational.
- API (Fastify + SQLite): first-run admin, sessions, CSRF, login lockout, audit log, dry-run uploads, watched inbox, idempotent merges and conflict review.
- Web UI: dashboard, usage, costs and plans, coach house, data health, adjustments, imports, Hydro One guide and settings; light, dark and phone layouts; every chart with a table and CSV view.
- Overrides with layers (raw, cleaned, adjusted, calibrated), Excel export, backups, restore, rebuild from raw files, and a recovery CLI.
- Synthetic, deterministic test fixtures and golden tests; MIT licence and third-party notices.
- Production image `ghcr.io/yanko/coachpotato` for `linux/amd64` and `linux/arm64`: Debian slim with Node 26, better-sqlite3 compiled from source, non-root (`PUID`/`PGID`/`UMASK`/`TZ`), health check, migrations on start after a `pre_migrate` backup, optional `/backup-copy` second backup folder.
- Unraid template (`unraid/coachpotato.xml`), `compose.prod.yaml` and `docs/DEPLOY-UNRAID.md`.
- Release workflow: native multi-arch builds, an AVX2-free gate under QEMU `SandyBridge` with negative and positive controls (`scripts/ops6.mjs`), provenance attestation and SBOM.

[Unreleased]: https://github.com/yanko/coachpotato/compare/v0.8.0...HEAD
[0.8.0]: https://github.com/yanko/coachpotato/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/yanko/coachpotato/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/yanko/coachpotato/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/yanko/coachpotato/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/yanko/coachpotato/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/yanko/coachpotato/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/yanko/coachpotato/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/yanko/coachpotato/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/yanko/coachpotato/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/yanko/coachpotato/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/yanko/coachpotato/releases/tag/v0.1.0
