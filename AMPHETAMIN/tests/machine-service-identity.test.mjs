import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../src/index.mjs";
import { FakeD1 } from "./fake-d1.mjs";

const AUD = "406f05b4c16d920b757e84bdaea69bb79b96260f263de8f1a86c618ebbe8839a";
const CLIENT_ID = "amphetamin-machine-test.access";
const env = (overrides = {}) => ({
  COMPUTE_TENANT_ID: "symbiotyc",
  COMPUTE_PROJECT_ID: "compute",
  AMPHETAMIN_ACCESS_AUD: AUD,
  AMPHETAMIN_SERVICE_TOKEN_CLIENT_ID: CLIENT_ID,
  RUNTIME_DB: new FakeD1(),
  ...overrides
});
const machineContext = (identity = {}) => ({
  access: {
    aud: AUD,
    getIdentity: async () => ({
      service_token_status: true,
      service_token_id: CLIENT_ID,
      ...identity
    })
  }
});
const request = (method = "tools/list", params = {}) => new Request("https://amphetamin.example/mcp", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
});

test("accepts only a Cloudflare-authenticated service token with the configured audience and Client ID", async () => {
  const response = await handleRequest(request(), env(), machineContext());
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.result.tools.length, 5);
});

test("rejects human Access identities even when an email is present", async () => {
  const human = {
    access: {
      aud: AUD,
      getIdentity: async () => ({ email: "owner@example.invalid", id: "human-subject" })
    }
  };
  assert.equal((await handleRequest(request(), env(), human)).status, 401);
});

test("rejects service-token-shaped identities unless service_token_status is exactly true", async () => {
  const falseStatus = machineContext({ service_token_status: false });
  const missingStatus = machineContext({ service_token_status: undefined });
  assert.equal((await handleRequest(request(), env(), falseStatus)).status, 401);
  assert.equal((await handleRequest(request(), env(), missingStatus)).status, 401);
});

test("rejects a service-token identity without the exact allowlisted service_token_id", async () => {
  const missingId = machineContext({ service_token_id: undefined });
  const emptyId = machineContext({ service_token_id: "" });
  assert.equal((await handleRequest(request(), env(), missingId)).status, 401);
  assert.equal((await handleRequest(request(), env(), emptyId)).status, 401);
});

test("fails closed when Cloudflare identity lookup throws", async () => {
  const unavailable = { access: { aud: AUD, getIdentity: async () => { throw new Error("identity unavailable"); } } };
  assert.equal((await handleRequest(request(), env(), unavailable)).status, 401);
});

test("rejects a service token that is not explicitly allowlisted by Client ID", async () => {
  const context = machineContext({ service_token_id: "unapproved.access" });
  assert.equal((await handleRequest(request(), env(), context)).status, 401);
});

test("rejects a valid service identity for a different Access application audience", async () => {
  const context = {
    access: {
      aud: "wrong-application-audience",
      getIdentity: async () => ({
        service_token_status: true,
        service_token_id: CLIENT_ID
      })
    }
  };
  assert.equal((await handleRequest(request(), env(), context)).status, 401);
});

test("fails closed when machine identity allowlist or Access audience configuration is missing", async () => {
  assert.equal((await handleRequest(request(), env({ AMPHETAMIN_SERVICE_TOKEN_CLIENT_ID: undefined }), machineContext())).status, 401);
  assert.equal((await handleRequest(request(), env({ AMPHETAMIN_ACCESS_AUD: undefined }), machineContext())).status, 401);
});

test("derives a service principal from the allowlisted token without exposing its Client ID", async () => {
  const db = new FakeD1();
  let upstreamPrincipal;
  const runtimeEnv = env({
    RUNTIME_DB: db,
    GROUP: {
      fetch: async incoming => {
        const encoded = incoming.headers.get("x-symbiotyc-principal");
        upstreamPrincipal = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
        return Response.json({
          protocol: "symbiotyc.compute.v1",
          job_submission_enabled: false,
          enabled_operations: [],
          quota_configured: false,
          dispatch_enabled: false,
          components: { job_api: "ready", scheduler: "not_implemented" }
        });
      }
    }
  });
  const response = await handleRequest(
    request("tools/call", { name: "compute_capabilities", arguments: {} }),
    runtimeEnv,
    machineContext()
  );
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.result.isError, false);
  assert.equal(upstreamPrincipal.kind, "service");
  assert.equal(upstreamPrincipal.tenant_id, "symbiotyc");
  assert.equal(upstreamPrincipal.project_id, "compute");
  assert.deepEqual(upstreamPrincipal.scopes, ["compute:read", "compute:jobs:read"]);
  assert.match(upstreamPrincipal.actor_id, /^service:[a-f0-9]{64}$/);
  assert.equal(upstreamPrincipal.actor_id.includes(CLIENT_ID), false);
  const invocationAudits = db.auditEvents.filter(event => event.event_type === "tool.invocation");
  assert.ok(invocationAudits.length > 0, "expected durable Tool Runtime audit events");
  const auditMetadata = invocationAudits.map(event => JSON.parse(event.metadata_json));
  assert.deepEqual(
    auditMetadata.map(event => event.actor_kind),
    auditMetadata.map(() => "service"),
    `Tool audit metadata must preserve the service principal kind: ${JSON.stringify(auditMetadata)}`
  );
});
