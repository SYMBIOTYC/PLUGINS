import test from "node:test";
import assert from "node:assert/strict";
import worker, { handleRequest, MAX_REQUEST_BYTES } from "../src/index.mjs";
import { FakeD1 } from "./fake-d1.mjs";

const access = { access: { getIdentity: async () => ({ email: "owner@example.invalid", id: "access-subject-test" }) } };
const baseEnv = (overrides = {}) => ({ COMPUTE_TENANT_ID: "symbiotyc", COMPUTE_PROJECT_ID: "compute", RUNTIME_DB: new FakeD1(), ...overrides });
function rpc(method, params = {}, id = 1) {
  return new Request("https://amphetamin.example/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
}

test("rejects requests without Cloudflare Access identity", async () => {
  assert.equal((await handleRequest(rpc("tools/list"), baseEnv(), {})).status, 401);
});
test("rejects Access context without a verified identity", async () => {
  assert.equal((await handleRequest(rpc("tools/list"), baseEnv(), { access: { getIdentity: async () => null } })).status, 401);
});
test("initializes a stateless MCP session", async () => {
  const response = await handleRequest(rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test-client", version: "1.0.0" } }), baseEnv(), access);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.result.protocolVersion, "2025-03-26");
  assert.equal(payload.result.serverInfo.name, "symbiotyc-amphetamin");
});
test("advertises only verified read-only tools", async () => {
  const payload = await (await handleRequest(rpc("tools/list"), baseEnv(), access)).json();
  assert.deepEqual(payload.result.tools.map(tool => tool.name), ["group.health", "compute_capabilities", "compute_get_job"]);
  assert.equal(payload.result.tools.every(tool => tool.inputSchema.additionalProperties === false), true);
});
test("executes group.health through Skill Runtime, Tool Runtime, and private GROUP binding", async () => {
  const db = new FakeD1();
  let called = false;
  const env = { COMPUTE_TENANT_ID: "symbiotyc", COMPUTE_PROJECT_ID: "compute", RUNTIME_DB: db, GROUP: { fetch: async request => {
    called = true;
    assert.equal(new URL(request.url).pathname, "/health");
    return Response.json({ status: "ok", service: "symbiotyc-group-control-plane", protocol: "symbiotyc.compute.v1", dispatch_enabled: false });
  }}};
  const payload = await (await handleRequest(rpc("tools/call", { name: "group.health", arguments: {} }), env, access)).json();
  assert.equal(called, true);
  assert.equal(payload.result.isError, false);
  assert.match(payload.result.content[0].text, /dispatch_enabled/);
  assert.equal(db.auditEvents.length, 6);
  assert.equal(db.idempotency.size, 2);
  assert.ok(db.auditEvents.every(event => event.tenant_id === "symbiotyc"));
  assert.ok(db.auditEvents.every(event => !event.metadata_json.includes("owner@example.invalid")));
});
test("fails closed when durable runtime database binding is absent", async () => {
  let called = false;
  const payload = await (await handleRequest(rpc("tools/call", { name: "group.health", arguments: {} }), { COMPUTE_TENANT_ID: "symbiotyc", COMPUTE_PROJECT_ID: "compute", GROUP: { fetch: async () => { called = true; throw new Error("must not run"); } } }, access)).json();
  assert.equal(called, false);
  assert.equal(payload.result.isError, true);
  assert.match(payload.result.content[0].text, /RUNTIME_EXECUTION_FAILED/);
});
test("fails closed when the tenant mapping is missing", async () => {
  const payload = await (await handleRequest(rpc("tools/call", { name: "group.health", arguments: {} }), { RUNTIME_DB: new FakeD1(), GROUP: { fetch: async () => { throw new Error("must not run"); } } }, access)).json();
  assert.equal(payload.result.isError, true);
  assert.match(payload.result.content[0].text, /TENANT_MAPPING_UNAVAILABLE/);
});
test("fails closed when the GROUP binding is absent", async () => {
  const payload = await (await handleRequest(rpc("tools/call", { name: "group.health", arguments: {} }), baseEnv(), access)).json();
  assert.equal(payload.result.isError, true);
  assert.match(payload.result.content[0].text, /OUTCOME_UNKNOWN/);
});
test("does not execute unknown tools", async () => {
  const payload = await (await handleRequest(rpc("tools/call", { name: "group.jobs.create", arguments: {} }), baseEnv(), access)).json();
  assert.equal(payload.error.code, -32602);
});
test("rejects oversized request bodies before parsing", async () => {
  const request = new Request("https://amphetamin.example/mcp", { method: "POST", headers: { "content-type": "application/json", "content-length": String(MAX_REQUEST_BYTES + 1) }, body: "{}" });
  assert.equal((await handleRequest(request, baseEnv(), access)).status, 413);
});
test("acknowledges MCP notifications without a response body", async () => {
  const request = new Request("https://amphetamin.example/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  const response = await handleRequest(request, baseEnv(), access);
  assert.equal(response.status, 202);
  assert.equal(await response.text(), "");
});
test("exports a Cloudflare Worker fetch handler", () => assert.equal(typeof worker.fetch, "function"));


test("rejects browser-originated MCP requests when no origin allowlist is configured", async () => {
  const request = new Request("https://amphetamin.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://chatgpt.com" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
  });
  const response = await handleRequest(request, baseEnv(), access);
  assert.equal(response.status, 403);
});

test("accepts an exact HTTPS origin from the configured allowlist", async () => {
  const request = new Request("https://amphetamin.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://chatgpt.com" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
  });
  const response = await handleRequest(request, baseEnv({
    MCP_ALLOWED_ORIGINS: "https://chatgpt.com,https://chat.openai.com"
  }), access);
  assert.equal(response.status, 200);
});

test("rejects lookalike and non-allowlisted origins", async () => {
  const request = new Request("https://amphetamin.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://chatgpt.com.attacker.invalid" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
  });
  const response = await handleRequest(request, baseEnv({
    MCP_ALLOWED_ORIGINS: "https://chatgpt.com"
  }), access);
  assert.equal(response.status, 403);
});

