import { D1AuditSink, D1IdempotencyStore } from "../runtime/d1-adapters.mjs";
import { ToolRuntime } from "../runtime/tool-runtime.mjs";
import { SkillRuntime } from "../runtime/skill-runtime.mjs";
import { TOOL_REGISTRY, SKILL_REGISTRY, SKILL_DEFINITIONS } from "../runtime/registry.mjs";
import { createGroupApprovalVerifier } from "./approval-verifier.mjs";

export const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_GROUP_RESPONSE_BYTES = 8 * 1024;
const SERVER_INFO = Object.freeze({
  name: "symbiotyc-amphetamin",
  version: "0.2.0"
});
const PROTOCOL_VERSION = "2025-03-26";

const json = (body, status = 200, extraHeaders = {}) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders
  }
});

const rpcError = (id, code, message) => json({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message }
});

function hasRequestId(message) {
  return Object.prototype.hasOwnProperty.call(message, "id");
}

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("invalid base64url value");
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function decodeJwtPart(value) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decodeBase64Url(value)));
}

function serviceTokenAllowlist(env) {
  const configured = typeof env?.AMPHETAMIN_SERVICE_TOKEN_CLIENT_IDS === "string"
    ? env.AMPHETAMIN_SERVICE_TOKEN_CLIENT_IDS
    : env?.AMPHETAMIN_SERVICE_TOKEN_CLIENT_ID;
  if (typeof configured !== "string") return [];
  return configured.split(",").map(value => value.trim()).filter(Boolean);
}

async function verifyAccessServiceToken(request, ctx, env) {
  const expectedAudience = env?.AMPHETAMIN_ACCESS_AUD;
  const teamDomain = env?.AMPHETAMIN_ACCESS_TEAM_DOMAIN;
  const allowedClientIds = serviceTokenAllowlist(env);
  if (
    !ctx?.access ||
    typeof expectedAudience !== "string" || !expectedAudience ||
    ctx.access.aud !== expectedAudience ||
    typeof teamDomain !== "string" ||
    !/^[a-z0-9-]+\.cloudflareaccess\.com$/i.test(teamDomain) ||
    allowedClientIds.length === 0
  ) return null;

  const assertion = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!assertion || assertion.length > 16384) return null;

  try {
    const parts = assertion.split(".");
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = decodeJwtPart(encodedHeader);
    const claims = decodeJwtPart(encodedPayload);
    if (
      !header || typeof header !== "object" || header.alg !== "RS256" ||
      typeof header.kid !== "string" || !header.kid ||
      !claims || typeof claims !== "object" || Array.isArray(claims)
    ) return null;

    const now = Math.floor(Date.now() / 1000);
    const issuer = `https://${teamDomain}`;
    if (
      claims.iss !== issuer ||
      !(claims.aud === expectedAudience ||
        (Array.isArray(claims.aud) && claims.aud.includes(expectedAudience))) ||
      !Number.isFinite(claims.exp) || claims.exp <= now - 60 ||
      !Number.isFinite(claims.nbf) || claims.nbf > now + 60 ||
      typeof claims.common_name !== "string" ||
      !allowedClientIds.includes(claims.common_name)
    ) return null;

    const jwksUrl = `https://${teamDomain}/cdn-cgi/access/certs`;
    const loadJwks = async refresh => {
      const response = await fetch(jwksUrl, {
        method: "GET",
        headers: { accept: "application/json" },
        cf: refresh
          ? { cacheTtl: 0, cacheEverything: true }
          : { cacheTtl: 300, cacheEverything: true }
      });
      if (!response.ok) return null;
      const value = await response.json();
      return Array.isArray(value?.keys) ? value.keys : null;
    };
    let keys = await loadJwks(false);
    if (!keys) return null;
    let jwk = keys.find(key =>
      key && key.kid === header.kid &&
      (!key.alg || key.alg === "RS256") &&
      (!key.use || key.use === "sig") &&
      key.kty === "RSA"
    );
    if (!jwk) {
      keys = await loadJwks(true);
      if (!keys) return null;
      jwk = keys.find(key =>
        key && key.kid === header.kid &&
        (!key.alg || key.alg === "RS256") &&
        (!key.use || key.use === "sig") &&
        key.kty === "RSA"
      );
    }
    if (!jwk) return null;

    const publicKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const validSignature = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      publicKey,
      decodeBase64Url(encodedSignature),
      new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`)
    );
    return validSignature ? claims : null;
  } catch {
    return null;
  }
}

async function auditAuthenticationDenial(request, env) {
  if (!env?.RUNTIME_DB || typeof env.RUNTIME_DB.prepare !== "function") return false;
  const requestId = crypto.randomUUID();
  const requestPath = new URL(request.url).pathname;
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${request.method}:${requestPath}`)
  ));
  const requestHash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  const event = {
    event_type: "access.authentication",
    request_id: requestId,
    tenant_id: typeof env.COMPUTE_TENANT_ID === "string" && env.COMPUTE_TENANT_ID
      ? env.COMPUTE_TENANT_ID
      : "unresolved",
    actor_id: "unauthenticated",
    request_hash: requestHash,
    status: "denied",
    metadata: {
      event_type: "access.authentication",
      actor_kind: "anonymous",
      reason: "access_authentication_required",
      method: request.method,
      path: requestPath
    }
  };
  try {
    await new D1AuditSink(env.RUNTIME_DB).append(event);
    return true;
  } catch {
    return false;
  }
}

