import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { handleRequest } from "../src/index.mjs";
import { FakeD1 } from "./fake-d1.mjs";

const AUD = "406f05b4c16d920b757e84bdaea69bb79b96260f263de8f1a86c618ebbe8839a";
const TEAM = "falling-mountain-3235.cloudflareaccess.com";
const ISSUER = `https://${TEAM}`;
const CLIENT_ID = "amphetamin-machine-test.access";
const OTHER_CLIENT_ID = "unapproved-machine.access";
const NOW = Math.floor(Date.now() / 1000);
const { publicKey, privateKey } = await webcrypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"]
);
const publicJwk = { ...(await webcrypto.subtle.exportKey("jwk", publicKey)), kid: "test-key-1", alg: "RS256", use: "sig" };

const env = (overrides = {}) => ({
  COMPUTE_TENANT_ID: "symbiotyc",
  COMPUTE_PROJECT_ID: "compute",
  AMPHETAMIN_ACCESS_AUD: AUD,
  AMPHETAMIN_ACCESS_TEAM_DOMAIN: TEAM,
  AMPHETAMIN_SERVICE_TOKEN_CLIENT_ID: CLIENT_ID,
  RUNTIME_DB: new FakeD1(),
  ...overrides
});
const machineContext = (aud = AUD) => ({ access: { aud } });
const request = (token, method = "tools/list", params = {}) => new Request("https://amphetamin.example/mcp", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    ...(token ? { "Cf-Access-Jwt-Assertion": token } : {})
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
});
const b64url = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
async function signToken(claims = {}, options = {}) {
  const header = { alg: "RS256", typ: "JWT", kid: "test-key-1", ...(options.header || {}) };
  const payload = {
    iss: ISSUER,
    aud: AUD,
    exp: NOW + 300,
    nbf: NOW - 30,
    common_name: CLIENT_ID,
    ...(claims || {})
  };
  const input = `${b64url(header)}.${b64url(payload)}`;
  const signature = await webcrypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    privateKey,
    new TextEncoder().encode(input)
  );
  return `${input}.${Buffer.from(signature).toString("base64url")}`;
}
const mockedContexts = new WeakSet();
function withJwks(t, jwks = { keys: [publicJwk] }, status = 200) {
  if (mockedContexts.has(t)) return;
  mockedContexts.add(t);
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(String(url), `https://${TEAM}/cdn-cgi/access/certs`);
    return Response.json(jwks, { status });
  });
}
async function send(t, token, overrides = {}, context = machineContext()) {
  withJwks(t, overrides.jwks ?? { keys: [publicJwk] }, overrides.jwksStatus ?? 200);
  return handleRequest(request(token), env(overrides.env), context);
}

test("audits rejected Access authentication at ingress without recording the assertion", async t => {
  const db = new FakeD1();
  const assertion = await signToken({ common_name: OTHER_CLIENT_ID });
  withJwks(t);
  const response = await handleRequest(
    request(assertion),
    env({ RUNTIME_DB: db }),
    machineContext()
  );
  assert.equal(response.status, 401);
  assert.equal(db.auditEvents.length, 1);
  const [event] = db.auditEvents;
  assert.equal(event.event_type, "access.authentication");
  assert.equal(event.status, "denied");
  assert.equal(event.actor_id, "unauthenticated");
  assert.equal(event.tenant_id, "symbiotyc");
  const metadata = JSON.parse(event.metadata_json);
  assert.equal(metadata.actor_kind, "anonymous");
  assert.equal(metadata.reason, "access_authentication_required");
  assert.equal(JSON.stringify(metadata).includes(assertion), false);
});

test("accepts a valid Cloudflare RS256 service-token JWT verified against JWKS", async t => {
  const token = await signToken();
  const response = await send(t, token);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).result.tools.length, 5);
});

test("does not call ctx.access.getIdentity or trust its return value", async t => {
  const token = await signToken();
  let called = false;
  const context = { access: { aud: AUD, getIdentity: async () => { called = true; return { common_name: OTHER_CLIENT_ID }; } } };
  assert.equal((await send(t, token, {}, context)).status, 200);
  assert.equal(called, false);
});

test("rejects a missing JWT assertion", async t => {
  withJwks(t);
  assert.equal((await handleRequest(request(null), env(), machineContext())).status, 401);
});