test("rejects malformed and non-HTTPS Origin values", async () => {
  for (const origin of ["null", "https://chatgpt.com/path", "http://chatgpt.com", "not-an-origin"]) {
    const request = new Request("https://amphetamin.example/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
    });
    const response = await handleRequest(request, baseEnv({
      MCP_ALLOWED_ORIGINS: "https://chatgpt.com"
    }), access);
    assert.equal(response.status, 403, origin);
  }
});

test("applies Origin validation to the health route as well", async () => {
  const request = new Request("https://amphetamin.example/health", {
    method: "GET",
    headers: { origin: "https://evil.invalid" }
  });
  const response = await handleRequest(request, baseEnv(), access);
  assert.equal(response.status, 403);
});


test("emits one idempotent GROUP deployment event for the first authenticated request of a Worker version", async () => {
  const versionId = "version-deployment-test-20261128";
  const calls = [];
  const pending = [];
  const env = baseEnv({
    CF_VERSION_METADATA: { id: versionId, tag: "release-test", timestamp: "2026-11-28T14:00:00.000Z" },
    GROUP: { fetch: async request => {
      calls.push(request);
      return Response.json({
        activation_remaining_minutes: 180,
        deployment_streak: 1,
        drive_multiplier_percent: 110,
        burnout_score: 15,
        recovery_remainder_minutes: 0,
        updated_at: "2026-11-28T14:00:00.000Z",
        version: 1,
        replayed: false
      });
    }}
  });
  const ctx = {
    ...access,
    waitUntil(promise) { pending.push(promise); }
  };
  const health = () => new Request("https://amphetamin.example/health", { method: "GET" });

  const first = await handleRequest(health(), env, ctx);
  const second = await handleRequest(health(), env, ctx);
  await Promise.all(pending);

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).pathname, "/v1/activation/events");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers.get("x-symbiotyc-caller"), "amphetamin");
  assert.equal(calls[0].headers.get("content-type"), "application/json");
  const principal = JSON.parse(Buffer.from(calls[0].headers.get("x-symbiotyc-principal"), "base64url").toString("utf8"));
  assert.equal(principal.kind, "service");
  assert.equal(principal.tenant_id, "symbiotyc");
  assert.equal(principal.project_id, "compute");
  assert.deepEqual(principal.scopes, ["compute:activation:write"]);
  assert.deepEqual(await calls[0].json(), {
    event_id: `deployment:release-test:${versionId}`,
    event_type: "deployment"
  });
});

test("does not emit a deployment event before Cloudflare Access authentication", async () => {
  let called = false;
  const env = baseEnv({
    CF_VERSION_METADATA: { id: "version-unauthenticated-test-20261128" },
    GROUP: { fetch: async () => { called = true; return Response.json({}); } }
  });
  const request = new Request("https://amphetamin.example/health", { method: "GET" });
  const response = await handleRequest(request, env, {});
  assert.equal(response.status, 401);
  assert.equal(called, false);
});

