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
   the new-data acceptance rules are agreed. The repaired pipeline defaults to
   immutable publishing; `TAS_DASHBOARD_PUBLISH_MODE=legacy` is an explicit
   compatibility setting, not the rollout default. Coordinate the producer and
   consumer settings before resuming scheduled publication.

Keep old releases while open pages can still be using them. Rollback changes the
pointer conditionally to a previously validated complete release; it does not
overwrite dozens of individual files.

Tests: `node --test api/data/releases.test.cjs scripts/test-data-release.cjs`
and `npm run build`.

## Career forecast contract

AFL rating bands require `BandStatus=calibrated` and finite ordered endpoints.
Missing or unsupported band status retains the point and omits the optimistic,
pessimistic and interval overlays. Scenario selection also retains that point.
A single supported horizon is drawn as a vertical interval, rather than an
invisible one-point area. AFLW's existing legacy interval contract is preserved.

The chart labels unsupported horizons uncalibrated and explains that ratings are
conditional on appearing. Salary calculations are unchanged; the deferred
availability adjustment is shown when the payload supplies that status.

Run all contract tests with `node --test api/data/*.test.cjs scripts/test-data-release.cjs scripts/test-career-uncertainty.cjs`.
Deployment and enabling release mode are separate rollout steps; these changes
do not publish a data release. Verify authentication, single-player history,
league filters, omitted bands and an intentionally missing release file in the
deployed preview before promotion.

## Career staging environment

The repair branch deploys to the isolated `careerstage` Azure environment. Its
GitHub workflow runs the release contract tests before deployment and uses the
separate `CAREER_STAGING_DATA_API_KEY` secret. The production build/deployment
steps run only on `main`. Both API deployments explicitly select Node 22.

The staging API uses `DATA_RELEASES_ENABLED=true` and a dedicated private blob
container. It must not use the production `current-release.json` for pointer
rotation or fault-injection checks. Missing release files return a non-cacheable
404 with a short message; they never read the root-level file.

Run the deployed API checks against the complete exact local staging bundle:

```sh
STAGING_BASE_URL=https://your-preview.azurestaticapps.net DATA_API_KEY=... \
  node scripts/check-staging-release.cjs /path/to/complete-bundle RELEASE_ID \
  /path/to/api-checks.json OPTIONAL_FAULT_RELEASE_ID
```

The optional fault release contains only a synthetic combined league payload and
intentionally lacks the career file. Real browser tests additionally verify that
a page stays pinned while the staging pointer changes, a reload selects the new
release, player history and league views work, and unsupported forecast bands
stay absent across outlook selections. An API key embedded in the frontend is the
existing application contract; these checks do not certify private end-user
access control.
