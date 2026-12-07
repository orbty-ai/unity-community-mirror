# Community intake operations

**STATUS: DISABLED by owner decision.** Do not enable schedules until explicitly approved. Compute is expected to cost USD 0 while both repositories remain public and use standard GitHub-hosted runners; this is not an approval for larger runners, private-repository usage, or increased retention.

| ID | CATEGORY | POLICY |
|---|---|---|
| OP_01 | SCHEDULE | Mirror: minutes 17/47 UTC; catalog: 23/53 UTC (48 runs/day each). Disabled means zero scheduled runs. |
| OP_02 | MEASURED_BASELINE | Mirror run 47535100177: 7 + 6 job seconds, artifact ZIP 281,681 B. Empty catalog run 47535105203: 16 + 7 + 11 job seconds, artifacts 11,509 B total. These are observations, not scale benchmarks. |
| OP_03 | CAPACITY | 100 repositories/run; 64 new-release attempts/run; 32 unseen versions/repository; 100 MiB API response bytes/run; 50 MiB tree bytes/repository; 1 GiB Git object ceiling and 100 MiB/run growth ceiling. See AUTHORING.md for time/file/fairness limits. |
| OP_04 | API | GITHUB_TOKEN normally has 1,000 core requests/hour/repository; authenticated Search has 30 requests/minute. Fast discovery uses a pushed checkpoint and updated sort; metadata/tag ETags and a daily 25-repo reconciliation slice. Intake hard cap: 400 HTTP calls/run, 800/hour at two runs; busy checks/other overhead need headroom below the normal 1,000/hour quota. |
| OP_05 | STORAGE | Git objects/locks are retained. Alert at 800 MiB; do not rewrite history to evade the ceiling. Catalog proofs are incremental; full recovery uses bounded resumable shards. |
| OP_06 | RETENTION | Existing artifacts showed ~90-day retention. Bundles contain history, so retention amplifies mirror growth. New bundles/plans/proofs now retain 7 days; unchanged runs create no bundle. Discovery cache is disposable and subject to GitHub eviction. |
| OP_07 | ALERTS | Intake >5 minutes, catalog >2x baseline, any failed publisher/installer, quota remaining <200, queue older than two cycles, or >80% storage allowance. Suggestions only: no alert automation installed. |
| OP_08 | SOURCES | Actions jobs API for duration; artifacts API for ZIP sizes/expiry; repository API size in KiB; snapshot/status for counts; actual job token response rate-limit headers for quota. Missing telemetry is not zero. |
| OP_09 | HUMAN_WORK | Estimate 15–45 minutes/report, 10–20 minutes/revocation, 15–30 minutes/identity hold; security investigations can take hours/days. |
| OP_10 | SUMMARY | Mirror job summary reports snapshot/bundle bytes and state counts; Current intake HTTP calls, successful response-body bytes, 304 count and rate-limit remaining are reported from the checkpoint cache; historical network counts remain NOT_RECORDED. No new permissions. |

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

## Incremental installation proofs

`verification-records.json` in the catalog repository is generated, disposable state, not an append-only identity lock. Keys hash `[plugin id, version, contentHash, verifier fingerprint]`; each record also binds the locked commit. The fingerprint hashes every actual vendored file and both verification scripts. Locks remain the source of truth. Only the trusted proof publisher writes records; plugin code is never executed.

Unchanged releases install zero times. Normal runs verify at most 32 missing entries in four matrix shards of eight. Each shard has 10 minutes of work, two minutes per fetch, 25 MiB packed Git objects and 25 MiB materialized content; aggregate ceilings are 100 MiB each. Each temporary repository/profile is removed after its release. Fetches use only that release tag with `--depth=1 --no-tags`; no whole-mirror clone. Git protocol overhead is not included in the pack-byte counter.

Missing/malformed records or fingerprint changes require a full review. Scheduled runs report this state and do not launch full review. A workflow-file push (including an engine pin change) or manual `full_verify` dispatch starts/resumes a bounded four-shard batch; repeat manual dispatches until pending reaches zero. A lost record therefore never causes one unbounded job. Successful proofs persist even if another shard/release fails; failed entries remain pending. With an already complete record, `full_verify: true` explicitly starts a fresh full verification even with the same fingerprint; while fullPending is true the same dispatch resumes successes instead of resetting them. Do not alter locks.

