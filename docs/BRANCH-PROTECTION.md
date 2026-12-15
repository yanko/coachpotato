# Branch protection and repository security

What is applied to the GitHub repository, and how to apply it to a fork. Applied with `gh api` (REST), so the same JSON can be reused; the web UI paths are given for each part.

## `main` (Settings → Rules → Rulesets → `main`)

Branch ruleset, target the default branch, enforcement **Active**, bypass list **empty**:

- **Restrict deletions** and **block force pushes**.
- **Require a pull request before merging:** 0 required approvals while there is one maintainer (raise to 1 when there are more), dismiss stale approvals on new commits, require conversation resolution. Allowed merge methods: **squash** and **rebase**.
- **Require status checks to pass**, with the branch up to date with `main`:
  - `Lint, typecheck, test` (CI)
  - `Playwright` (CI)
  - `Image + OPS-6 (fallback harness)` (CI: builds the amd64 image, checks it holds no tests or fixtures, runs the AVX2-free OPS-6 check)
  - `gitleaks` (Secret scan)
  - `analyze (javascript-typescript)` (CodeQL)
  - `OPS-6 (primary harness)` (CI: the release's binfmt harness, QEMU `SandyBridge` on an arm64 runner, against the image the fallback job built)

  After a merge, also wait for CI on the `main` push to finish green before the next step (tag, next PR). A PR's checks don't catch everything: a test that times out only under `main`'s load went unnoticed for three merges.
- **Require linear history.**
- **Require signed commits:** off until commit signing is set up; turn it on then.

Nothing reaches `main` without a pull request, releases included: see the release flow in `docs/BOOTSTRAP.md` §5 (`scripts/release.mjs prepare`, PR, merge, `scripts/release.mjs tag`).

## Version tags (Settings → Rules → Rulesets → `release tags`)

Tag ruleset on `refs/tags/v*`, enforcement **Active**: **restrict creations, updates and deletions**, with only the repository admin role on the bypass list. A version tag starts `.github/workflows/release.yml`, which publishes the image; only an admin can create one, and a published tag can't be moved or deleted.

## Code security (Settings → Advanced Security)

- **Private vulnerability reporting:** on (see `SECURITY.md`).
- **Dependabot alerts** and **Dependabot security updates:** on. Version updates come from `.github/dependabot.yml`.
- **Secret scanning** with **push protection:** on.
- **CodeQL:** the workflow in `.github/workflows/codeql.yml`; leave CodeQL *default setup* off so the two don't both run.

## Actions (Settings → Actions → General)

- **Workflow permissions:** "Read repository contents and packages permissions". Each workflow starts from `permissions: contents: read`, and the jobs that need more ask for it themselves:

  | Workflow | Job | Extra permissions |
  |---|---|---|
  | `release.yml` | `image` | `packages: write` (push the per-platform images by digest) |
  | `release.yml` | `ops6` | `packages: read` (pull the amd64 image) |
  | `release.yml` | `publish` | `contents: write` (GitHub release), `packages: write` (tag `:version`/`:latest`), `id-token: write` + `attestations: write` (provenance attestation) |
  | `codeql.yml` | `analyze` | `security-events: write` (upload results) |
  | `gitleaks.yml` | `gitleaks` | `pull-requests: read` (list a pull request's commits) |

- **Allow GitHub Actions to create and approve pull requests:** off.
- Every action is pinned to a full commit SHA with the version in a comment; Dependabot proposes updates.

## Applying it with `gh` (repository admin)

```bash
gh api -X PUT repos/OWNER/REPO/private-vulnerability-reporting
```
```bash
gh api -X PUT repos/OWNER/REPO/vulnerability-alerts
```
```bash
gh api -X PUT repos/OWNER/REPO/automated-security-fixes
```
```bash
gh api -X PATCH repos/OWNER/REPO -F "security_and_analysis[secret_scanning][status]=enabled" -F "security_and_analysis[secret_scanning_push_protection][status]=enabled" -F allow_merge_commit=false -F delete_branch_on_merge=true
```
```bash
gh api -X PUT repos/OWNER/REPO/actions/permissions/workflow -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false
```
The two rulesets are `POST repos/OWNER/REPO/rulesets` with the rules above (`deletion`, `non_fast_forward`, `pull_request`, `required_status_checks` with `strict_required_status_checks_policy: true`, `required_linear_history`; and for tags `creation`, `update`, `deletion` with `bypass_actors: [{actor_type: "RepositoryRole", actor_id: 5, bypass_mode: "always"}]`, role 5 = admin).
