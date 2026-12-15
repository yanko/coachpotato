# Contributing

Thanks for helping. Bug reports, data quirks from other firmware versions, and price corrections with an OEB source are especially welcome.

## Ground rules

- **Never attach real exports** to issues or pull requests. Efergy CSVs and Green Button files describe your household; the Green Button customer file contains your name, address and account. Reproduce problems with the synthetic fixtures, or describe the shape of the data (timestamps, row counts) without values.
- **Never invent tariff numbers.** A price or rate that isn't confirmed from an official source stays `null` with `verified: false`. Link the source in the PR.
- Be kind; see the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

See [docs/BOOTSTRAP.md](docs/BOOTSTRAP.md). In short: Node 26, pnpm installed globally (no corepack), then `pnpm install`.

## Before you open a pull request

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:coverage   # packages/core must stay at or above 90 %
pnpm e2e             # for UI changes
```

## Conventions

- **Layout:** `packages/core` holds pure domain logic (no framework code, unit-tested); `packages/schema` holds Zod schemas; `apps/api` is Fastify + SQLite; `apps/web` is React. No aggregation in React components.
- **TypeScript:** strict; packages are consumed as source with explicit `.ts` imports and only erasable syntax (no enums).
- **Time:** store UTC plus the device's original text. Period logic runs in `America/Toronto` through `Temporal`; no hand-rolled DST arithmetic.
- **Data:** raw readings are immutable. Corrections are override rows; every change writes an audit row.
- **Migrations are append-only.** Never edit, rename or delete a committed migration; add a new one with `pnpm db:generate` (which updates `apps/api/drizzle/migrations.lock.json`).
- **Charts** go through `<EChart>` and `ChartCard` (units, exact tooltip, table/CSV view). Missing data is hatched, never zero. Colours come from the chart tokens in `apps/web/src/styles.css`.
- **Fixtures** in `tests/fixtures/synthetic/` are generated: change `scripts/generate-fixtures.mjs` (and `scripts/fixtures/`), run it, and update the goldens it moves. A test fails if the files drift from the generator.
- **Scripts** are Node (`.mjs`) so they run on macOS, Linux and Windows.
- **Dependencies:** check the current version when adding one, prefer permissive licences, and regenerate `THIRD_PARTY_NOTICES.md` with `node scripts/third-party-notices.mjs`.

## Commits and pull requests

Small, focused pull requests with a clear description and tests. Describe user-visible changes in `CHANGELOG.md` under "Unreleased". By contributing you agree your work is released under the [MIT licence](LICENSE).
