import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const workflowPath = new URL("../../.github/workflows/amphetamin-release.yml", import.meta.url);

test("release workflow is manual-only and requires explicit production confirmation", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /^  (push|pull_request|schedule):/m);
  assert.match(workflow, /confirm_production_deploy:[\s\S]*?required: true[\s\S]*?default: ["']?no/m);
  assert.match(workflow, /github\.event\.inputs\.confirm_production_deploy == ['"]yes['"]/);
});

test("release workflow gates production behind protected environment and mainline ref", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  assert.match(workflow, /environment:\s*production/);
  assert.match(workflow, /github\.ref == ['"]refs\/heads\/main['"]/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.ok(workflow.includes("actions/checkout@11d5960a326750d5838078e36cf38b85af677262"));
  assert.ok(workflow.includes("actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020"));
});

test("release and rollback use a validated mainline commit and unique run-attempt tag", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  assert.match(workflow, /SOURCE_SHA/);
  assert.match(workflow, /\^\[0-9a-f\]\{40\}\$/);
  assert.match(workflow, /git merge-base --is-ancestor/);
  assert.match(workflow, /amphetamin-\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}/);
  assert.ok(workflow.includes("wrangler@4.169.0 deploy --tag"));
  assert.doesNotMatch(workflow, /wrangler versions deploy/);
});

test("release workflow does not print deployment credentials", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  assert.match(workflow, /CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(workflow, /echo .*CLOUDFLARE_API_TOKEN|printf .*CLOUDFLARE_API_TOKEN/);
});

test("runs source tests before the production environment approval gate", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  const preflight = workflow.indexOf("  preflight:");
  const deploy = workflow.indexOf("\n  deploy:");
  const sourceCheckout = workflow.indexOf("Check out exact source for pre-deployment tests");
  const tests = workflow.indexOf("Run AMPHETAMIN contract tests");
  const environment = workflow.indexOf("environment: production");
  assert.ok(preflight >= 0 && sourceCheckout > preflight && sourceCheckout < deploy);
  assert.ok(tests > sourceCheckout && tests < deploy);
  assert.ok(environment > deploy);
});
