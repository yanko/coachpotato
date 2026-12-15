# Branch protection (to set up after the GitHub repository exists)

Settings → Rules → Rulesets → New branch ruleset, target `main`:

- **Restrict deletions** and **Block force pushes**.
- **Require a pull request before merging**, with 0 required approvals while there is one maintainer (raise to 1 when there are more), dismiss stale approvals on new commits, and require conversation resolution.
- **Require status checks to pass**, with branches up to date: `Lint, typecheck, test`, `Playwright`, `gitleaks`, and `analyze (javascript-typescript)`.
- **Require linear history** (squash or rebase merges).
- **Require signed commits** (optional; recommended once commit signing is set up).
- Bypass list: empty, or only the repository admin for emergencies.

Also under Settings:

- **Code security:** enable Dependabot alerts and security updates, secret scanning with push protection, private vulnerability reporting, and CodeQL (the workflow in `.github/workflows/codeql.yml`; leave default setup off so they don't both run).
- **Actions → General:** workflow permissions "Read repository contents" (each workflow asks for more only where it needs it); don't allow Actions to create or approve pull requests; allow only actions pinned to a full commit SHA if the plan offers it.
- **Tags:** a tag ruleset on `v*` restricting creation and deletion to admins, since a version tag triggers the release workflow.

Workflows pin every action to a commit SHA with the version in a comment; Dependabot (`.github/dependabot.yml`) proposes updates.
