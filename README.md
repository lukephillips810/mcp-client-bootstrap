# MCP Client Bootstrap

A reference installer for registering a local diagnostic MCP server with Claude Code or Codex. It keeps credentials out of client command arguments, pins runtime files by content and restores prior configuration when setup fails.

```text
explicit endpoint → connection checks → pinned local runtime → native client registration
                              failure → guarded configuration rollback
```

## Build and test

Node 22.14+ on macOS/Linux:

```sh
npm install
npm test
```

The tests start loopback-only synthetic HTTP servers and fake client executables inside temporary directories. They do not touch your real client settings. Runtime code uses Node built-ins; TypeScript and Node types are development dependencies. This package is distributed as source on GitHub, not as a published npm command.

## Install a real diagnostic connection

After building, supply an explicitly selected compatible endpoint:

```sh
node dist/cli.js init --client both --endpoint https://example.com/mcp
node dist/cli.js doctor
```

Replace the example URL with your own endpoint. The CLI prompts for a key without echoing it. Noninteractive callers can supply `MCP_BOOTSTRAP_API_KEY` through their secret manager; never put it in command arguments or commit a settings file. `MCP_BOOTSTRAP_HOME` changes the private state directory. Registration uses the name `mcp_bootstrap`; existing unrelated entries are refused.

**Init modifies the selected clients' user-level MCP registration.** Restart existing client sessions afterward. To disconnect, use `claude mcp remove --scope user mcp_bootstrap` and/or `codex mcp remove mcp_bootstrap`. Remove local bootstrap state only after no client uses it; revoke the server key separately.

## Code map

| Module | Classification | Significance |
| --- | --- | --- |
| `connection.ts` | Transport boundary | HTTPS/loopback URL policy, no redirects, bounded response bodies, finite timeouts and sanitized failures. |
| `storage.ts` | Credential/runtime storage | Restrictive POSIX modes, atomic settings replacement, content-pinned runtime copies. |
| `hosts.ts` | Client adapter | Native CLI registration and explicit configuration inspection. |
| `setup.ts` | Transaction workflow | Setup lock, preflight, local runtime smoke check, guarded rollback and doctor. |
| `server.ts` | Stdio diagnostic | Exposes only `mcp_bootstrap_connection_status`; rejects arbitrary tool arguments. |
| `test/` | Integration tests | Disposable clients, synthetic server, failed setup, redirects, wrong keys and symlinks. |

## Supported endpoint profile

This intentionally narrow diagnostic supports stateless HTTP JSON responses for MCP protocol `2025-06-18` with an explicit bearer key. Initialization is followed by the initialized notification and authenticated tool discovery; anonymous discovery must be rejected. It never invokes a remote tool. Stateful session IDs, SSE response bodies, OAuth and remote-tool proxying are not supported. A backend may be a valid MCP server and still fall outside this profile.

The local server is a connection diagnostic, not a full proxy. Credentials are stored in a mode-0600 local file, not an encrypted OS keychain. Use a trusted user account and storage parent directories. Rollback compares observed post-write bytes and avoids overwriting later changes it detects; native CLI writes are not a multi-process transaction, so do not edit client settings concurrently with setup. Host command/config conventions can evolve; the current suite uses mock clients, not a claim of fresh real-client compatibility across versions.

## Origin

Generalized from an application installer. Routing-specific probes were replaced by initialization and discovery; product endpoints, database clients and real credentials are absent. The setup/storage mechanisms and isolated failure tests preserve the original engineering focus.

## Use as an agent skill

Clone this repository into a directory named after the repository, then place that directory in your agent's supported skills location. The root `SKILL.md` contains the entrypoint; keep its supporting files together. Alternatively, point an agent directly at `SKILL.md` for a single task. No global hooks or settings are installed automatically.

## License

MIT. See [LICENSE](LICENSE). All examples use synthetic data.
