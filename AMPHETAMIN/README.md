# AMPHETAMIN MCP Edge

**Status:** Live Cloudflare Access-protected MCP Worker. PR #18 is merged and deployed; the active Worker version is `bd9f2f99-4b56-41b7-9e57-73efd98f4800` (100% traffic).

## Live service boundary

- Worker: `symbiotyc-amphetamin-mcp`
- MCP endpoint: existing Access-protected `/mcp` hostname
- Authentication: Cloudflare Access Managed OAuth and `ctx.access.getIdentity()`
- Private compute backend: Service Binding `GROUP` → `symbiotyc-group-control-plane`
- Durable runtime ledger: `RUNTIME_DB` → the existing EU GROUP D1 database
- D1 migration: canonical `GROUP/migrations/0002_runtime_ledger.sql`, merged in GROUP PR #9 and applied to production.

## Runtime integration stage

The three exposed read-only MCP tools execute through:

`MCP request → verified Skill → verified Tool/Invocation → trusted GROUP Service Binding adapter`

The runtime layer includes strict request/schema validation, trusted server-side handlers, tenant-scoped D1 idempotency, append-only metadata-only audit, preflight validation, and unknown-outcome quarantine. A source-level GROUP approval consumer is now integrated into the Tool Runtime; it is gated by `GROUP_APPROVALS_LIVE=true`, requires an operation-bound approval ID, and uses a consume-only principal. The gate remains unset/false in production.

This is a parity adapter implemented in TypeScript for the Cloudflare Worker. The original Python Tool/Skill Runtime remains authoritative in the PLUGINS root and is not imported by this Worker. The deployed adapter exposes the three verified read-only tools; the approval consumer is source-integrated but is not part of the live Worker bundle.

## Tool availability

- `group.health` — enabled through Skill Runtime and Tool Runtime.
- `compute_capabilities` — enabled, read-only.
- `compute_get_job` — enabled, read-only.
- `compute_submit_job` and `compute_cancel_job` — withheld. Approval creation and write Tool/Skill definitions are not yet implemented; the live GROUP approval routes are unavailable.

This staged reduction is intentional: no operation may bypass the runtime boundary merely to preserve a previous MCP tool listing.

## Identity and trust

Cloudflare Access must authenticate the request before the Worker executes. The Worker maps the single owner identity to the configured `symbiotyc/compute` tenant/project. Read-only requests receive only the read scopes required by their Tool; the approval consumer independently constructs a GROUP principal containing only `compute:approvals:consume`. Actor identity is pseudonymized as `access:<SHA-256>`; raw email is not forwarded to GROUP or written to audit.

This is a single-owner, single-project mapping, not general multi-tenant IAM. The Access allow policy must remain restricted to the intended owner. MCP arguments cannot supply tenant, project, actor, or scopes.

## D1 ledger

The production EU D1 database now contains:
- `runtime_idempotency` — tenant-scoped Tool/Skill run claims and replay results;
- `runtime_audit_events` — metadata-only append-only runtime events.

Update/delete triggers protect the audit table. The migration is maintained canonically in the GROUP repository; do not create a competing migration history in this repository.

## Release and deployment

Run from repository root:

```sh
node --test AMPHETAMIN/tests/*.test.mjs
```

Before upgrading the live Worker:
1. pass the full Node test suite;
2. verify D1 ledger integration against the real schema;
3. preserve Access Managed OAuth, exact owner allow policy, `workers_dev=true`, `preview_urls=false`, GROUP Service Binding, and D1 binding;
4. deploy the reviewed bundle;
5. verify the Access-protected MCP initialize/tools/list and a real `group.health` call;
6. confirm the D1 audit row and idempotency row are recorded without secrets or raw email.

Production deployment is complete. Cloudflare read-back confirms the active version, D1 binding, private GROUP binding, owner-only Access policy, OAuth/DCR configuration, `workers.dev=true`, and `previews_enabled=false`. A full authenticated external MCP handshake and production read-only tool invocation remain outstanding; do not claim end-to-end request success until those are observed. The GROUP Worker remains on its pre-approval live version; the approval routes are not active there.


## Source approval verifier — merged, not deployed

