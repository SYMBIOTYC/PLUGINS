import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const EXPECTED_PROTOCOL = "2025-03-26";
const EXPECTED_SERVER = "symbiotyc-amphetamin";
const EXPECTED_TOOLS = Object.freeze([
  "group.health",
  "compute_capabilities",
  "compute_get_job"
]);
const EXPECTED_HEALTH = Object.freeze({
  status: "ok",
  service: "symbiotyc-group-control-plane",
  protocol: "symbiotyc.compute.v1",
  dispatch_enabled: false
});

function validateEndpoint(value) {
  let endpoint;
  try { endpoint = new URL(value); }
  catch { throw new Error("MCP endpoint must be a valid HTTPS URL"); }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error("MCP endpoint must be HTTPS without embedded credentials or fragment");
  }
  return endpoint.href;
}

async function send(fetchImpl, endpoint, accessToken, method, params, id, protocolVersion) {
  const notification = id === undefined;
  const payload = { jsonrpc: "2.0", method };
  if (!notification) payload.id = id;
  if (params !== undefined) payload.params = params;

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        authorization: `Bearer ${accessToken}`,
        ...(protocolVersion ? { "MCP-Protocol-Version": protocolVersion } : {})
      },
      body: JSON.stringify(payload),
      redirect: "manual"
    });
  } catch {
    throw new Error("MCP transport failed");
  }

  if (notification) {
    if (response.status !== 202 && response.status !== 200 && response.status !== 204) {
      throw new Error(`MCP notification returned HTTP ${response.status}`);
    }
    return null;
  }
  if (response.status !== 200) throw new Error(`MCP ${method} returned HTTP ${response.status}`);
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new Error(`MCP ${method} did not return application/json`);
  }

  let message;
  try { message = await response.json(); }
  catch { throw new Error(`MCP ${method} returned invalid JSON`); }
  if (!message || message.jsonrpc !== "2.0" || message.id !== id) {
    throw new Error(`MCP ${method} returned an invalid JSON-RPC response`);
  }
  if (message.error) throw new Error(`MCP ${method} returned JSON-RPC error ${message.error.code}`);
  if (!message.result || typeof message.result !== "object") {
    throw new Error(`MCP ${method} response is missing result`);
  }
  return message.result;
}

function parseHealth(result) {
  if (result.isError === true || !Array.isArray(result.content)) {
    throw new Error("group.health tool returned an error");
  }
  const textItems = result.content.filter(item => item?.type === "text" && typeof item.text === "string");
  if (textItems.length !== 1) throw new Error("group.health returned an unexpected content shape");
  let health;
  try { health = JSON.parse(textItems[0].text); }
  catch { throw new Error("group.health returned invalid JSON text"); }
  if (
    health?.status !== EXPECTED_HEALTH.status ||
    health?.service !== EXPECTED_HEALTH.service ||
    health?.protocol !== EXPECTED_HEALTH.protocol ||
    health?.dispatch_enabled !== false
  ) {
    throw new Error("GROUP health contract validation failed");
  }
  return { ...EXPECTED_HEALTH };
}

export async function runReadOnlySmokeTest({
  endpoint,
  accessToken,
  fetchImpl = fetch
}) {
  if (typeof accessToken !== "string" || !accessToken.trim()) {
    throw new Error("AMPHETAMIN access token is required");
  }
  if (typeof fetchImpl !== "function") throw new Error("fetch implementation is required");
  const target = validateEndpoint(endpoint);

  const initialized = await send(fetchImpl, target, accessToken, "initialize", {
    protocolVersion: EXPECTED_PROTOCOL,
    capabilities: {},
    clientInfo: { name: "symbiotyc-amphetamin-readonly-smoke", version: "1.0.0" }
  }, 1);
  if (initialized.protocolVersion !== EXPECTED_PROTOCOL) {
    throw new Error("MCP server negotiated an unexpected protocol version");
  }
  if (initialized.serverInfo?.name !== EXPECTED_SERVER) {
    throw new Error("MCP server identity does not match AMPHETAMIN");
  }

  await send(fetchImpl, target, accessToken, "notifications/initialized", undefined, undefined, EXPECTED_PROTOCOL);
  const listed = await send(fetchImpl, target, accessToken, "tools/list", {}, 2, EXPECTED_PROTOCOL);
  if (!Array.isArray(listed.tools)) throw new Error("MCP tools/list returned an invalid tool list");
  const names = listed.tools.map(tool => tool?.name);
  const sortedNames = [...names].sort();
  const expectedNames = [...EXPECTED_TOOLS].sort();
  if (
    names.length !== EXPECTED_TOOLS.length ||
    new Set(names).size !== names.length ||
    sortedNames.some((name, index) => name !== expectedNames[index])
  ) {
    throw new Error("MCP server advertised an unexpected tool set; read-only allowlist check failed");
  }

  const called = await send(fetchImpl, target, accessToken, "tools/call", {
    name: "group.health",
    arguments: {}
  }, 3, EXPECTED_PROTOCOL);

  return {
    authenticated: true,
    protocol_version: EXPECTED_PROTOCOL,
    server: EXPECTED_SERVER,
    tools: EXPECTED_TOOLS,
    group_health: parseHealth(called),
    credential_handling: "in-memory only; not logged or persisted",
    scope: "read-only"
  };
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath && pathToFileURL(invokedPath).href === import.meta.url) {
  try {
    const report = await runReadOnlySmokeTest({
      endpoint: process.env.AMPHETAMIN_MCP_ENDPOINT ||
        "https://symbiotyc-amphetamin-mcp.vladyslavchaplygin.workers.dev/mcp",
      accessToken: process.env.AMPHETAMIN_ACCESS_TOKEN
    });
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    process.stderr.write(`Read-only MCP smoke test failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