test("rejects malformed JWT serialization", async t => {
  assert.equal((await send(t, "not.a.valid.jwt")).status, 401);
});

test("rejects algorithms other than RS256", async t => {
  const token = await signToken({}, { header: { alg: "HS256" } });
  assert.equal((await send(t, token)).status, 401);
});

test("rejects an unknown key ID", async t => {
  const token = await signToken({}, { header: { kid: "unknown-key" } });
  assert.equal((await send(t, token)).status, 401);
});

test("rejects an invalid cryptographic signature", async t => {
  const token = await signToken();
  const parts = token.split(".");
  parts[2] = Buffer.alloc(256, 7).toString("base64url");
  assert.equal((await send(t, parts.join("."))).status, 401);
});

test("refreshes JWKS when the JWT kid is absent from the cached keyset", async t => {
  const token = await signToken();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(String(url), `https://${TEAM}/cdn-cgi/access/certs`);
    calls += 1;
    return Response.json(calls === 1 ? { keys: [] } : { keys: [publicJwk] });
  });
  const response = await handleRequest(request(token), env(), machineContext());
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
});

test("rejects a malformed JWKS document", async t => {
  const token = await signToken();
  withJwks(t, { keys: "not-an-array" });
  assert.equal((await handleRequest(request(token), env(), machineContext())).status, 401);
});

test("rejects the wrong issuer", async t => {
  assert.equal((await send(t, await signToken({ iss: "https://attacker.example" }))).status, 401);
});

test("rejects a wrong audience, including an audience array without the configured AUD", async t => {
  assert.equal((await send(t, await signToken({ aud: "wrong-aud" }))).status, 401);
  assert.equal((await send(t, await signToken({ aud: ["another-aud"] }))).status, 401);
});

test("rejects expired and not-yet-valid JWTs", async t => {
  assert.equal((await send(t, await signToken({ exp: NOW - 120 }))).status, 401);
  assert.equal((await send(t, await signToken({ nbf: NOW + 120 }))).status, 401);
});

test("rejects human Access JWTs without common_name", async t => {
  assert.equal((await send(t, await signToken({ common_name: undefined, email: "owner@example.invalid", sub: "human" }))).status, 401);
});

test("rejects a service-token common_name that is not allowlisted", async t => {
  assert.equal((await send(t, await signToken({ common_name: OTHER_CLIENT_ID }))).status, 401);
});

test("fails closed when the JWKS endpoint is unavailable or malformed", async t => {
  withJwks(t, {}, 503);
  assert.equal((await handleRequest(request(await signToken()), env(), machineContext())).status, 401);
});

test("fails closed when Cloudflare Access context or audience configuration is absent or mismatched", async t => {
  const token = await signToken();
  assert.equal((await send(t, token, {}, {})).status, 401);
  assert.equal((await send(t, token, {}, machineContext("wrong-aud"))).status, 401);
  assert.equal((await send(t, token, { env: { AMPHETAMIN_ACCESS_AUD: undefined } })).status, 401);
});

test("supports an explicit comma-separated service-token Client ID allowlist", async t => {
  const token = await signToken();
  const response = await send(t, token, {
    env: {
      AMPHETAMIN_SERVICE_TOKEN_CLIENT_ID: undefined,
      AMPHETAMIN_SERVICE_TOKEN_CLIENT_IDS: ` ${CLIENT_ID}, another-machine.access `
    }
  });
  assert.equal(response.status, 200);
});

test("fails closed when the service-token allowlist or team-domain configuration is absent", async t => {
  const token = await signToken();
  assert.equal((await send(t, token, { env: { AMPHETAMIN_SERVICE_TOKEN_CLIENT_ID: undefined } })).status, 401);
  assert.equal((await send(t, token, { env: { AMPHETAMIN_ACCESS_TEAM_DOMAIN: undefined } })).status, 401);
});

test("derives a service principal from the signed common_name without exposing the Client ID", async t => {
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
  const token = await signToken();
  withJwks(t);
  const response = await handleRequest(
    request(token, "tools/call", { name: "compute_capabilities", arguments: {} }),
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
  assert.ok(auditMetadata.every(event => event.actor_kind === "service"));
});
