# Coach Potato

Self-hosted Efergy E-Max energy analytics for Ontario (Hydro One / OEB), shipped as a single Docker container for Unraid (amd64, **no AVX2**).

## Read first
- `docs/BUILD-PROMPT.md`: the original brief. **Phases are in its section 10.**
- `docs/SPEC.md`: requirements, decisions (D1–D5), golden numbers (§7). The source of truth when it differs from the brief.
- `docs/CONTEXT.md`: device, CSV quirks, tariffs, measured fixture facts, Hydro One login flow.
- `docs/BOOTSTRAP.md`: run, test, deploy.

## Phases
1. Core + parsers + dev env · 2. API + DB + ingestion + admin auth + audit · 3. Web v1 · 4. Overrides + backup/restore/rebuild · 5. Packaging + Unraid (**stop for deploy**) · 6. Insights + multi-user + price scraping · 7. *(opt)* Hydro One auto-sync · 8. *(opt)* live rtl_433 capture.
Each phase ends with tests + typecheck passing and a short summary. Don't start a phase without approval.

## Conventions
- pnpm workspaces: `apps/web`, `apps/api`, `packages/core` (pure, framework-free), `packages/schema` (Zod). TypeScript `strict`. Biome.
- Domain logic lives in `packages/core`, with unit tests and ≥ 90 % coverage. No aggregation in React.
- Web: charts go through `<EChart>` + `ChartCard` (units, exact tooltip, table/CSV toggle); missing data is hatched, never zero. Every metric gets an ⓘ (`term` is required on `Kpi` and `ChartCard`); its text goes in `apps/web/src/lib/glossary.ts` only, never inline. Colours come from the CSS chart tokens in `apps/web/src/styles.css`.
- Time: store UTC + original device text. Period logic in `America/Toronto` via a tz library. **No hand-rolled DST math.**
- **Never invent tariff numbers.** Unknown means `null`, with `verified` flags. Everything stays editable.
- **Migrations are append-only: never edit, regenerate, rename or delete a committed or applied migration; always add a new one.** `pnpm db:generate` also appends to `apps/api/drizzle/migrations.lock.json`; `apps/api/test/migrations.test.ts` fails if a locked migration changes. (Regenerating Phase 4's migration after a draft was applied broke a dev DB with "table reading_overrides already exists".) Pending migrations on an existing DB write a `pre_migrate` backup first.
- No no-op controls: every setting and UI control must change some output (API response, file, rendered value). `apps/api/test/settings-effect.test.ts` needs a case for each new setting; `apps/web/test/settings-editors.test.ts` checks every setting has an editor.
- Raw data is immutable. Overrides are separate, audited, reversible rows. Every mutating action writes an `audit_log` row.
- **No real data in the repo.** Committed fixtures are synthetic (`tests/fixtures/synthetic/`, CRLF/NUL on purpose), regenerated only by `node scripts/generate-fixtures.mjs` (a test runs `--check`). Real exports stay outside the repo and are read by local-only tests (`pnpm test:real`, `COACHPOTATO_REAL_DIR`), whose expected values live in `$COACHPOTATO_REAL_DIR/coachpotato-goldens.local.json`. Never open or import a Green Button `RetailCustomer` file (PII).
- Check library versions at install time (`npm view <pkg> version`, current docs). Don't trust versions in the brief or from memory.
- Native modules are built from source. The amd64 image must pass the SandyBridge (no-AVX2) smoke test, including its negative control (SPEC OPS-6).
- pnpm is installed globally and pinned via `packageManager`. No corepack. xlsx parsing uses ExcelJS.
- Packages are consumed as TypeScript source (`exports` → `src/index.ts`); imports use explicit `.ts` extensions and only erasable syntax (no enums), so Node 26 can run them without a build step. Time code uses Node's native `Temporal` (typed via TS 7's `esnext` lib).
- Biome ignores Markdown (`!**/*.md`): never let a formatter rewrite the docs.
- Cross-platform: no bash-only scripts (use Node scripts, or both `.sh` + `.ps1`).
- Ask before anything destructive or outside the repo (Docker pushes, deleting files, the Unraid box).

## Commands (Phases 1–5 work now)
```bash
pnpm install
pnpm test            # Vitest incl. golden tests
pnpm test:coverage   # packages/core must stay ≥ 90 %
pnpm typecheck
pnpm lint
pnpm dev             # API on :8080 + Vite/HMR web UI on :5173 (proxies /api)
docker compose up    # same, in a container (Mac + Windows)
pnpm build           # web → apps/web/dist, served by the API on :8080
pnpm db:generate     # new Drizzle migration from apps/api/src/db/schema.ts
pnpm build:native    # compile better-sqlite3 from source
pnpm e2e             # build + Playwright acceptance + light/dark/phone screenshots
pnpm coachpotato backup  # CLI: backup | restore <zip> | rebuild | reset-admin-password | factory-reset --confirm <name>
docker buildx build --platform linux/amd64 --load -t coachpotato:dev .   # production image
node scripts/ops6.mjs --image coachpotato:dev --harness chroot          # AVX2-free gate (SPEC OPS-6)
node scripts/lan-smoke.mjs --url http://<lan-ip>:<port>                 # UI over a non-localhost address (fresh instance)
node scripts/data-model.mjs                # regenerate docs/DATA-MODEL.md after a schema change (CI checks it)
node scripts/rate-check.mjs                # seed rate templates vs the live pages (monthly in CI)
node scripts/rate-template.mjs inspect <url|file>   # tables + text above, to write a rate template
node scripts/release.mjs prepare <x.y.z>   # release branch: bump + CHANGELOG + commit (then PR)
node scripts/release.mjs tag <x.y.z>       # after the merge: tag the merged commit; never pushes
```