async function derivePrincipal(identity, env) {
  const tenantId = env?.COMPUTE_TENANT_ID;
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(tenantId)) {
    const error = new Error("trusted runtime tenant mapping is unavailable");
    error.code = "TENANT_MAPPING_UNAVAILABLE";
    throw error;
  }
  const projectId = env?.COMPUTE_PROJECT_ID;
  if (typeof projectId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(projectId)) {
    const error = new Error("trusted runtime project mapping is unavailable");
    error.code = "PROJECT_MAPPING_UNAVAILABLE";
    throw error;
  }
  const clientId = identity?.common_name;
  if (
    typeof clientId !== "string" ||
    !serviceTokenAllowlist(env).includes(clientId)
  ) {
    const error = new Error("an allowlisted machine Access identity is required");
    error.code = "MACHINE_IDENTITY_REQUIRED";
    throw error;
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientId));
  const actorHash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    kind: "service",
    tenant_id: tenantId,
    project_id: projectId,
    actor_id: `service:${actorHash}`,
    scopes: ["compute:read", "compute:jobs:read"]
  };
}

async function deriveActivationReadPrincipal(identity, env) {
  const principal = await derivePrincipal(identity, env);
  return {
    ...principal,
    kind: "service",
    scopes: ["compute:activation:read"]
  };
}

async function deriveActivationEvaluatePrincipal(identity, env) {
  const principal = await derivePrincipal(identity, env);
  return {
    ...principal,
    kind: "service",
    scopes: ["compute:activation:evaluate"]
  };
}

