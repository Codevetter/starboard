# Scheduled Jobs

GitHub Actions scheduled workflows. Schedules are defined in
`.github/workflows/*.yml` — that is the executable source of truth; this page
annotates intent, inputs, and dependencies.

## seed-popular (`.github/workflows/seed-popular.yml`)

- **Schedule:** Sundays at 03:17 UTC and manual `workflow_dispatch`. The
  non-top-of-hour minute reduces GitHub Actions scheduling contention.
- **Inputs:** `daily_limit` (embedding limit, default 1000),
  `tool_enrich_limit` (default 250), and `max_additions` (default 100).
- **Concurrency:** shared group `starboard-embedding`, `cancel-in-progress:
  false`, so seed and standalone backfill cannot duplicate embedding work.
- **Timeout:** 60 minutes.
- **Steps:**
  1. Require `STARBOARD_OPERATOR_TOKEN` before remote work, then
     `pnpm db:migrate:remote` (approval-gated D1 migrations).
  2. `pnpm db:seed-popular` (`scripts/seed-popular.ts`) — completely enumerate
     GitHub Search repos ≥ `MIN_STARS_FLOOR=5000` through non-overlapping
     creation-date partitions that each fit one response; compare the resulting
     IDs with one `SELECT id, stargazers_count FROM repos`; fetch details and
     insert only IDs absent from D1; refresh `stargazers_count`,
     `repo_updated_at`, and `fetched_at` on stored rows still in the source set
     from the search metadata already in hand. Uses `${{ github.token }}`
     deliberately so a stale PAT cannot break reconciliation.
  3. Authenticated Worker operator request — Workers AI embeddings → Vectorize
     binding, with drift hashes written through the D1 binding.
  4. `pnpm db:enrich-tools` (`scripts/enrich-tools.ts`) — SBOM/tree/manifest
     tool detection → `repo_tools`. `TOOL_MIN_STARS=10000`,
     `TOOL_ENRICH_HARD_LIMIT=750`. Enrichment runs after any successful
     catalog seed, including when the embedding step fails. The workflow
     still records and alerts on the embedding failure.
- **Credentials:** scoped D1 `CLOUDFLARE_API_TOKEN`, non-secret
  account/database variables, and dedicated `STARBOARD_OPERATOR_TOKEN` as the
  Worker operator bearer. GitHub does not receive Vectorize API access.
- **Completeness controls:** any `incomplete_results`, duplicate identity,
  truncated date partition, source-count drift, or unique-ID mismatch fails the
  run before D1 writes. Root source counts are checked before and after the walk.
- **D1 budget controls:** the job reads all stored IDs once (currently roughly
  15,000 rows, about 0.3% of Cloudflare's 5 million free daily row-read
  allowance), then applies `SEED_MAX_ADDITIONS` before detail fetches or writes.
  The scheduled default is 100 additions against the 100,000 free daily
  row-write allowance, and code rejects manual values above 100 before GitHub or
  D1 access. Stored rows still in the source set are refreshed in place (star
  count, `repo_updated_at`, `fetched_at`) with a snapshot recorded only when the
  count moved — 1–2 statements per catalog row once a week, inside the
  daily write allowance — while stored-only rows are not deleted and new rows
  are inserted in batches of 50. The existing embedding and tool
  enrichment steps remain bounded at 1,000 and 250 repositories respectively;
  because unchanged hashes are skipped, a normal weekly run processes only new
  or independently changed rows. See Cloudflare's
  [current D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).
- **GitHub budget controls:** Search requests are sequential and paced at 2.1
  seconds, below the authenticated 30 requests/minute Search bucket. Complete
  enumeration is expected to use roughly 250 requests, below the workflow
  token's 1,000 requests/hour per-repository allowance.

- **Embedding admission:** the operator route reserves each batch in Free AI's existing shared budget before inference, then consumes a request-local admission once at the raw 768-dimensional write. Concurrent jobs and retries charge both queried corpus growth and storage conservatively; ambiguous writes never refund capacity or checkpoint D1. October's reviewed headroom is bounded, and unverified future months fail closed. Public generation and direct REST backfill remain blocked. See Free AI's [cost guardrails](https://github.com/sass-maker/free-ai/blob/main/docs/operations/cloudflare-cost-guardrails.md) for the pricing bound and account-writer limitation.

- **Failure visibility:** a follow-on `alert` job runs after every *scheduled*
  seed and keeps exactly one open tracking issue labelled
  `scheduled-job-failure`. A failed run opens that issue (or comments on the
  existing one) with a link to the failing run; the next successful scheduled
  run closes it. Manual `workflow_dispatch` runs are skipped because an operator
  is already watching, and cancelled or skipped runs neither open nor close the
  issue. The `alert` job holds the only `issues: write` grant in the workflow;
  `seed` itself stays `contents: read`.

## embed-pending (`.github/workflows/embed-pending.yml`)

- **Schedule:** `workflow_dispatch` only (manual).
- **Inputs:** `embed_limit` (default 3000).
- **Concurrency:** shared group `starboard-embedding`, `cancel-in-progress:
  false`.
- **Timeout:** 30 minutes.
- **Steps:** require `STARBOARD_OPERATOR_TOKEN` → `pnpm db:migrate:remote` → authenticated Worker operator request
  (backfill through native Workers AI, Vectorize, and D1 bindings).
- **Credentials:** scoped D1 migration token + dedicated `STARBOARD_OPERATOR_TOKEN` as
  the Worker operator bearer. GitHub does not receive Vectorize API access.

## Current recovery gate

The 2026-09-06 scheduled [run](https://github.com/Codevetter/starboard/actions/runs/34020569401)
completed migrations and repository seeding, then received HTTP 401 at the
embedding step; tool enrichment was skipped. The workflow sent the AI gateway
key while the route required the dedicated operator token. Source now uses the
correct credential contract and fails before remote work when it is missing.

See [operator credential recovery](env.md#operator-credential-recovery-gate)
for the separate provisioning requirement. Keep
[#107](https://github.com/Codevetter/starboard/issues/107) open until a successful
scheduled run records embedding, enrichment and bounded freshness evidence.
Do not rerun migrations or production jobs merely to validate the source fix.

## Cloudflare Workers scheduled triggers

**None configured.** `wrangler.jsonc` has no `[[triggers]] crons` entry. All
scheduling is via GitHub Actions.

## Knowledge pipeline cutover

The full migration remains gated. See the [migration runbook](runbooks/knowledge-pipeline-migration.md) for bounded imports, reconciliation, capacity, and rollback. Existing schedules have not been changed.