Revocation publication depends only on catalog generation, never on planning, installing, or publishing proofs. Failed verification is visible as a red verification job without blocking the independent revocation publisher. Job timeouts: generation/planning/publication/proof persistence 5 minutes; verification 15 minutes. Busy publication runs are skipped at the first guarded step; read-only setup may overlap. Verification never holds the catalog publication guard; short catalog/proof writes share a concurrency group. A publication rebases only its allowlisted generated changes onto fresh main, preserving independently written proofs. Robots remain disabled until owner approval.


## Half-hour discovery and capacity

| ID | CATEGORY | NORMAL_STABLE_OPERATION |
|---|---|---|
| INC_01 | CADENCE | 96 workflows/day, 2,880 per 30-day month if enabled; GitHub schedules are best effort, not a 30-minute SLA. Zero scheduled runs while disabled. |
| INC_02 | NO_CHANGE | One mirror validate job, two catalog jobs (generate + plan); publish, installer matrix and proof persistence skip. No commit or history bundle. Initial mirror checkout is shallow; full history is fetched only before a new frozen release or a changed snapshot publication, to retain storage checks and bundle ancestry. About 8,640 executed jobs/month before changes/manual validation. |
| INC_03 | DISCOVERY | Recent pushed window with one-hour overlap, sort=updated descending, at most five pages/run. Daily partitioned full discovery at most 15 calls/run catches old repositories newly opting in; 25 known identities/run reconcile removals, private/deleted repos and transfers. 1,000 identities take 40 half-hour runs (~20h) for a daily pass. |
| INC_04 | CACHE_LOSS | .intake-state cache stores checkpoint/pagination/ETags/seen signatures. Loss restarts bounded discovery/reconciliation; locks remain in Git. Failure queues retry. Search saturation is explicit; mass adoption can cause backlog, not unlimited requests. |
| INC_05 | BUDGET | Intake <=400 HTTP attempts/run (including Search/retries), <=800/hour nominal. Stable 0/100/1,000 repos: about 1 fast Search/run plus daily discovery and at most 50 metadata/tag requests/run during reconciliation; 304 responses reduce payload. This is an upper call model, not measured production load. |
| INC_06 | COMMITS | Catalog commits use “community catalog from <snapshot SHA256>”, identifying the exact snapshot JSON used, not an upstream repository commit. Checkpoints do not create commits. |
| INC_07 | PERMISSIONS | Busy checks need actions:read; validators retain contents:read. Only independent publication and proof-persistence jobs have contents:write. No plugin process runs in either. |

The API summary counts successful REST response bodies, not total wire traffic, Git packs, cache/artifact transfers, or protocol headers. Installation proofs separately report packed Git bytes, tree bytes and elapsed milliseconds. Budget alerts: >300 intake calls/run, >800/hour including overhead, pending daily reconciliation at the next UTC day, or search saturation. Public repositories on standard GitHub-hosted runners still have free compute; larger runners and private usage change the billing model. See https://docs.github.com/en/billing/concepts/product-billing/github-actions.

## Known failure mode: dispatched runs that never plan (observed 2026-12-05/06)

**Symptom.** A `workflow_dispatch` run is created and stays `queued` forever. It has **zero jobs**, and its run name is never resolved (it shows the workflow name, not `Intake <validation_id>` / `Catalog <validation_id>`). `gh run cancel` answers "Cannot cancel a workflow run that is completed". `POST /actions/runs/{id}/force-cancel` answers 409 "Cannot cancel a workflow run that has not been queued yet". The run never starts, writes nothing and holds no artifacts.

**Observed runs (still queued at 2026-12-06T02:57Z).**

