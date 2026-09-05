# Versioned Dashboard Data

This change is compatible with existing root-level blobs by default.
`DATA_RELEASES_ENABLED` is off unless explicitly set to `true` in the Static Web
App's production environment variables. No storage credentials or filenames
change.

When enabled, `/api/data?file=__release__` returns the active release ID from
`data/current-release.json`. Every browser data loader shares one promise and
includes that ID in subsequent requests. Files are read from
`data/releases/<id>/<existing filename>`.

The page keeps its release until reload. A missing file never falls back to the
old root data. The league-trends split-file fallback stays inside the same release.
Unpinned requests receive a reload error in release mode instead of mixing data.

Rollout order:

1. Deploy this reader with release mode disabled.
2. Stage a complete release with the pipeline's release publisher.
3. Validate it against the exact baseline and promote `current-release.json`.
4. Enable `DATA_RELEASES_ENABLED=true` and reload the dashboard.
5. Enable automated release publishing only after full pipeline validation and
   the new-data acceptance rules are agreed. The pipeline's root-file uploader
   remains the default until that final rollout step.

Keep old releases while open pages can still be using them. Rollback changes the
pointer conditionally to a previously validated complete release; it does not
overwrite dozens of individual files.

Tests: `node --test api/data/releases.test.cjs scripts/test-data-release.cjs`
and `npm run build`.
