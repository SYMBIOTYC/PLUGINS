import test from "node:test";
import assert from "node:assert/strict";
import { runReadOnlySmokeTest } from "../scripts/mcp-read-only-smoke.mjs";

const HEALTH = {
  status: "ok",
  service: "symbiotyc-group-control-plane",
  protocol: "symbiotyc.compute.v1",
  dispatch_enabled: false
};

function response(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function createFetch({ tools = ["group.health", "compute_capabilities", "compute_get_job"], health = HEALTH } = {}) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url: String(url), init });
    if (init.redirect !== "manual") throw new Error("redirect policy must be manual");
    if (init.headers.authorization !== "Bearer synthetic-access-token") {
      return response({ error: "unauthorized" }, 401);
    }
    const payload = JSON.parse(init.body);
    if (payload.method === "initialize") {
      return response({ jsonrpc: "2.0", id: payload.id, result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "symbiotyc-amphetamin", version: "0.2.0" }
      } });
    }
    if (payload.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (payload.method === "tools/list") {
      return response({ jsonrpc: "2.0", id: payload.id, result: { tools: tools.map(name => ({ name })) } });
    }
    if (payload.method === "tools/call" && payload.params?.name === "group.health") {
      return response({ jsonrpc: "2.0", id: payload.id, result: {
        isError: false,
        content: [{ type: "text", text: JSON.stringify(health) }]
      } });
    }
    throw new Error("unexpected MCP method");
  };
  return { fetchImpl, requests };
}

test("performs initialize, initialized notification, tools/list and read-only group.health", async () => {
  const { fetchImpl, requests } = createFetch();
  const report = await runReadOnlySmokeTest({
    endpoint: "https://mcp.example/mcp",
    accessToken: "synthetic-access-token",
    fetchImpl
  });
  assert.deepEqual(report.tools, ["group.health", "compute_capabilities", "compute_get_job"]);
  assert.deepEqual(report.group_health, HEALTH);
  assert.equal(report.authenticated, true);
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.map(item => JSON.parse(item.init.body).method), [
    "initialize", "notifications/initialized", "tools/list", "tools/call"
  ]);
  assert.equal(JSON.parse(requests[3].init.body).params.name, "group.health");
  assert.ok(requests[0].init.headers.accept.includes("application/json"));
  assert.ok(requests[0].init.headers.accept.includes("text/event-stream"));
  assert.equal(requests[0].init.headers["MCP-Protocol-Version"], undefined);
  for (const request of requests.slice(1)) {
    assert.equal(request.init.headers["MCP-Protocol-Version"], "2025-03-26");
  }
});

test("rejects missing credentials before making a network request", async () => {
  let called = false;
  await assert.rejects(() => runReadOnlySmokeTest({
    endpoint: "https://mcp.example/mcp",
    accessToken: "",
    fetchImpl: async () => { called = true; }
  }), /access token is required/);
  assert.equal(called, false);
});

test("fails closed on authentication errors without exposing the token", async () => {
  const token = "synthetic-access-token";
  const { fetchImpl } = createFetch();
  const failingFetch = async (url, init) => {
    if (JSON.parse(init.body).method === "initialize") return response({ error: "unauthorized" }, 401);
    return fetchImpl(url, init);
  };
  await assert.rejects(
    () => runReadOnlySmokeTest({ endpoint: "https://mcp.example/mcp", accessToken: token, fetchImpl: failingFetch }),
    error => !error.message.includes(token) && /HTTP 401/.test(error.message)
  );
});

test("rejects any unexpected or mutating tool in the advertised tool set", async () => {
  const { fetchImpl } = createFetch({ tools: ["group.health", "group.jobs.create"] });
  await assert.rejects(
    () => runReadOnlySmokeTest({ endpoint: "https://mcp.example/mcp", accessToken: "synthetic-access-token", fetchImpl }),
    /unexpected tool set/
  );
});

test("rejects unhealthy GROUP state, including dispatch enabled", async () => {
  for (const health of [
    { ...HEALTH, status: "degraded" },
    { ...HEALTH, dispatch_enabled: true },
    { ...HEALTH, service: "unexpected-service" }
  ]) {
    const { fetchImpl } = createFetch({ health });
    await assert.rejects(
      () => runReadOnlySmokeTest({ endpoint: "https://mcp.example/mcp", accessToken: "synthetic-access-token", fetchImpl }),
      /GROUP health contract/
    );
  }
});

test("rejects redirects instead of forwarding the bearer token", async () => {
  const { fetchImpl } = createFetch();
  const redirectFetch = async (url, init) => {
    if (JSON.parse(init.body).method === "initialize") return new Response(null, {
      status: 302,
      headers: { location: "https://attacker.example/collect" }
    });
    return fetchImpl(url, init);
  };
  await assert.rejects(
    () => runReadOnlySmokeTest({ endpoint: "https://mcp.example/mcp", accessToken: "synthetic-access-token", fetchImpl: redirectFetch }),
    /HTTP 302/
  );
});
