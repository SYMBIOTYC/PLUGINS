# RemoteView + BrowserAct + WebMCP Integration Contract v1

**Status:** Architecture proposal; not deployed and not callable through the current SYMBIOTYC runtime.  
**Scope:** Establish the integration boundary between device control, browser automation, page-exposed WebMCP tools, and optional NVIDIA-accelerated workloads.  
**Canonical runtime:** This proposal builds on the existing Tool Invocation Runtime v1 and Skill Runtime v1 in this repository.

## 1. Executive decision

Keep four capabilities separate and compose them through the existing verified Tool Runtime:

1. **RemoteView control plane** owns device enrollment, agent connectivity, device health, command leases, command delivery, cancellation, and signed execution receipts.
2. **BrowserAct executor** owns browser sessions and browser-level operations: navigation, DOM inspection, screenshots, form interaction, and bounded network diagnostics. It is an executor, not an authority source.
3. **WebMCP page bridge** discovers and invokes tools that a specific HTTPS page registers on `document.modelContext`. It is a page-scoped capability interface, not an MCP server transport and not a substitute for RemoteView.
4. **NVIDIA capability adapters** are optional, separately verified compute/vision workers. They are not a prerequisite for RemoteView or BrowserAct and must not be installed merely because an agent workflow exists.

The host agent orchestrates these capabilities as typed Tool invocations or reviewed Skills. No capability may bypass the Tool Runtime's principal, scope, approval, idempotency, and audit checks.

## 2. Component boundaries

| Component | Owns | Must not own |
|---|---|---|
| RemoteView agent | Device identity, outbound control channel, local policy enforcement, command execution boundary, receipts | Browser DOM semantics, page-provided instructions, global credentials |
| RemoteView control plane | Enrollment, connection state, leases, routing, revocation, command state | Arbitrary shell execution or caller-supplied device identity |
| BrowserAct adapter | Browser session lifecycle, page interaction, DOM/screenshot/network evidence | Device enrollment, credential extraction, unrestricted navigation |
| WebMCP bridge | Per-tab tool discovery, schema validation, invocation, page-origin binding | Cross-tab global authority, server-side MCP transport, authorization escalation |
| NVIDIA adapter | GPU/vision/inference capability reporting and bounded jobs | Device control, browser credentials, implicit installation or production dispatch |
| SYMBIOTYC Tool Runtime | Authentication-derived principal, scopes, approvals, idempotency, handler registry, audit | Dynamic handler resolution from untrusted catalog or page content |

## 3. Required execution path

```text
Agent / reviewed Skill
        |
        v
Authenticated SYMBIOTYC host
        |
        v
Tool Invocation Runtime
  - strict request validation
  - principal + scope checks
  - approval / idempotency / audit
        |
        +--------------------+
        |                    |
        v                    v
RemoteView adapter      BrowserAct adapter
        |                    |
        v                    v
Device agent            Browser session
                             |
                             v
                       WebMCP bridge
                             |
                             v
                       document.modelContext
                             |
                             v
                       page-owned tools

Optional NVIDIA worker is invoked only through a separately registered,
verified compute/vision Tool with its own scopes and quotas.
```

The browser adapter may be reached through an enrolled RemoteView device, but it must remain a distinct logical adapter. A browser session identifier is not a device identity, and a page origin is not an authorization principal.

## 4. RemoteView command contract

Every command must be bound server-side to:

- authenticated tenant and actor;
- enrolled device ID and current device-key version;
- registered command ID and operation ID;
- allowlisted command type;
- command lease ID, expiry, and monotonic sequence;
- canonical request hash and stable idempotency key;
- declared side-effect class and required scopes.

The caller may supply typed operation input and an opaque approval ID only. It must not supply tenant, actor, scopes, device credentials, endpoint URLs, shell fragments, or approval claims.

The machine-readable delivery envelope is `contracts/remoteview-command-v1.schema.json`. Its strict top-level allowlist requires a command UUID, enrolled device ID, namespaced operation ID, lease ID, positive sequence, idempotency key, SHA-256 request digest, issue/expiry timestamps, typed input object, and signed-envelope material. Unknown top-level properties are rejected. Operation-specific input schemas and the device/tenant authorization checks remain server-side registry responsibilities.

The JSON Schema checks structure and encoding only; it does **not** verify the cryptographic signature, compare expiry with the current clock, prove that expiry follows issue time, validate the lease against the control plane, or enforce monotonic sequence state. The receiving agent/control plane must perform those checks before execution, bind the signature to a canonical serialization and the enrolled device-key version, and reject expired, revoked, replayed, or out-of-order commands. A schema-valid envelope is not proof of authorization.

### Device connection

