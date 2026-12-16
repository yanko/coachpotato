# Security policy

## Supported versions

Only the latest release gets security fixes.

## Reporting a vulnerability

Please **don't open a public issue**. Use GitHub's private vulnerability reporting on this repository (Security → Report a vulnerability). Include the version, how to reproduce it, and the impact. You should get a reply within a week. Never include real energy exports or Green Button files in a report.

## Scope and design notes

Coach Potato is meant to run on a home server on a private network, behind a reverse proxy if exposed at all.

- One admin account is created on first run; more users get a role (admin, editor, viewer) that the API checks on every route. Invite and reset links are one-time, expire, and are stored only as hashes. Sessions use HTTP-only cookies with CSRF protection, and failed logins are rate-limited and locked out.
- Every change is written to an audit log.
- Uploads are size-limited and parsed in-process; the Green Button customer-information file is refused and never stored.
- Coach Potato makes no outbound network requests.
- Set `TRUST_PROXY` only when a reverse proxy you control sits in front, so client IPs in the audit log can't be spoofed.

Hydro One auto-sync (planned, optional) would store your utility credentials encrypted with a key that never enters the database, and stays off by default.

## Dependency overrides

`pnpm-workspace.yaml` overrides a few transitive dependencies that upstream hasn't updated, so the patched versions ship:

| Package | Pulled in by | Minimum | Advisory |
|---|---|---|---|
| `unzipper` | ExcelJS | 0.12.5 | Zip Slip in `Extract` |
| `uuid` | ExcelJS | 11.1.1 | buffer bounds check in v3/v5/v6 |
| `glob` | ExcelJS → archiver | 14.0.6 | `ignore` bypass when the root contains braces |
| `esbuild` | drizzle-kit (development only, not in the image) | 0.25 | dev server readable from any website |

None of these code paths is used by Coach Potato: Excel files are read with `xlsx.load` and written with `xlsx.writeBuffer` (both in memory, through JSZip), and uploads require a signed-in admin. `packages/core/test/xlsx-deps.test.ts` checks that ExcelJS still reads, writes and round-trips with the overridden versions, including the streaming reader and writer that use them directly. Remove an override once its parent ships the fix.
