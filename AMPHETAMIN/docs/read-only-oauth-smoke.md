# AMPHETAMIN authenticated read-only MCP smoke test

## Purpose

This manually dispatched GitHub Actions workflow verifies the authenticated production MCP protocol path:

`initialize → notifications/initialized → tools/list → tools/call(group.health)`

The runner allows only the three currently advertised read-only tools and invokes only `group.health`. It validates the negotiated protocol, AMPHETAMIN server identity, exact read-only tool set, and GROUP health contract including `dispatch_enabled=false`.

## Credential boundary

The workflow reads the already-authorized Cloudflare Access OAuth bearer token from the repository Actions secret:

- Secret name: `AMPHETAMIN_ACCESS_TOKEN`
- Endpoint variable: `AMPHETAMIN_MCP_ENDPOINT` (fixed to the production MCP endpoint in the workflow)

The token is passed to the Node process through the step environment and held in memory only. It is not written to files, artifacts, caches, D1, or workflow outputs. The runner does not print request headers, token values, response bodies on errors, or environment variables. Redirects are disabled so the bearer token is never forwarded to another origin.

Do not put the token in workflow YAML, repository files, issue comments, PR comments, or chat messages. Configure it only as an Actions secret through an authorized secret-management interface. Rotate/revoke it if it is exposed.

## Scope and non-goals

- Read-only MCP operations only.
- No OAuth client registration, authorization-code exchange, refresh-token exchange, or token persistence.
- No Access/OAuth policy changes, Worker deployments, D1 writes initiated by this workflow, or GROUP mutations.
- No automatic trigger on push or pull request; only `workflow_dispatch`.
- A successful workflow proves the authenticated MCP protocol call and returned GROUP health contract at the time of execution. It does not prove unrelated production behavior.

## Execution prerequisites

1. The workflow must be present on the repository default branch before GitHub permits manual dispatch.
2. The repository Actions secret `AMPHETAMIN_ACCESS_TOKEN` must contain a valid, unexpired bearer token accepted by the production AMPHETAMIN Access boundary.
3. The workflow runner must be permitted to reach the production MCP endpoint.

If the secret is absent or expired, the workflow fails closed. The connector used for repository changes does not expose GitHub's secrets-management API, so secret provisioning and workflow dispatch are not performed by this implementation.
