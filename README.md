# Coach Potato

*Coach house + couch potato: it sits quietly on the couch, watching the coach house use power.*

Self-hosted energy analytics for an **Efergy E-Max** home energy monitor, with Ontario (Hydro One / OEB) electricity prices. It takes the monitor's USB exports and, optionally, your Hydro One Green Button download, keeps a long-term archive of every hour, shows where data is missing, and works out what your electricity cost under time-of-use, ultra-low overnight and tiered pricing.

It runs as one Docker container (built for Unraid, works anywhere Docker does) and keeps all data on your own machine.

![Dashboard](docs/screenshots/dashboard-light.png)

<sub>All screenshots use the synthetic demo data in `tests/fixtures/synthetic/`.</sub>

## Features

- **Imports:** Efergy `HH.CSV` / `DD.CSV` / `MM.CSV` (with their quirks: CRLF, a NUL byte in DD, space-padded values), the hourly sheet of a TOU calculator workbook (`.xlsx`), and Hydro One Green Button XML, intervals and bill summaries. Drag and drop, or drop files in a watched `/inbox` folder. Overlapping exports merge idempotently, so Coach Potato becomes the archive the device itself can't keep.
- **Data health:** gaps, transmitter dropouts (runs of 0.00), duplicate hours after a reset, suspect partial hours next to gaps, outliers and flat-lines. Missing data is shown hatched, never as zero, and incomplete months are labelled everywhere.
- **Costs and plans:** TOU, ULO and tiered at the effective-dated OEB prices, with OEB holidays and coverage-scaled tier thresholds. Unknown prices stay empty ("needs price"); nothing is guessed.
- **Clock check:** the E-Max clock ignores DST. Coach Potato compares the clamp with the meter's hourly data and suggests the clock setting that fits best (fixed EST, a fixed offset, or Toronto wall time).
- **Shared meter / coach house:** when the clamp measures a sub-unit (a coach house, an in-law suite) on a shared Hydro One meter, Coach Potato derives the main house as meter − clamp and produces a per-month or per-bill statement for the sub-unit: kWh and cost by period at the utility's own hourly price, delivery and regulatory rates derived from your bills, OER and HST. Gaps can optionally be estimated from the main house's profile.
- **Tenant statements:** numbered two-page PDF statements for the sub-unit (a calendar month, a bill period or a custom range), built from the same figures as the Coach house page to the cent. Preview a draft, issue it (an immutable snapshot with the PDF and its SHA-256), void and re-issue; estimated periods are corrected automatically on a later statement once the bill arrives. Issued by you, never presented as a utility bill; issuer and tenant details stay in your database and out of the logs.
- **Adjustments without losing data:** raw readings are never changed. Overrides (set, scale, exclude, real zero) are separate, reasoned, audited and reversible, with a raw → cleaned → adjusted → calibrated layer toggle on every chart.
- **Exports and backups:** Excel workbook export, nightly and on-demand backups (zip), restore, rebuild from raw files, and a CLI for recovery.
- **Users and admin:** first-run admin account, then more users by one-time invite link with admin, editor or viewer roles enforced by the API; disable (never delete), password-reset links, sessions with CSRF protection, login rate-limiting, and an audit log of every change. Light, dark and phone layouts.
- **About:** the version and commit in the sidebar; an About dialog with the build, licence, every open-source component shipped and, for admins, the runtime and environment with a "Copy diagnostics" for bug reports (only named fields; nothing secret).
- **Activity:** a tamper-evident audit timeline in plain sentences, and live server and browser logs (rotated, with secrets redacted), linked by request ID. Admins only. Nothing leaves your server.

| Coach house | Data health |
|---|---|
| ![Coach house](docs/screenshots/coach-dark.png) | ![Data health](docs/screenshots/health-light.png) |

## Quick start

Requires Node 26 and pnpm (installed globally; the version is pinned in `package.json`), or just Docker.

```bash
pnpm install
pnpm dev
```

Then open http://localhost:5173, create the admin account, and upload the three files from the E-Max USB stick. With Docker instead:

```bash
docker compose up
```

More detail (Windows/WSL2, native modules, tests, backups, the CLI) is in [docs/BOOTSTRAP.md](docs/BOOTSTRAP.md).

