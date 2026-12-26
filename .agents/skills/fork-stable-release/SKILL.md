---
name: fork-stable-release
description: Upgrade aix Code (get-aix/aix-code) to the newest published upstream T3 Code stable release and ship it end to end, including publish. Use when asked to upgrade, sync, bump or release the fork to a new upstream version (for example v0.1.18), or to cut a stable fork release. Covers the upstream merge, release versions and upstream marker, the Nix hash, PR checks, the build-only run and the publish. Not for fork fixes between upstream releases: those need no manifest edit.
---

# Fork stable release

Moves the fork onto the newest published upstream stable tag and ships it. The runbook is
[docs/operations/fork-release.md](../../../docs/operations/fork-release.md); read it when a step is unclear.
Activate [soft-fork-guardrails](../soft-fork-guardrails/SKILL.md) for the upstream review.

## Authorization

The maintainer has authorized this whole flow, publish included. Do not ask for a publish OK, and do not
ask for manual Windows or Android install checks. Those are waived.

Stop and report, instead of working around it, when:

- a required check fails and a rerun does not fix it;
- a merge conflict needs a product decision, or the upstream range contains something the review cannot settle;
- a job keeps getting cancelled before it gets a runner.

Never force-push, move a tag, or delete a tag. The one exception is the orphan-tag recovery in the runbook.

## 1. Find the target

- Latest upstream stable: `gh api repos/pingdotgg/t3code/releases/latest --jq .tag_name`. The API already
  skips drafts and prereleases.
- Current fork marker: `.github/upstream-stable.json` on `main`. If its `tag` equals the latest stable,
  there is nothing to do. Report that and stop.
- No sync PR may already be open: `gh pr list --repo get-aix/aix-code --state open`.
- Fetch the tags: `git fetch upstream --tags`. This can take minutes, so run it in the background and wait.
  Do not start it twice.

## 2. Branch and merge

- Start from a clean tree on `origin/main`: `git switch -c automation/upstream-stable-<version> origin/main`.
- `git merge --no-ff <tag>`. Merge the tag only, never `upstream/main`.
- Resolve conflicts with fork-owned files staying fork-owned and upstream-owned files following upstream,
  as [soft-fork-guardrails](../soft-fork-guardrails/SKILL.md) lists. Keep each fork feature at its call site.
- Review every upstream commit in the range, not just the diffstat:
  `git log --no-merges --stat <previous-tag>..<tag>`. Give workflows, build and release scripts, `native/`,
  mobile build config and toolchain pins the same attention as feature code. Diff upstream `release.yml`,
  `release-desktop.yml`, `ci.yml` and the mobile workflows against the `fork-*.yml` files and `flake.nix`.
- List any commit that needs a fork follow-up in the PR body, and fix it before merging.

## 3. Release metadata

Upstream tags still carry the previous version in their manifests. Skipping the bump makes the release
preflight fail, which happened for v0.1.16.

1. `node scripts/update-release-package-versions.ts <X.Y.Z>` sets `apps/server`, `apps/desktop`,
   `apps/web` and `packages/contracts`.
2. Set `.github/upstream-stable.json` to `{ "tag": "v<X.Y.Z>", "commit": "<sha>" }`, where the SHA is
   `git rev-parse v<X.Y.Z>^{commit}`.
3. If `pnpm-lock.yaml` changed, run `node scripts/update-flake-pnpm-hash.mjs`. `flake.nix` must keep
   exactly one `hash = "sha256-..."` line.
4. Commit the merge and the version bump as separate commits, using the existing wording:
   `chore: sync upstream stable v<X.Y.Z>` and `chore: set release package versions to <X.Y.Z>`.

## 4. Local checks

- `vp run check:changed`. Do not run `vp run -r test`.
- `node --test scripts/fork-invariants.test.mjs scripts/check-fork-docs.test.mjs .github/scripts/fork-ci-checks.test.cjs scripts/upstream-stable-sync.test.mjs scripts/update-flake-pnpm-hash.test.mjs`
- `node scripts/check-fork-docs.mjs`
- If upstream added workflow files: `bash scripts/configure-fork-github.sh --dry-run`, then the same
  command without `--dry-run`.
- If the sync changed a user-visible or operational fork behavior, update the mapped fork docs in the same
  PR, following [fork-docs](../fork-docs/SKILL.md).

## 5. PR, CI and merge

- Push the branch and open the PR against `main`. Title: a conventional commit such as
  `chore: sync upstream stable v<X.Y.Z>`. Body: the problem in a sentence, what the merge changed, and
  the verification you ran.
- Wait for the five required `Fork CI` checks: Fork Quality, Fork Server, Fork Web, Fork Desktop Build,
  and Fork Mobile Type and Unit. Use `watch_pull_request` rather than polling.
- Merge with a merge commit, pinned to the head SHA:
  `gh pr merge <n> --merge --match-head-commit <sha>`.
- Wait for `Fork CI` on the new `main` commit to go green. The release preflight requires it.

## 6. Build-only run

- Dispatch on `main` with publish off:
  `gh workflow run fork-release.yml --ref main -f channel=stable -f version=<X.Y.Z>`
- Find the run ID with `gh run list --workflow fork-release.yml --repo get-aix/aix-code`, and keep it.
- Build-only is green when the Nix package, desktop bundle, Android APK, Linux CLI, Windows installer,
  macOS arm64 app and the combined "Verify and package fork installers" job all pass. The per-platform
  `Verify` jobs are skipped on this path, which is expected.
- On a failed job, rerun only that job on the same run ID with `gh run rerun <id> --failed`. Rerunning the
  same ID keeps `artifact_run_id` valid. Known transient failures: an artifact download returning 404
  right after upload, and a macOS job that never gets a runner. Rerun at most twice per job, then stop
  and report. Do not switch runner labels to get around it: the macOS job pins `macos-26` for Xcode.

## 7. Publish

Dispatch with the same version, the source commit the build used, and the build-only run ID:

`gh workflow run fork-release.yml --ref main -f channel=stable -f version=<X.Y.Z> -f publish=true -f source_commit=<sha> -f source_branch=main -f artifact_run_id=<build-run-id>`

Confirm all of these:

- the `v<X.Y.Z>` tag exists and points at the source commit;
- the `aix Code v<X.Y.Z>` release exists, is not a draft, and is marked Latest;
- the `release` branch moved to the same commit;
- the publish run is green.

If the publish fails between creating the tag and creating the release, the runbook's orphan-tag recovery
applies. Confirm that the release is missing, delete only that tag, then dispatch the publish again.

## 8. Report

Give the user, with links: the sync PR, the build-only run ID, the publish run, the release page, and any
open items. Open items are typically the user-facing `docs/user/fork.md` text if a change was user-visible.
Mention each choice you made, such as how a conflict was resolved.