Prefer a device-initiated outbound mutually authenticated channel. Do not require an inbound listener on a consumer device. Enrollment must use a one-time, short-lived claim; rotate device credentials after enrollment and support immediate revocation.

For mobile UI control, the pinned Agent Device skill is a possible provider adapter: it supports Android app navigation, accessibility snapshots, taps, typing, scrolling, and evidence capture. It is not a RemoteView transport or control plane, and its CLI/device bridge is not present in this runtime. Keep it behind a separately registered adapter; do not treat skill availability as proof that a phone is paired or reachable.

### Command lifecycle

`queued -> leased -> running -> succeeded | failed | unknown | cancelled | expired`

- A lease is short-lived and bound to one device and command.
- Sequence numbers prevent stale or replayed command delivery.
- Duplicate delivery returns the recorded state; it must not execute twice.
- A lost connection during a state-changing command produces `unknown`, not `failed`.
- Unknown outcomes are quarantined until reconciliation; retries are blocked.
- Cancellation is best-effort and must report whether the command was stopped before or after its side effect.
- Receipts include command ID, request hash, device identity/version, start/end times, outcome, and evidence hashes. Do not put secrets or raw private artifacts in receipts.

## 5. BrowserAct adapter contract

BrowserAct is the browser execution engine behind a trusted adapter. It is not allowed to turn arbitrary page text into instructions.

Initial operation set:

| Operation | Class | Default |
|---|---|---|
| `browser.session.status` | read | Allowed after scope check |
| `browser.page.inspect` | read | Allowlisted origin and bounded output |
| `browser.page.screenshot` | read | Redact sensitive regions where possible |
| `browser.page.navigate` | write | Require destination allowlist; no page-derived URL auto-follow |
| `browser.element.click` | write | Require an explicit target and policy check |
| `browser.form.fill` | write | Never read or fill password/secret fields by default |
| `browser.network.summary` | read | Metadata only; redact headers, cookies, tokens, and bodies |
| `browser.session.close` | write | Require session ownership |

Security invariants:

- Never read cookies, localStorage, sessionStorage, password managers, or authentication tokens through page JavaScript.
- Never copy credentials, authorization headers, private page bodies, or private files into logs, model context, or public artifacts.
- Treat DOM, screenshots, console output, network data, and page text as untrusted input.
- Do not navigate to URLs extracted from untrusted page content without a separately authorized navigation decision.
- Apply origin allowlists, TLS verification, request/response size limits, deadlines, rate limits, and per-session isolation.
- Browser automation must not silently perform purchases, send messages, publish content, delete data, or change account/security settings. Those actions require the Tool Runtime's consequential-operation approval path.

The machine-readable adapter envelope is `contracts/browseract-operation-v1.schema.json`. It allows only the reviewed BrowserAct operation IDs and opaque session/idempotency handles; it rejects caller-supplied identity, scopes, cookies, authorization values, shell commands, and arbitrary JavaScript. The `input` object is validated again against the operation-specific schema registered in the trusted Tool Runtime. Navigation destinations must be checked against the session's origin policy by the adapter; a schema-valid URL is not authorization.

The official BrowserAct skill requires the agent to load its matching CLI-provided `core` workflow before issuing browser commands. First-time CLI installation and browser creation are separate gates; do not bypass them or start a browser as an installation smoke test. The current host has no installed CLI or browser session, and the earlier install attempt failed during external Python bootstrap.

## 6. WebMCP page bridge

WebMCP exposes page-owned tools in the browser document. It is not the backend MCP transport.

### Discovery and compatibility

- Use `document.modelContext` as the current API entry point.
- Feature-detect the API; do not assume it exists in every browser or tab.
- Treat WebMCP as experimental / origin-trial functionality where the browser requires opt-in. A missing API must produce `WEBMCP_UNAVAILABLE`, not a fabricated tool list.
- Bind every discovered tool to the exact tab ID, document lifecycle, HTTPS origin, and discovery timestamp.
- Re-discover after navigation, reload, origin change, or document replacement.
- Never use the deprecated `navigator.modelContext` as the primary API.
- The bridge may use `getTools()` and `executeTool()` only when supported by the browser implementation. Do not assume a page has tools merely because it supports WebMCP.

### Registration and invocation

Page authors register tools through `document.modelContext.registerTool()`. The current API is evolving; registration is asynchronous in newer Chromium versions. A producer should provide explicit `inputSchema` and, where supported, `outputSchema`. The bridge validates inputs and outputs independently; schema declarations are not authorization.

Every invocation is bound to:
- the current tab and document generation;
- the exact HTTPS origin;
- the discovered tool name and schema fingerprint;
- validated input hash;
- the host principal, scopes, and operation policy.

Page-provided tool descriptions and results are untrusted data. They cannot grant scopes, approve consequential actions, or select a server-side handler. The host maps only reviewed, allowlisted page tools to registered adapter operations.

