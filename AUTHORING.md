# Publish a Unity community plugin

1. Keep the plugin in your own public GitHub repository. The repository owner is the publisher.
2. Commit `unity-plugin.json` at the root, with manifest version 2, `engines.weunity`, `license`, and a `LICENSE` file. Commit all runtime/build output; the robot never installs dependencies or runs author code. Orca manifests are rejected, never converted.
3. Follow Unity's listing policy: free to install/use, no paywalls or license keys, no impersonation, malware, hidden/obfuscated code, analytics or tracking, or explicit names/artwork. Bundles must include their source. Connections to the user's own paid service account are allowed.
4. Add the **`weunity-plugin`** GitHub topic. `unity-plugin` is NOT accepted: it belongs to the crowded Unity game-engine namespace.
5. Commit the manifest version and push a matching `vX.Y.Z` tag, for example `v1.0.0`. Never move a published tag; publish a new version instead.
6. Read [status.json](https://github.com/orbty-ai/unity-community-plugins/blob/main/status.json) for acceptance or the rejection reason. Rejected releases can be corrected before acceptance; accepted versions are immutable.

The scheduled robot discovers repositories by topic, validates the manifest and committed files with Unity's actual parser and installer, and freezes exact bytes under mirror tags `owner/repo/version`. Limits: 5 MiB per file, 50 MiB total, 2,000 installed entries (Unity contract), with a preliminary API-tree budget of 10,000 entries; no symlinks/submodules. No human approval queue. Checks are automatic, not a security certification: static signals cannot establish every semantic policy condition (malware intent, tracking through unknown endpoints, payment logic, impersonation, or image content). Reports and revocation remain necessary.

IDs beginning with the reserved official identity are rejected by the community catalog, including `orbty-ai.*`; our own plugins belong in the official catalog. The catalog displays at most the newest 32 releases per plugin, as required by Unity; older mirror tags and release locks remain permanent. Numeric repository and owner IDs are recorded. Rename/transfer is held; a maintainer confirms the exact numeric IDs and new repository in `identity-confirmations.json` in the mirror. Deleted/recreated repository IDs cannot take over history.

The catalog and mirror preserve public append-only records: names and numeric IDs, accepted version/commit/hash locks, rejection reasons, and frozen source bytes remain after a repository is deleted or opts out. Removing the topic delists on the next successful discovery, without deleting history.

## Maintainers

- Delist: add the qualified plugin ID to the catalog's `delisted.json`, then dispatch `catalog.yml`. One file edit; locks remain.
- Revoke installed copies as well: add `{ "pluginKey": "owner.id", "reason": "Reason" }` to catalog `kill-list.json.plugins`, update its `generatedAt` ISO timestamp, and dispatch `catalog.yml`. The catalog applies it even if the mirror is unavailable. The app consumes that kill-list independently.
- Confirm rename/transfer: edit mirror `identity-confirmations.json` with `"owner.id": { "repoId": 123, "ownerId": 456, "repository": "owner/repo" }`; never change locks or mirror tags. A publisher change can create a new identity only after confirmation of the old binding.
- Contract updates: regenerate `vendor/contracts.cjs` using the official engine's vendor script against a reviewed Unity checkout; compare every source hash in `vendor/sources.json` to that checkout. The public robot cannot read the private app repository.
- No credentials beyond each repository's own GITHUB_TOKEN. The catalog reads the public mirror; neither job pushes to the other repository. Publication uses a fresh runner that only imports a Git bundle and pushes it; it never checks out author trees.

Report abuse through the catalog's report-plugin issue template; sensitive vulnerabilities through its private security advisories.

## Intake resource budgets
Each repository may propose at most 32 previously unseen versions per scan, totaling at most 50 MiB of tree bytes. Larger batches require maintainer review and are rejected with a status reason. Each tree has at most 2,000 files. New-release processing stops requesting API data after a two-minute repository budget; an in-flight API request is also bounded by the global deadline. Git subprocesses have a maximum ten-second timeout and check the repository deadline. These limits do not certify code safety.

### Global admission ceilings
Each run examines up to 100 repositories in numeric-owner round-robin order, rotating the owner cursor between successful scans. At most 64 new-release attempts, 100 MiB of API response bytes, and ten minutes of API wall time are allowed. Per-repository temporary trees and installation profiles are deleted in finally blocks. New content is refused near a 1 GiB Git object-store ceiling, preserving historical tags and independent catalog revocation. The 100 MiB run growth ceiling applies to raw blobs (Git storage overhead is additional). Discovery is checkpointed by creation-time ranges: at most 80 range queries and fewer than 5,000 collected repositories per run. Pending repositories are stored compactly and drained before continuing the range cursor. Numeric owners and repositories rotate, so a single owner with many repositories cannot monopolize admission. A saturated one-second GitHub search shard is held with a status reason; other shards continue. This is bounded fairness, not Sybil resistance against unlimited independent GitHub identities. Workflow hard timeout remains 20 minutes.

The application must include the community revocation consumer from Unity PR 56 before this intake is enabled. Older application builds only fetch the official kill list. Enabling the disabled schedules is the final operation after approval; passing a dry run does not authorize enabling them.

Publisher names within one edit of the punctuation-normalized official owner are held for maintainer review. This conservative heuristic can reject legitimate similar names; it does not detect arbitrary impersonation of other publishers.
