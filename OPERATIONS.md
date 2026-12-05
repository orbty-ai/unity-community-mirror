# Community intake operations

**STATUS: DISABLED by owner decision.** Do not enable schedules until explicitly approved. Compute is expected to cost USD 0 while both repositories remain public and use standard GitHub-hosted runners; this is not an approval for larger runners, private-repository usage, or increased retention.

| ID | CATEGORY | POLICY |
|---|---|---|
| OP_01 | SCHEDULE | Mirror: 03:15 UTC daily; catalog: minute 45 every three hours (8/day). Disabled means zero scheduled runs. |
| OP_02 | MEASURED_BASELINE | Mirror run 47535100177: 7 + 6 job seconds, artifact ZIP 281,681 B. Empty catalog run 47535105203: 16 + 7 + 11 job seconds, artifacts 11,509 B total. These are observations, not scale benchmarks. |
| OP_03 | CAPACITY | 100 repositories/run; 64 new-release attempts/run; 32 unseen versions/repository; 100 MiB API response bytes/run; 50 MiB tree bytes/repository; 1 GiB Git object ceiling and 100 MiB/run growth ceiling. See AUTHORING.md for time/file/fairness limits. |
| OP_04 | API | GITHUB_TOKEN normally has 1,000 core requests/hour/repository; authenticated Search has 30 requests/minute. Rough demand: search + 2 calls/repo + (1 tree + file count) per new release. About 44 simultaneous new 20-file repos exceed 1,000 requests before overhead. |
| OP_05 | STORAGE | Git objects/locks are retained. Alert at 800 MiB; do not rewrite history to evade the ceiling. Catalog installer verifies every listed version, up to 32/plugin; revisit design before 1,000 plugins. |
| OP_06 | RETENTION | Existing artifacts showed ~90-day retention. Bundles contain history, so retention amplifies mirror growth. Consider 7 days for transient bundles after owner approval; no retention change made here. |
| OP_07 | ALERTS | Intake >5 minutes, catalog >2x baseline, any failed publisher/installer, quota remaining <200, queue older than two cycles, or >80% storage allowance. Suggestions only: no alert automation installed. |
| OP_08 | SOURCES | Actions jobs API for duration; artifacts API for ZIP sizes/expiry; repository API size in KiB; snapshot/status for counts; actual job token response rate-limit headers for quota. Missing telemetry is not zero. |
| OP_09 | HUMAN_WORK | Estimate 15–45 minutes/report, 10–20 minutes/revocation, 15–30 minutes/identity hold; security investigations can take hours/days. |
| OP_10 | SUMMARY | Mirror job summary reports snapshot/bundle bytes and state counts; API calls/network bytes remain NOT_RECORDED. No new permissions. |

The catalog reads the mirror snapshot and applies local revocations even if that snapshot is unavailable. Its installation-proof job is separate from publication. The application caches catalog data; JSON size is not total per-launch traffic because refresh uses Git and may fetch images.

## Approval and activation

Confirm that the published app version (planned 1.5.3) contains PR 56's community revocation consumer; a merged PR alone is insufficient. Confirm green app contract checks, reviewed vendor pins, branch protection, private vulnerability reporting, and capacity/retention ownership. Enabling a workflow also enables its cron immediately: supervise the validation window.

```sh
gh workflow enable mirror.yml -R orbty-ai/unity-community-mirror
gh workflow run mirror.yml -R orbty-ai/unity-community-mirror --ref main -f dry_run=true -f validation_id=activation-check
# Verify the exact run; then publish and inspect snapshot:
gh workflow run mirror.yml -R orbty-ai/unity-community-mirror --ref main -f dry_run=false -f validation_id=activation-publish
gh workflow enable catalog.yml -R orbty-ai/unity-community-plugins
gh workflow run catalog.yml -R orbty-ai/unity-community-plugins --ref main -f dry_run=true -f validation_id=activation-check
# Require successful generation AND installation proof before publishing:
gh workflow run catalog.yml -R orbty-ai/unity-community-plugins --ref main -f dry_run=false -f validation_id=activation-publish
```

Disable on failure or owner request; disabling does not cancel an already-running job:

```sh
gh workflow disable mirror.yml -R orbty-ai/unity-community-mirror
gh workflow disable catalog.yml -R orbty-ai/unity-community-plugins
gh api repos/orbty-ai/unity-community-mirror/actions/workflows/mirror.yml --jq .state
gh api repos/orbty-ai/unity-community-plugins/actions/workflows/catalog.yml --jq .state
```

## Five-line monthly review

1. MONTH_01 — Record approval/state, public visibility and standard runner labels.
2. MONTH_02 — Review 30 days of durations, failures, API headers and pending queues.
3. MONTH_03 — Compare Git/index/artifact sizes, retention and Billing against thresholds.
4. MONTH_04 — Resolve reports/identity holds and verify kill lists and deployed app version.
5. MONTH_05 — Record actual numbers, revised estimates and the owner's next decision.

## Vendor direction

App source -> regenerated mirror vendor -> reviewed SHA pin in the app/catalog workflows. The app safety check compares the proposed PR head, not pre-merge main. On drift, in an isolated runner with the app dependencies and the intended app revision checked out, run from this repository:

```sh
node scripts/vendor.mjs /absolute/path/to/app-checkout
node scripts/check-vendor-drift.mjs /absolute/path/to/app-checkout
node --test scripts/*.test.mjs
```

Validate on a branch, publish the vendor, and update consumer pins through their own review gates. All app changes require a PR with checks; the coordinator merges.

POLICY_01 — Static checks and hashes are not malware certification or proof against unknown tracking/impersonation.
POLICY_02 — Reports, human review, permission decisions and revocation remain necessary.

References: [Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions), [API quotas](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [repository limits](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits). Standard macOS runners in public repos remain free; larger runners are billed even there. Private usage depends on plan allowances and runner rates.