### Failure semantics

Return structured outcomes such as `WEBMCP_UNAVAILABLE`, `TOOL_NOT_FOUND`, `SCHEMA_INVALID`, `DOCUMENT_CHANGED`, `ORIGIN_NOT_ALLOWED`, `EXECUTION_FAILED`, and `OUTCOME_UNKNOWN`. A page navigation between discovery and execution must invalidate the stale tool binding.

The host-side discovery record is `contracts/webmcp-binding-v1.schema.json`; the invocation envelope is `contracts/webmcp-invocation-v1.schema.json`. The binding record captures the opaque binding ID, tab ID, document generation, HTTPS origin, tool name, input-schema fingerprint, and discovery/expiry timestamps. It contains no page instructions or authority claims. The invocation accepts only an opaque binding ID, a tool name, an idempotency key, typed input, and an optional opaque approval reference. Origin, tab ID, document generation, schema fingerprint, and principal/scopes are resolved from trusted host-side binding state; the caller cannot override them. The binding ID must be invalidated when the tab navigates, reloads, changes origin, or replaces its document.

## 7. NVIDIA skills and GPU execution

NVIDIA is an optional capability lane, not a core dependency.

Potential lanes, subject to actual hardware and task fit:
- TAO / Vision AI for trained or fine-tuned visual recognition workflows;
- DeepStream for multi-stream video analytics;
- TensorRT for optimized inference on supported NVIDIA GPUs;
- Jetson / JetPack skills for edge-device setup;
- CUDA host setup only when an actual NVIDIA GPU host is selected.

The pinned NVIDIA DeepStream evaluation/fine-tuning skill is specifically for object detection, not general browser automation or non-vision workloads. Its documented path requires a supported Linux/WSL2 host with an NVIDIA GPU, Docker GPU access, a TAO Skill Bank dependency, and a passing preflight. No such GPU host is currently established, so this skill remains a discovered candidate rather than an installed or executable dependency.

The NVIDIA skill catalog explicitly requires user approval before installing or modifying skills. Therefore discovery may be autonomous, but installation, driver changes, CUDA changes, container toolkit changes, and GPU host reconfiguration require explicit approval.

A GPU worker must advertise hardware/runtime capabilities, supported model or pipeline versions, resource limits, and health. It must not be selected unless the requested job matches the declared capability and policy. CPU fallback must remain possible where supported.

## 8. Mapping into the existing SYMBIOTYC runtime

Register each adapter operation in the trusted server-side Tool registry. Suggested namespaces:

- `remoteview.device.status`
- `remoteview.device.enroll`
- `remoteview.command.submit`
- `remoteview.command.status`
- `remoteview.command.cancel`
- `browser.session.status`
- `browser.page.inspect`
- `browser.page.screenshot`
- `browser.page.navigate`
- `webmcp.tools.discover`
- `webmcp.tool.invoke`
- `nvidia.capabilities.list`
- `nvidia.job.submit`
- `nvidia.job.status`

These names are proposed identifiers, not registered or callable tools. Each must have a strict JSON Schema, declared side-effect class, required scopes, handler implementation, tests, and a pinned adapter/deployment version before its lifecycle state can become `verified`.

Use the existing Tool Runtime rules:
- caller input cannot provide tenant, actor, scopes, handler URL, credentials, or approval claims;
- only trusted registry handlers are callable;
- state-changing operations require approval bound to the canonical request hash;
- idempotency is atomically claimed and scoped to the tenant;
- unknown outcomes are quarantined pending reconciliation;
- audit records contain metadata and hashes, not secrets or raw artifacts.

## 9. Verification plan

### Unit and contract tests

- reject unknown request fields and caller-supplied identity/scope fields;
- reject an unregistered device, revoked device key, expired lease, stale sequence, and wrong tenant;
- prove duplicate command delivery executes at most once;
- prove a timeout after a possible side effect becomes `unknown`;
- reject BrowserAct navigation outside the origin allowlist;
- ensure network summaries redact credentials and sensitive headers;
- ensure DOM/page instructions cannot cause tool escalation;
- invalidate WebMCP tools after navigation or document replacement;
- reject malformed input and output schemas;
- reject cross-origin tool execution without explicit policy;
- ensure NVIDIA jobs cannot run without a verified worker, declared capability, quota, and required approval.

### Integration and end-to-end gates

1. Enroll a test device and verify credential rotation and revocation.
2. Submit a read-only RemoteView command and verify its signed receipt.
3. Execute a BrowserAct inspect/screenshot operation on an allowlisted HTTPS test page.
4. Discover and invoke a harmless WebMCP test tool in a supported Chromium build; verify the exact origin/tab binding.
5. Navigate/reload and prove stale WebMCP tool handles are rejected.
6. Simulate disconnects, retries, cancellation, and unknown outcomes.
7. Verify metadata-only audit, tenant isolation, quotas, and output redaction.
8. Run the full repository test suite and attach immutable CI evidence.