async function sha256Text(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readLimited(request) {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_REQUEST_BYTES) throw new RangeError("request body too large");
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw new RangeError("request body too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function toolList() {
  return [
    {
      name: "group.health",
      description: "Run the verified read-only GROUP health Skill through the Tool/Skill Runtime.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false }
    },
    {
      name: "compute_capabilities",
      description: "Read the server-derived tenant/project compute quotas, enabled operations, and dispatch status. This operation is read-only.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false }
    },
    {
      name: "compute_get_job",
      description: "Read one Job visible to the authenticated tenant/project. This operation is read-only.",
      inputSchema: {
        type: "object",
        required: ["job_id"],
        properties: {
          job_id: { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$" }
        },
        additionalProperties: false
      }
    },
    {
      name: "compute_activation_state",
      description: "Read the durable AMPHETAMIN activation, deployment streak, and burnout snapshot for the authenticated project. Read-only; cannot create deployment or recovery events.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false }
    },
    {
      name: "compute_activation_evaluate",
      description: "Evaluate a caller-supplied telemetry snapshot against the project's durable AMPHETAMIN activation and burnout state. Returns a policy decision only; it does not dispatch jobs or provision Workers.",
      inputSchema: {
            type: "object",
            required: ["backlog", "ambiguous_tasks", "resource_pressure", "overload_score", "quality_score", "cooldown_latched", "recovery_score", "integrity_risk", "available_credits", "max_credits", "max_workers"],
            properties: {
              backlog: { type: "integer", minimum: 0, maximum: 4294967295 },
              ambiguous_tasks: { type: "integer", minimum: 0, maximum: 4294967295 },
              resource_pressure: { type: "integer", minimum: 0, maximum: 100 },
              overload_score: { type: "integer", minimum: 0, maximum: 100 },
              quality_score: { type: "integer", minimum: 0, maximum: 100 },
              cooldown_latched: { type: "integer", minimum: 0, maximum: 1 },
              recovery_score: { type: "integer", minimum: 0, maximum: 100 },
              integrity_risk: { type: "integer", minimum: 0, maximum: 1 },
              available_credits: { type: "integer", minimum: 0, maximum: 4294967295 },
              max_credits: { type: "integer", minimum: 0, maximum: 4294967295 },
              max_workers: { type: "integer", minimum: 0, maximum: 4294967295 }
            },
            additionalProperties: false
          }
    }
  ];
}

async function readResponseLimited(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("GROUP response exceeded its size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

async function readGroupHealth(env) {
  if (!env?.GROUP || typeof env.GROUP.fetch !== "function") {
    throw new Error("GROUP service binding is unavailable");
  }
  const response = await env.GROUP.fetch(new Request("https://group.internal/health", {
    method: "GET",
    headers: { "accept": "application/json" }
  }));
  if (!response.ok) throw new Error("GROUP health request failed");
  const text = await readResponseLimited(response, MAX_GROUP_RESPONSE_BYTES);
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("GROUP returned an invalid health response");
  }
  if (
    value?.status !== "ok" ||
    value?.service !== "symbiotyc-group-control-plane" ||
    value?.protocol !== "symbiotyc.compute.v1" ||
    value?.dispatch_enabled !== false
  ) {
    throw new Error("GROUP health response did not match the expected private control-plane contract");
  }
  return {
    status: value.status,
    service: value.service,
    protocol: value.protocol,
    dispatch_enabled: false
  };
}

function encodeGroupPrincipal(principal) {
  const bytes = new TextEncoder().encode(JSON.stringify(principal));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function readGroupJson(env, principal, path) {
  if (!env?.GROUP || typeof env.GROUP.fetch !== "function") {
    throw new Error("GROUP service binding is unavailable");
  }
  const response = await env.GROUP.fetch(new Request(`https://group.internal${path}`, {
    method: "GET",
    headers: {
      "accept": "application/json",
      "x-symbiotyc-caller": "amphetamin",
      "x-symbiotyc-principal": encodeGroupPrincipal(principal)
    }
  }));
  const text = await readResponseLimited(response, MAX_GROUP_RESPONSE_BYTES);
  let body;
  try { body = JSON.parse(text); }
  catch { throw new Error("GROUP returned an invalid JSON response"); }
  if (response.status >= 500) throw new Error("GROUP read request failed");
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("GROUP returned an invalid response object");
  return { status_code: response.status, body };
}

async function postGroupJson(env, principal, path, body) {
  if (!env?.GROUP || typeof env.GROUP.fetch !== "function") {
    throw new Error("GROUP service binding is unavailable");
  }
  const response = await env.GROUP.fetch(new Request(`https://group.internal${path}`, {
    method: "POST",
    headers: {
      "accept": "application/json",
      "content-type": "application/json",
      "x-symbiotyc-caller": "amphetamin",
      "x-symbiotyc-principal": encodeGroupPrincipal(principal)
    },
    body: JSON.stringify(body)
  }));
  const text = await readResponseLimited(response, MAX_GROUP_RESPONSE_BYTES);
  let value;
  try { value = JSON.parse(text); }
  catch { throw new Error("GROUP returned an invalid JSON response"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("GROUP returned an invalid response object");
  }
  if (response.status >= 500) throw new Error("GROUP policy evaluation failed");
  return { status_code: response.status, body: value };
}

async function executeSkill(env, principal, requestId, skillId, input) {
  if (!env?.RUNTIME_DB || typeof env.RUNTIME_DB.prepare !== "function") {
    throw new Error("durable Tool/Skill Runtime database binding is unavailable");
  }
  const audit = new D1AuditSink(env.RUNTIME_DB);
  const toolRuntime = new ToolRuntime(
    TOOL_REGISTRY,
    {
      "symbiotyc.group:health": async () => readGroupHealth(env),
      "symbiotyc.group:capabilities": async () => readGroupJson(env, principal, "/v1/capabilities"),
      "symbiotyc.group:get_job": async (toolInput) => readGroupJson(env, principal, `/v1/jobs/${toolInput.job_id}`),
      "symbiotyc.group:activation_state": async () => readGroupJson(env, principal, "/v1/activation/state"),
      "symbiotyc.group:activation_evaluate": async (toolInput) => postGroupJson(
        env, principal, "/v1/activation/evaluate", toolInput
      )
    },
    {
      idempotencyStore: new D1IdempotencyStore(env.RUNTIME_DB, "tool"),
      auditSink: (event) => audit.append(event),
      approvalVerifier: createGroupApprovalVerifier(env, principal)
    }
  );
  const skillRuntime = new SkillRuntime(
    toolRuntime,
    SKILL_REGISTRY,
    SKILL_DEFINITIONS,
    {
      idempotencyStore: new D1IdempotencyStore(env.RUNTIME_DB, "skill"),
      auditSink: (event) => audit.append(event)
    }
  );
  const requestHash = await sha256Text(`${String(requestId)}:${skillId}`);
  const timeBucket = Math.floor(Date.now() / 30000);
  const idempotencyKey = `mcp:${principal.actor_id.slice(-24)}:${requestHash.slice(0, 16)}:${timeBucket}`;
  const run = await skillRuntime.run({
    schema_version: "1.0",
    run_id: crypto.randomUUID(),
    skill_id: skillId,
    idempotency_key: idempotencyKey,
    input
  }, principal);
  return run.result;
}

async function executeGroupHealth(env, principal, requestId) {
  return executeSkill(env, principal, requestId, "skill.symbiotyc.group-health", {});
}

function toolTextResult(value, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    isError
  };
}

function isAllowedOrigin(request, env) {
  const origin = request.headers.get("origin");
  if (origin === null) return true;

  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.origin !== origin) return false;

  const configured = typeof env?.MCP_ALLOWED_ORIGINS === "string"
    ? env.MCP_ALLOWED_ORIGINS.split(",").map((value) => value.trim()).filter(Boolean)
    : [];
  const allowed = new Set();
  for (const value of configured) {
    try {
      const candidate = new URL(value);
      if (candidate.protocol === "https:" && candidate.origin === value) {
        allowed.add(candidate.origin);
      }
    } catch {
      // Invalid allowlist entries are ignored; they never broaden access.
    }
  }
  return allowed.has(parsed.origin);
}

export async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  if (!isAllowedOrigin(request, env)) {
    return json({ ok: false, error: "origin_not_allowed" }, 403);
  }
  if (url.pathname !== "/mcp" && url.pathname !== "/health") {
    return json({ ok: false, error: "not_found" }, 404);
  }
  const identity = await verifyAccessServiceToken(request, ctx, env);
  if (!identity) {
    await auditAuthenticationDenial(request, env);
    return json({ ok: false, error: "access_authentication_required" }, 401, {
      "www-authenticate": "Bearer"
    });
  }
  if (url.pathname === "/health") {
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } });
    return json({ ok: true, service: SERVER_INFO.name, version: SERVER_INFO.version, runtime: "tool-skill-v1" });
  }
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
    return json({ ok: false, error: "application_json_required" }, 415);
  }

  let message;
  try {
    const raw = await readLimited(request);
    message = JSON.parse(raw);
  } catch (error) {
    if (error instanceof RangeError) return json({ ok: false, error: "request_too_large" }, 413);
    return rpcError(null, -32700, "Parse error");
  }
  if (
    !message || typeof message !== "object" || Array.isArray(message) ||
    message.jsonrpc !== "2.0" || typeof message.method !== "string" ||
    (hasRequestId(message) && !["string", "number"].includes(typeof message.id))
  ) {
    return rpcError(message?.id ?? null, -32600, "Invalid Request");
  }

  const id = hasRequestId(message) ? message.id : null;
  const params = message.params && typeof message.params === "object" && !Array.isArray(message.params)
    ? message.params
    : {};

  if (message.method.startsWith("notifications/")) {
    return new Response(null, { status: 202 });
  }
  if (!hasRequestId(message)) {
    return new Response(null, { status: 202 });
  }

  if (message.method === "initialize") {
    return json({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO
      }
    });
  }
  if (message.method === "ping") {
    return json({ jsonrpc: "2.0", id, result: {} });
  }
  if (message.method === "tools/list") {
    return json({ jsonrpc: "2.0", id, result: { tools: toolList() } });
  }
  if (message.method === "tools/call") {
    if (typeof params.name !== "string" || !params.arguments ||
        typeof params.arguments !== "object" || Array.isArray(params.arguments)) {
      return rpcError(id, -32602, "Invalid tool parameters");
    }
    const toolToSkill = {
      "group.health": "skill.symbiotyc.group-health",
      "compute_capabilities": "skill.symbiotyc.group-capabilities",
      "compute_get_job": "skill.symbiotyc.group-get-job",
      "compute_activation_state": "skill.symbiotyc.group-activation-state",
      "compute_activation_evaluate": "skill.symbiotyc.group-activation-evaluate"
    };
    const skillId = toolToSkill[params.name];
    if (!skillId) return rpcError(id, -32602, "Unknown tool");
    try {
      const principal = skillId === "skill.symbiotyc.group-activation-state"
        ? await deriveActivationReadPrincipal(identity, env)
        : skillId === "skill.symbiotyc.group-activation-evaluate"
          ? await deriveActivationEvaluatePrincipal(identity, env)
          : await derivePrincipal(identity, env);
      const input = params.arguments;
      const result = await executeSkill(env, principal, id, skillId, input);
      const isError = typeof result?.status_code === "number" && result.status_code >= 400;
      return json({ jsonrpc: "2.0", id, result: toolTextResult(result, isError) });
    } catch (error) {
      const code = typeof error?.code === "string" ? error.code : "RUNTIME_EXECUTION_FAILED";
      return json({
        jsonrpc: "2.0",
        id,
        result: toolTextResult({ ok: false, error: code }, true)
      });
    }
  }
  return rpcError(id, -32601, "Method not found");
}

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  }
};
