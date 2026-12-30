# Connect an MCP Client

With Node.js 20 or later, run `npx -y agenthaven@latest connect` to
configure detected clients, or use `agenthaven connect cursor codex gemini` to
select clients explicitly if AgentHaven is already installed. Use
`agenthaven connect --list` to check their connection status. The desktop app
configures detected clients automatically by default.

For manual setup, use the stdio examples below. Merge the entry into your
existing configuration and restart the client. Choose a distinct `--agent` name
for each client sharing your board.

AgentHaven starts with the core tools. Ask the client to call `enable_tools`
when it needs more. If the client does not refresh its tool list during a
session, append `"--tools", "all"` to the launch arguments to expose every
profile at startup.

On Windows, if the client cannot launch the `npx` shim, use `"cmd"` as the
command and prepend `"/c", "npx"` to the args in the examples below.

## Codex

Add this entry to `~/.codex/config.toml`.

```toml
[mcp_servers.agenthaven]
command = "npx"
args = ["-y", "agenthaven@latest", "mcp", "--agent", "codex"]
startup_timeout_sec = 120
```

If you already have a local checkout, you can launch it directly. Replace the
Codex entry above with this one and use the absolute path to your checkout.

```toml
[mcp_servers.agenthaven]
command = "node"
args = ["/path/to/AgentHaven/bin/agenthaven.js", "mcp", "--agent", "codex"]
```

In the Codex CLI, use `/mcp` to check that AgentHaven's tools are available.
AgentHaven prompt discovery as slash commands was not verified in Codex. To run
a workflow, ask in plain language, such as asking Codex to show the AgentHaven
board status. See the [Codex MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).

## Gemini CLI

For MCP tools, board context and file-claim/progress hooks, install the extension:

```sh
gemini extensions install https://github.com/laaielichter/AgentHaven --ref gemini-extension
```

That branch holds the latest release. For a local checkout, build the extension with `node scripts/gemini-extension.js ../agenthaven-gemini-extension`, then run `gemini extensions install ../agenthaven-gemini-extension` (use a new output directory).

See [The Gemini CLI extension](../../README.md#the-gemini-cli-extension) for setup, including removing an older manually configured server before using the extension. If you only want MCP tools (no hooks), add the server under `mcpServers` in `~/.gemini/settings.json`.

```json
{
  "mcpServers": {
    "agenthaven": {
      "command": "npx",
      "args": ["-y", "agenthaven@latest", "mcp", "--agent", "gemini"]
    }
  }
}
```

Check the connection and discovered prompts with `/mcp`. According to the
[Gemini CLI MCP guide](https://geminicli.com/docs/tools/mcp-server/#mcp-prompts-as-slash-commands),
Gemini CLI can invoke discovered MCP prompts by name. For example, use `/next`
if it appears under AgentHaven's prompts.

## Qwen Code

Run `agenthaven connect qwen` to write the user-level MCP configuration to
`~/.qwen/settings.json` (preserving other settings and servers). To configure
it manually, merge this entry into the existing `mcpServers` object:

```json
{
  "mcpServers": {
    "agenthaven": {
      "command": "npx",
      "args": ["-y", "agenthaven@latest", "mcp", "--agent", "qwen"]
    }
  }
}
```

Use `qwen mcp list` or restart Qwen Code and check `/mcp`. Qwen Code's own
MCP policies still apply; see the [Qwen Code MCP guide](https://qwenlm.github.io/qwen-code-docs/en/users/features/mcp/).
AgentHaven changes only the user-level entry. To remove it, run
`agenthaven connect --off qwen`.

## Cursor

Use `~/.cursor/mcp.json` for all projects or `.cursor/mcp.json` in a specific project.

```json
{
  "mcpServers": {
    "agenthaven": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "agenthaven@latest", "mcp", "--agent", "cursor"]
    }
  }
}
```

Check that AgentHaven is enabled in Cursor's MCP settings. The
[Cursor MCP documentation](https://cursor.com/docs/mcp) lists prompt support.
If AgentHaven's prompts do not appear in your client, ask in plain language,
such as asking the agent to use AgentHaven to find the next task.

## Over HTTP, with a URL

Some agents take a URL instead of a command: agent frameworks, IDEs, SDKs in other
languages. While `agenthaven serve` or the desktop app runs, the same tools are at
`/mcp` on the dashboard's address:

```text
http://127.0.0.1:4777/mcp?agent=codex
```

`agenthaven config --http --agent codex` prints the entry. For example:

```sh
claude mcp add --transport http agenthaven "http://127.0.0.1:4777/mcp?agent=claude-code"
qwen mcp add --transport http agenthaven "http://127.0.0.1:4777/mcp?agent=qwen"
```

| In the URL | Meaning |
|---|---|
| `agent=` | The agent's name on the board. Give each agent its own: every connection with one name is the same agent, with the same claims |
| `workspace=` | Another board than `default` |
| `tools=` | Tool profiles to start with, such as `code,review` or `all` |

The header `X-AgentHaven-Agent` works too, for clients that set headers instead of a query.
The endpoint listens on this computer only, refuses requests from web pages, and never lets an agent use the name of a person.
The desktop app picks a free port at each start, so use `agenthaven serve` when a URL must stay the same.

## Protocol versions

AgentHaven speaks MCP `2026-07-28` (no session, every request on its own, `server/discover`,
`subscriptions/listen`) and the versions before it (`2025-11-25`, `2025-06-18`, `2025-03-26`,
`2024-11-05`), over stdio and over HTTP. The client picks; nothing needs to be set.

## Without MCP

Any agent that can read and append files can use the same board through
WORKBOARD.md. See the [command reference](workboard.md) for setup, examples and
real success/refusal messages.
