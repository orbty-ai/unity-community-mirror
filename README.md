# Unity community source mirror

Converted sources retain their original publisher identities. Catalog publication follows validated, pinned snapshots. This repository does not claim authorship of third-party plugins.

Sources are fetched by immutable pin, without upstream history. Builds run in isolated read-only containers without credentials; dependency acquisition alone may use network, with npm lifecycle scripts disabled. Build commands have no network.

Each release has a content-addressed tag. Publication is atomic and capped at 800 MiB packed Git storage; a failed run retains the previous published snapshot. LICENSE/NOTICE and license fields are retained.
