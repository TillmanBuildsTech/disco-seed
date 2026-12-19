# Contributing to Disco Seed

`main` is always releasable. Nobody pushes to it directly: every change goes
through a short-lived branch and a pull request with green CI, and releases are
cut by merging a release PR that a bot keeps up to date.

## The flow at a glance

1. Branch off `main`: `git switch -c feat/friends-pack`.
2. Commit as you like on the branch, push it, and open a pull request.
3. Give the PR a [Conventional Commits](https://www.conventionalcommits.org) title.
   The **PR title check** enforces it.
4. **CI** runs lint, typecheck, tests, the build, and validates the starter packs.
5. When CI is green, **squash and merge**. The PR title becomes the one commit on
   `main`.
6. The **Release** workflow keeps a release PR open, titled
   `chore(main): release 0.2.0`, with the next version and the changelog so far.
7. When you want to ship, merge the release PR. That bumps `package.json`,
   updates `CHANGELOG.md`, tags `v0.2.0`, and publishes a GitHub Release.

There is no long-lived `develop` or `release/*` branch. The release PR plays
that part: it collects what has merged since the last release, and nothing ships
until you merge it.

## Branch names

| Prefix | For |
| --- | --- |
| `feat/` | New features, e.g. `feat/friends-pack` |
| `fix/` | Bug fixes, e.g. `fix/role-order` |
| `docs/` | README and guides |
| `chore/` | Tooling, dependencies, CI |

## PR titles and versions

| Title starts with | Changelog section | Version bump (before 1.0) | After 1.0 |
| --- | --- | --- | --- |
| `fix:` | Bug Fixes | patch (0.1.0 → 0.1.1) | patch |
| `feat:` | Features | minor (0.1.0 → 0.2.0) | minor |
| `feat!:` or a `BREAKING CHANGE:` footer | Breaking | minor (0.1.0 → 0.2.0) | major |
| `docs:`, `chore:`, `test:`, `refactor:`, `ci:` | not listed | none on its own | none |

To ship 1.0.0, add a `Release-As: 1.0.0` footer to a commit, or edit the version
in the release PR.

## Checks to run before you push

```sh
npm run check         # Biome lint + format (npm run format fixes most issues)
npm run typecheck
npm test
npm run build
```

Tests never call Discord. They use the in-memory fake in `test/fake-discord.ts`.
For anything that changes how Disco Seed talks to Discord, also try it on a
throwaway test server with your own bot before merging.

## One-time repository settings

These live in the GitHub settings, not in the repo, so a maintainer sets them once:

1. **Protect `main`.** Settings → Rules → Rulesets → New branch ruleset, target
   the default branch, and turn on:
   - Restrict deletions
   - Block force pushes
   - Require a pull request before merging
   - Require status checks to pass, with `check` (CI) and `conventional-title`
     (PR title) as required checks
2. **Squash merges only.** Settings → General → Pull Requests: allow squash
   merging, set its default message to "Pull request title", and turn off merge
   commits and rebase merging.
3. **Let the release bot open PRs.** Settings → Actions → General → Workflow
   permissions: choose "Read and write permissions" and tick "Allow GitHub Actions
   to create and approve pull requests".

Release PRs opened by the bot don't trigger CI on their own, because GitHub
doesn't run workflows for events caused by its built-in token. That's fine: they
only change the version and the changelog, and `main` was already green.