test("skips deployment event emission when version metadata is unavailable", async () => {
  let called = false;
  const pending = [];
  const env = baseEnv({
    GROUP: { fetch: async () => { called = true; return Response.json({}); } }
  });
  const ctx = { ...access, waitUntil(promise) { pending.push(promise); } };
  const response = await handleRequest(new Request("https://amphetamin.example/health"), env, ctx);
  await Promise.all(pending);
  assert.equal(response.status, 200);
  assert.equal(called, false);
});


test("emits a new deployment event when Cloudflare reports a different Worker version", async () => {
  const calls = [];
  const pending = [];
  const env = baseEnv({
    CF_VERSION_METADATA: { id: "version-change-test-20261128" },
    GROUP: { fetch: async request => {
      calls.push(request);
      return Response.json({ ok: true });
    }}
  });
  const ctx = { ...access, waitUntil(promise) { pending.push(promise); } };
  await handleRequest(new Request("https://amphetamin.example/health"), env, ctx);
  env.CF_VERSION_METADATA = { id: "version-change-test-20261129" };
  await handleRequest(new Request("https://amphetamin.example/health"), env, ctx);
  await Promise.all(pending);
  assert.equal(calls.length, 2);
  const first = await calls[0].json();
  const second = await calls[1].json();
  assert.notEqual(first.event_id, second.event_id);
});

test("retries a failed deployment event on the next authenticated request", async () => {
  const calls = [];
  const pending = [];
  const env = baseEnv({
    CF_VERSION_METADATA: { id: "version-retry-test-20261128" },
    GROUP: { fetch: async request => {
      calls.push(request);
      if (calls.length === 1) {
        return Response.json({ error: { code: "DATABASE_UNAVAILABLE" } }, { status: 503 });
      }
      return Response.json({ ok: true });
    }}
  });
  const ctx = { ...access, waitUntil(promise) { pending.push(promise); } };
  await handleRequest(new Request("https://amphetamin.example/health"), env, ctx);
  await Promise.all(pending.splice(0));
  await handleRequest(new Request("https://amphetamin.example/health"), env, ctx);
  await Promise.all(pending);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, calls[1].url);
});


test("counts a repeated deployment of the same Worker version as a distinct release run when its trusted version tag changes", async () => {
  const calls = [];
  const pending = [];
  const env = baseEnv({
    CF_VERSION_METADATA: { id: "version-repeat-test-20261128", tag: "amphetamin-123456789-1" },
    GROUP: { fetch: async request => {
      calls.push(request);
      return Response.json({ ok: true });
    }}
  });
  const ctx = { ...access, waitUntil(promise) { pending.push(promise); } };

  await handleRequest(new Request("https://amphetamin.example/health"), env, ctx);
  env.CF_VERSION_METADATA = { id: "version-repeat-test-20261128", tag: "amphetamin-123456789-2" };
  await handleRequest(new Request("https://amphetamin.example/health"), env, ctx);
  await Promise.all(pending);

  assert.equal(calls.length, 2);
  const first = await calls[0].json();
  const second = await calls[1].json();
  assert.equal(first.event_type, "deployment");
  assert.equal(second.event_type, "deployment");
  assert.notEqual(first.event_id, second.event_id);
  assert.match(first.event_id, /^deployment:amphetamin-123456789-1:/);
  assert.match(second.event_id, /^deployment:amphetamin-123456789-2:/);
});

test("falls back to Worker version ID when Cloudflare version tag is empty", async () => {
  const calls = [];
  const pending = [];
  const env = baseEnv({
    CF_VERSION_METADATA: { id: "version-fallback-test-20261128", tag: "" },
    GROUP: { fetch: async request => { calls.push(request); return Response.json({ ok: true }); } }
  });
  const ctx = { ...access, waitUntil(promise) { pending.push(promise); } };
  await handleRequest(new Request("https://amphetamin.example/health"), env, ctx);
  await Promise.all(pending);
  assert.equal(calls.length, 1);
  assert.equal((await calls[0].json()).event_id, "deployment:version-fallback-test-20261128");
});

test("does not emit a deployment event with an invalid non-empty release-run tag", async () => {
  let called = false;
  const pending = [];
  const env = baseEnv({
    CF_VERSION_METADATA: { id: "version-invalid-tag-test", tag: "invalid tag with spaces" },
    GROUP: { fetch: async () => { called = true; return Response.json({ ok: true }); } }
  });
  const ctx = { ...access, waitUntil(promise) { pending.push(promise); } };
  const response = await handleRequest(new Request("https://amphetamin.example/health"), env, ctx);
  await Promise.all(pending);
  assert.equal(response.status, 200);
  assert.equal(called, false);
});
