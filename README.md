# PLUGINS

Shared contracts and runtime core for SYMBIOTYC plugin, Tool and Skill invocation routing.

## Contracts

- [Plugin Event Contract v1](docs/plugin-event-contract-v1.md)
- [Plugin Event JSON Schema](contracts/plugin-event-v1.schema.json)
- [Tool Invocation Runtime v1](docs/tool-invocation-runtime-v1.md)
- [Tool Invocation Request JSON Schema](contracts/tool-invocation-request-v1.schema.json)
- [Skill Runtime v1](docs/skill-runtime-v1.md)
- [Skill Run Request JSON Schema](contracts/skill-run-request-v1.schema.json)

## AMPHETAMIN host status

The [`AMPHETAMIN/`](AMPHETAMIN/) directory now contains the source for the live Access-protected Cloudflare MCP Worker `symbiotyc-amphetamin-mcp`. PR #18 is merged and deployed. The current Worker exposes three read-only tools—`group.health`, `compute_capabilities`, and `compute_get_job`—through the TypeScript Skill Runtime → Tool Runtime adapter, D1 idempotency/audit, and private GROUP Service Binding. The GROUP approval service is merged in source and its D1 migration is applied to production, but the live GROUP Worker upgrade was blocked by Cloudflare security. The AMPHETAMIN approval consumer is now merged in PLUGINS PR #21 (`8b69c756d6a5e757126b6f0f326ec4f7dde8372d`) and all three host/edge/contract CI workflows passed. It remains gated by `GROUP_APPROVALS_LIVE` and is not deployed. Approval creation is not yet exposed, and submit/cancel tools remain unadvertised. See the [AMPHETAMIN deployment and source audit](docs/amphetamin-host-source-audit.md).

## RemoteView / BrowserAct / WebMCP adapter contracts

- [Integration architecture and trust boundaries](docs/remoteview-browseract-webmcp-integration-v1.md)
- [Tool Registry v1 schema](contracts/tool-registry-v1.schema.json)
- [Contract-only adapter registry](registry/remoteview-browseract-webmcp-v1.json)
- [Registry lifecycle tests](tests/test_remoteview_browseract_webmcp_registry.py)
- [Adapter interface definitions](runtime/adapter_contracts.py)
- [Adapter interface contract tests](tests/test_adapter_contracts.py)
- [Verified adapter handler binding tests](tests/test_adapter_binding.py)

The RemoteView, BrowserAct, WebMCP, and optional NVIDIA vision entries are deliberately `contract_only` at both tool and invocation level. The existing Tool Runtime accepts only `verified` entries, so these records are non-callable metadata until adapters, policy checks, deployment evidence, and explicit verification are completed. The NVIDIA entry is an optional compute capability, not a dependency of browser or device automation.

## Runtime core

- [In-process typed Tool invocation runtime](runtime/tool_runtime.py)
- [Sequential Skill orchestration runtime](runtime/skill_runtime.py)
- [Tool runtime tests](tests/test_tool_runtime.py)
- [Skill runtime tests](tests/test_skill_runtime.py)

## Private backend access

- [Read-only preflight setup](docs/private-backend-read-preflight.md)

## Operational boundary

The Python Tool and Skill runtimes remain in-process reference cores. The live Cloudflare Worker uses a tested TypeScript parity adapter for the three read-only operations (`group.health`, `compute_capabilities`, and `compute_get_job`); it does not import Python code. The host authenticates through Cloudflare Access, derives tenant/actor/scopes server-side, and uses the shared GROUP D1 runtime ledger for idempotency and metadata-only audit. Compute writes and cancellation remain withheld pending live GROUP approval routes, approval creation, dispatcher readiness, and end-to-end parity. Skill definitions are trusted server-side mappings; they cannot widen Tool scopes or execute arbitrary catalog text. All current awesome-selfhosted candidates remain discovery-only; no production dispatch is enabled.

## SYMBIOTYC Cloud — Documentation & Integration

### Canonical Documentation
- [Public API Wiki](https://github.com/SYMBIOTYC/CLOUD)
- [Public Site](https://symbiotyc.github.io/CLOUD/) — target URL; live publication not verified — target URL; live publication not verified

### Component Documentation
- Sector: Plugin Workflow Hub / Runtime
- [Canonical sector documentation] (private Cloud Wiki; access-controlled)
- Component repository: https://github.com/SYMBIOTYC/PLUGINS

### Ownership
- Platform architecture: private Cloud Wiki
- Public API contracts and catalogs: SYMBIOTYC/CLOUD
- Component implementation: this repository
- Cross-project inventory and relationships: SYMBIOTYC/Ecosystem-Registry