| ID | REPOSITORY | RUN | REF | CREATED (UTC) |
|---|---|---|---|---|
| F01 | unity-community-plugins (`catalog.yml`) | 47545881229 | main | 2026-12-05T17:06:33Z |
| F02 | unity-community-plugins (`catalog.yml`) | 47595605083 | main | 2026-12-06T01:56:10Z |
| F03 | unity-community-mirror (`mirror.yml`) | 47536995643 | review/intake-complete | 2026-12-05T15:34:35Z |
| F04 | unity-community-mirror (`mirror.yml`) | 47537186068 | review/intake-complete | 2026-12-05T15:36:30Z |
| F05 | unity-community-mirror (`mirror.yml`) | 47543858518 | review/incremental-verification | 2026-12-05T16:45:33Z |
| F06 | unity-community-mirror (`mirror.yml`) | 47569365523 | fix/pr67-fixed-width-vendor | 2026-12-05T21:07:35Z |
| F07 | unity-community-mirror (`mirror.yml`) | 47586740689 | fix/pr70-legal-scope-review | 2026-12-06T00:15:05Z |
| F08 | unity-community-mirror (`mirror.yml`) | 47587014254 | fix/pr70-legal-scope-review | 2026-12-06T00:18:06Z |

Counts: 2 in `unity-community-plugins`, 6 in `unity-community-mirror`. F02 was dispatched with the workflow **enabled** and left enabled for an hour. It never started, and no scheduled run fired at 02:23 or 02:53 UTC during that hour. Some of the others were dispatched shortly before the workflow was disabled again. That is not a sufficient explanation: F02 froze while enabled, and the same enable-then-dispatch sequence passed 30 minutes earlier on a branch (run 47593066928).

**Ruled out.**
- *Concurrency.* Neither workflow has workflow-level `concurrency`. `catalog.yml` only has job-level groups (`community-catalog-writes` for publish/persist, `community-verification-<shard>` for verification); `mirror.yml` has none. A run with zero jobs never enters a job-level group.
- *A frozen run blocking later runs on the same ref.* F01 (main, 17:06:33Z) did not block main run 47546240868 (17:10:10Z), which completed successfully. Likewise, mirror main run 47545876235 (17:06:30Z) succeeded while other refs had frozen runs.

**Cause: not identified.** The repository configuration does not explain it. Do not delete frozen runs as a remedy: there is no evidence that they affect later runs.

**Detection.** A run of these workflows with no job **10 minutes** after creation is frozen (`gh api repos/<owner>/<repo>/actions/runs/<id>/jobs --jq .total_count` returns 0, `status` is `queued`). Generation and validation jobs have 5–20 minute timeouts, so a healthy run has jobs within a minute. Do not treat a frozen dispatch as a pass or as a failure of the code under test: dispatch a new run and record both ids.

**When the robots are turned on.** Enabling a workflow is not enough. For **each** workflow (`mirror.yml` here, `catalog.yml` in unity-community-plugins), confirm that the **first scheduled run actually starts (has jobs) and completes**. Until it does, the robots are **not** on: a schedule that only creates frozen runs silently stops intake, the catalog and revocation publishing. If the first scheduled run freezes, disable the workflow, record the run id here, and escalate to the owner.

## Identities (agnostic scripts)

No script names a product or an organisation. `mirror-identity.json` holds the identities in the rename core's inputs contract (`schemaVersion` 3, `executionMode` `SYNC`) and the bindings (owner, this repository, the catalog repository, the app repository); `scripts/identity.mjs` (the same file as in orbty-ai/unity-plugins) derives the topic, manifest and catalog file names, engine keys, messages, temporary names and the vendor layout from it. With the current identities every derived value equals the earlier literal (`scripts/identity.test.mjs`); the rename core's fictitious sets give coherent names without any current one. The verifier fingerprint covers `scripts/identity.mjs` and `mirror-identity.json`, so changing the identity forces a full installation review, like a vendor change.

## Identity projection

`mirror-identity.json` is validated at load against `mirror-identity.schema.json`. It projects core schemaVersion, executionMode SYNC, originIdentities and destinationIdentity names/roles, plus productIdentity name/stateDirectory. It is not an inputs.schema.json execution document. Domains, decisions, assets, migration, external and execution are outside mirror scope. Unused forms, domainIds and about are excluded. Bindings contain only mirror repository/operational values consumed by scripts. Shared name grammar and role definitions are checked against the core schema by the contract test; APP_CORE_SCHEMA supplies the actual app schema during vendor generation and drift checks.
