# Security policy

## Supported versions

Only the latest release gets security fixes.

## Reporting a vulnerability

Please **don't open a public issue**. Use GitHub's private vulnerability reporting on this repository (Security → Report a vulnerability). Include the version, how to reproduce it, and the impact. You should get a reply within a week. Never include real energy exports or Green Button files in a report.

## Scope and design notes

Coach Potato is meant to run on a home server on a private network, behind a reverse proxy if exposed at all.

- One admin account is created on first run; sessions use HTTP-only cookies with CSRF protection, and failed logins are rate-limited and locked out.
- Every change is written to an audit log.
- Uploads are size-limited and parsed in-process; the Green Button customer-information file is refused and never stored.
- Coach Potato makes no outbound network requests.
- Set `TRUST_PROXY` only when a reverse proxy you control sits in front, so client IPs in the audit log can't be spoofed.

Hydro One auto-sync (planned, optional) would store your utility credentials encrypted with a key that never enters the database, and stays off by default.
