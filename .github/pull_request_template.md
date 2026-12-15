## What and why

<!-- What does this change, and why? Link the issue if there is one. -->

## Checklist

- [ ] `pnpm lint`, `pnpm typecheck` and `pnpm test` pass; `packages/core` coverage stays ≥ 90 %
- [ ] `pnpm e2e` passes (UI changes)
- [ ] No real exports, personal data or secrets in code, fixtures, screenshots or the description
- [ ] Tariff numbers have an official source, or stay `null` / unverified
- [ ] Migrations only added, never edited
- [ ] `CHANGELOG.md` updated under "Unreleased" (user-visible changes)
- [ ] `THIRD_PARTY_NOTICES.md` regenerated (dependency changes)