[PLUGINS PR #21](https://github.com/SYMBIOTYC/PLUGINS/pull/21) is merged at `8b69c756d6a5e757126b6f0f326ec4f7dde8372d`. The AMPHETAMIN source now contains a fail-closed one-time GROUP approval consumer, wired into Tool Runtime. The three AMPHETAMIN MCP host/edge/contract CI workflows passed on the final PR head.

For `submit_job`, the verifier maps the invocation to GROUP action `job.submit`, while the operation ID is derived from the validated `job_intent.operation_id` field and bound into the exact Tool request hash. For `cancel_job`, the action and operation ID are both fixed to `job.cancel`. The verifier forwards only `compute:approvals:consume` through the private GROUP Service Binding.

The verifier remains disabled unless `GROUP_APPROVALS_LIVE=true`. The live GROUP Worker still runs its pre-approval version, so approval creation and consumption routes are not active in production. No submit/cancel tools are advertised, and no dispatch or production Worker update was performed.


## Cloudflare Access OAuth client callbacks — 2026-11-28

The production Access application has Managed OAuth and Dynamic Client Registration enabled. Its DCR redirect allowlist was incomplete: localhost and loopback clients were allowed, but ChatGPT's HTTPS callback URIs were not listed. The live Access application was updated and read back with these exact allowlist entries:

- `https://chatgpt.com/connector_platform_oauth_redirect` — stable ChatGPT callback.
- `https://chatgpt.com/connector/oauth/*` — callback-ID-specific ChatGPT callback path.

The existing owner-only Access allow policy, 12-hour Access session, Worker deployment, GROUP Service Binding, and D1 binding were preserved. This fixes the callback allowlist gap; it does not by itself prove DCR registration, browser authorization, MCP initialize/tools/list, or a real tool invocation. Those authenticated end-to-end checks remain outstanding.


## GROUP activation deployment events — source integrated, not deployed

The Worker binds Cloudflare version metadata through `CF_VERSION_METADATA`. After Cloudflare Access has authenticated the first request handled by a new Worker version, the Worker schedules one metadata-only deployment event through the private GROUP Service Binding:

- `event_id = deployment:<CF_VERSION_METADATA.id>`
- `event_type = deployment`
- principal kind: `service`
- tenant/project: server-side `COMPUTE_TENANT_ID` and `COMPUTE_PROJECT_ID`
- scope: `compute:activation:write` only
- GROUP assigns the event timestamp and persists the idempotency ledger.

The event is sent with `ctx.waitUntil()`, does not block the MCP response, and is retried on a later authenticated request if GROUP rejects the first attempt. Repeated isolates or requests for the same Worker version reuse the same event ID, so GROUP applies the deployment pulse once. The MCP tool registry remains read-only; no write tool or caller-supplied deployment identifier is exposed.

**Timing boundary:** Cloudflare version metadata is observed on the first authenticated request after a version is deployed, not at the exact deploy instant. A version that receives no authenticated traffic produces no event until traffic arrives. Re-deploying/rolling back to an already-seen version ID is treated as the same version event. A future release pipeline can supply a distinct trusted deployment-run identifier if each rollout attempt, including rollback to an old version, must count separately.

This is source-only until the reviewed PLUGINS change and GROUP PR #26 are accepted and deployed. No production Worker or D1 changes were made.


## Release-run identity for deployment activation events

The deployment producer uses Cloudflare Worker version metadata as a trusted release identity:

- `CF_VERSION_METADATA.id` identifies the uploaded Worker version.
- `CF_VERSION_METADATA.tag` carries the unique release-run ID supplied by the deployment command.
- When a tag is present, GROUP receives `event_id=deployment:<release-run-id>:<version-id>`.
- When the tag is empty (legacy/manual version), the producer falls back to `deployment:<version-id>`.
- A malformed non-empty tag is rejected locally and does not silently fall back to the version ID.
- GROUP's durable event ledger remains the authority for idempotency. Repeated requests for the same tag/version pair replay; a different release-run tag creates a distinct event even if a test/runtime replay presents the same version ID.

### Required release command contract

For every upload that is intended to count as a separate release run, the trusted pipeline must set a unique tag containing both GitHub Actions `run_id` and `run_attempt`, for example:

```sh
npx wrangler deploy --tag "amphetamin-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
```

The tag is intentionally not accepted from MCP request arguments, HTTP headers, or user input. It must be attached at upload/deploy time by the trusted release runner. The GitHub run attempt suffix distinguishes an explicit workflow rerun from the first attempt.

**Rollback policy:** a rollback that must create a new activation pulse must re-upload the restored source/configuration as a new Worker version with a fresh release-run tag. Deploying an existing historical version ID/tag directly preserves its original metadata and is therefore idempotently treated as that original release run. This avoids fabricating a new release identity inside the running Worker.

This repository currently has no automated AMPHETAMIN production deployment workflow. The command above documents the required contract only; it has not been run. No Cloudflare credentials, production settings, or deployment workflow were changed.


## Protected manual release pipeline — source only

The manual workflow is `.github/workflows/amphetamin-release.yml`. It has no push, pull-request, schedule, or tag trigger. It runs its preflight only when dispatched from `main`, requires a full source commit SHA reachable from `origin/main`, and requires the explicit input `confirm_production_deploy=yes` (default `no`).

The preflight job checks out the exact source commit and runs the complete AMPHETAMIN Node test suite before the deployment job enters GitHub Environment `production`. After environment approval, the deployment job re-checks out that same commit and deploys a newly uploaded Worker version with:

```sh
npx --yes wrangler@4.169.0 deploy --tag "amphetamin-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
```

Both `deploy` and `rollback` modes re-upload the selected reviewed source commit. A rollback does not use `wrangler versions deploy`; it creates a fresh Worker version and a fresh release-run identity so the GROUP activation ledger can distinguish the rollback deployment.

**Mandatory repository setup before any dispatch:** configure GitHub Environment `production` with required reviewers and deployment branch restrictions (main only), and add `CLOUDFLARE_API_TOKEN` plus `CLOUDFLARE_ACCOUNT_ID` as environment secrets. The workflow declaration alone does not create reviewer protection. This repository environment configuration and secret presence have not been verified by this PR.

The workflow has not been dispatched. No production deployment, Cloudflare configuration change, secret mutation, or merge was performed.
