# @expirygraph/mcp-server

Local stdio [MCP](https://modelcontextprotocol.io) server for ExpiryGraph. AI
agents use it to check that tokens, signed URLs, credentials and other
temporary resources will still be valid when a planned operation, workflow or
checkpoint resume needs them.

```sh
node packages/mcp-server/dist/bin.js   # after `bun run build` in the repository
```

Tools: `register_resource`, `update_resource`, `list_resources`,
`check_resource`, `validate_operation`, `validate_workflow`,
`validate_checkpoint`, `recommend_refresh`, `explain_violation`.

- One in-memory graph per process; nothing is stored on disk.
- Lifetime metadata only: tokens, keys and signed URLs are refused.
- No command execution, no network, no refresh or rotation.
- Diagnostics on stderr only, without request data.

Not published to npm yet. Full reference, Claude configuration, limits and
error codes: [docs/mcp.md](../../docs/mcp.md).

Apache-2.0.