### Unraid

Coach Potato ships as one image, `ghcr.io/yanko/coachpotato` (`linux/amd64` and `linux/arm64`; the amd64 image runs on CPUs without AVX2, such as Sandy Bridge Xeons). Install it from the template in [`unraid/coachpotato.xml`](unraid/coachpotato.xml); [docs/DEPLOY-UNRAID.md](docs/DEPLOY-UNRAID.md) has click-by-click steps for install, update, rollback and offline installs.

On any other Docker host:
```bash
COACHPOTATO_CONFIG=/srv/coachpotato/config COACHPOTATO_INBOX=/srv/coachpotato/inbox docker compose -f compose.prod.yaml up -d
```

## Configuration

Environment variables (all optional):

| Variable | Default | Purpose |
|---|---|---|
| `CONFIG_DIR` | `.data/config` | Database, raw-file archive and backups |
| `INBOX_DIR` | `.data/inbox` | Watched folder for exports |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Listen address |
| `TRUST_PROXY` | off | Trust `X-Forwarded-*` from a reverse proxy |
| `BACKUP_COPY_DIR` | — | Also copy each backup here (e.g. a share on another disk) |
| `UPLOAD_MAX_MB` | `50` | Upload size limit |
| `SESSION_TTL_HOURS` | `336` | Session lifetime |
| `LOGIN_MAX_FAILED` / `LOGIN_LOCK_MINUTES` | `5` / `15` | Login lockout |
| `AUTH_RATE_PER_MIN` | `10` | Requests a minute per IP on sign-in, setup, password change and invite/reset links |
| `CLIENT_LOG_RATE_PER_MIN` | `60` | Browser log batches a minute per signed-in user (a sixth of it for the sign-in page) |
| `INBOX_POLL_MS` | `5000` | Inbox scan interval |
| `LOG_LEVEL` | `info` | Log level |

Everything else (prices, holidays, delivery rates, calibration, clock mode, sensor roles) is set in the UI and is effective-dated and editable.

## Privacy

Everything stays on your machine: the database, the raw files and the backups live in `CONFIG_DIR`. Coach Potato makes outbound requests only when an admin clicks **Check for rate updates** or **Test** (Settings → Rate sources), and only to the sources listed there (by default the OEB and Hydro One rate pages); nothing about you is sent. There is no telemetry or analytics. The Green Button customer-information file (name, address, account) is refused on import and never stored.

Hydro One auto-sync is **not** part of this release. If it is added later it will be off by default, admin-only, and shown with a plain warning that it logs in with your own credentials and that automated access may be against Hydro One's terms of use. Manual Green Button download stays the supported path.

## Limitations

- **CT clamps aren't revenue-grade.** The E-Max measures current and multiplies by a configured voltage, with no power factor. Expect a few percent to 10 %+ difference from the utility meter. Coach Potato supports a calibration factor against the meter where the clamp and meter measure the same thing.
- **Sub-meter vs shared meter.** If the clamp measures only part of what the meter measures, the two can't be calibrated against each other; Coach Potato treats the clamp as a sub-unit and the main house as the difference. The few hours where the clamp reads more than the meter are clipped and flagged.
- **Prices:** only prices confirmed from OEB sources are filled in. Delivery and regulatory charges depend on your rate class and come from your own bills.
- **Ontario only** for tariffs and holidays. The Efergy parsing works anywhere.

## Disclaimer

Coach Potato is an independent project. It is not affiliated with, endorsed by or supported by Hydro One, the Ontario Energy Board or Efergy. Costs are estimates for understanding your usage, not a bill and not financial advice. Check your actual bill.

## Documentation

- [docs/SPEC.md](docs/SPEC.md): requirements, decisions and golden test numbers
- [docs/CONTEXT.md](docs/CONTEXT.md): the device, export formats, Ontario tariffs, data quirks
- [docs/BOOTSTRAP.md](docs/BOOTSTRAP.md): run, test, deploy
- [CHANGELOG.md](CHANGELOG.md), [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md)

## Licence

[MIT](LICENSE). Third-party licences are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Acknowledgements

Built with Claude (Anthropic).