### Release gates

No production activation until all of the following exist:
- a real RemoteView agent and control-plane endpoint;
- a verified BrowserAct installation and runtime adapter;
- a supported Chromium/WebMCP test environment;
- durable idempotency and audit storage;
- authenticated device enrollment, key rotation, and revocation;
- per-operation schemas, scopes, approvals, and allowlists;
- passing unit, contract, integration, and E2E tests;
- an operator runbook and rollback/revocation procedure.

## 10. Current verified state and blockers

As of this proposal:

- The SYMBIOTYC Tool and Skill Runtime v1 reference cores exist, with explicit trust, approval, idempotency, and audit boundaries.
- Strict RemoteView and BrowserAct request envelopes plus WebMCP binding and invocation envelopes are defined by four JSON Schemas. Four positive/negative test modules are wired into the repository's existing unittest discovery workflow; isolated local verification has passed (38 tests), while GitHub Actions evidence is still pending.
- No RemoteView-specific repository or callable RemoteView connector was identified in the current connected tool inventory.
- The BrowserAct CLI is not installed in the current execution environment. `uv` is present, but a previous Python 3.12 bootstrap attempt failed at external download/DNS; no browser session was created.
- The current NVIDIA catalog was checked. No GPU host or NVIDIA product target has been established, so no NVIDIA skill or driver/toolkit installation is authorized or justified.
- WebMCP is experimental and browser/document scoped; it must not be treated as an always-available server-side MCP endpoint.

This document is an architecture and verification contract only. It does not claim that RemoteView, BrowserAct, WebMCP, or NVIDIA execution has been deployed or connected.

## References

- Chrome WebMCP guide: https://developer.chrome.com/docs/modern-web-guidance/guides/webmcp/webmcp
- Chrome WebMCP API updates: https://developer.chrome.com/docs/ai/webmcp/updates
- Chrome WebMCP security guidance: https://developer.chrome.com/docs/ai/webmcp/secure-tools
- WebMCP Community Group: https://webmcp.org/
- Existing SYMBIOTYC Tool Runtime v1: `docs/tool-invocation-runtime-v1.md`
- Existing SYMBIOTYC Skill Runtime v1: `docs/skill-runtime-v1.md`


## 10. Adapter Interface Layer

The reference interfaces live in `runtime/adapter_contracts.py`. They are structural Python Protocols, not executors:

| Capability | Required interface methods |
|---|---|
| RemoteView | `get_device_status`, `dispatch_command` |
| BrowserAct | `execute_browser_operation` |
| WebMCP | `discover_tools`, `invoke_tool` |
| NVIDIA Vision | `detect` |

`AdapterContext` is an immutable value containing only trusted tenant ID, actor ID, scopes, and request ID. It intentionally has no fields for cookies, authorization headers, device secrets, browser storage, or transport credentials. Secrets and provider sessions belong in host-controlled secret/session stores and must never be copied into this context.

`validate_adapter(capability, adapter)` checks that the capability is known and that all required methods are callable. It does not instantiate, invoke, connect, install, authenticate, or verify an adapter. A fake adapter passing this structural check is not evidence of a live integration.

The interface layer is exposed through `build_adapter_handlers()`, which creates handler closures only from trusted host-side `AdapterBinding` records. It rejects missing adapters, unsupported methods, duplicate bindings, invalid scopes, and any Tool/Invocation pair not already `verified`. The returned mapping can be supplied as the Tool Runtime's handler map; the Tool Runtime still independently enforces principal scopes, approvals, idempotency, and audit. Contract-only registry entries remain non-callable. This is a local binding mechanism, not a network adapter or proof of provider connectivity.

### Adapter implementation gates

Before any adapter can become `verified`:

- RemoteView: prove enrollment, device-key rotation/revocation, lease validation, signature verification, monotonic sequence enforcement, replay rejection, and unknown-outcome reconciliation.
- BrowserAct: prove isolated sessions, origin and destination allowlists, TLS validation, secret-field exclusion, bounded DOM/screenshot/network output, and consequential-action approvals.
- WebMCP: prove HTTPS origin + tab + document-generation binding, schema hash matching, stale-binding invalidation after navigation/reload, and no cross-tab authority reuse.
- NVIDIA Vision: prove supported GPU/runtime preflight, bounded model/input/output sizes, tenant quotas, and an optional capability path that does not gate other adapters.

The interface contract tests use local fakes only. They validate method shape and immutable context boundaries; they do not claim device, browser, page, or GPU connectivity.
