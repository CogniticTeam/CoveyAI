# Extending Covey

**English** · [简体中文](extending.zh-CN.md)

Personal settings live in `~/.tora`. Settings for one project live in `.tora` inside that project.

Skills and plugins are managed in Covey Desktop. To write a plugin, see [Plugins](../desktop-plugins.md) (Chinese).

## Project instructions

Put a `TORA.md` or `AGENTS.md` file in your project to describe its conventions. Covey reads it at the start of every task. It also reads `CLAUDE.md`, `.cursorrules` and `.github/copilot-instructions.md`. Each file is limited to 6,000 characters by default.

## Slash commands

A slash command is a saved prompt. Create `~/.tora/commands/review.md`, or `.tora/commands/review.md` in a project:

```markdown
---
description: Review changes
---
Review these changes and focus on edge cases: $ARGUMENTS
```

Then type `/review the last commit`. A project command replaces a personal command with the same name.

## MCP servers

In Covey Desktop, open **Settings → Integrations**. Local servers (stdio) and remote servers (Streamable HTTP) both work. You can also add them to `~/.tora/config.json`:

```json
{
  "mcpServers": {
    "fetch": { "command": "uvx", "args": ["mcp-server-fetch"] }
  }
}
```

## Hooks

A hook runs your own command at a fixed point: `UserPromptSubmit`, `PreToolUse`, `PostToolUse` or `Stop`. Personal hooks go in `~/.tora/hooks.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Write",
        "hooks": [{ "type": "command", "command": "node ~/.tora/guard.js", "timeout": 10 }]
      }
    ]
  }
}
```

The command receives the event as JSON on standard input. It can answer in these ways:

| Answer | Effect |
|---|---|
| `{"decision":"allow"}`, `"deny"` or `"ask"`, with an optional `"reason"` | Decides about the action. A denial from `PreToolUse` applies even with full access |
| `{"updatedInput":{…}}` | Changes the arguments of the tool |
| `{"additionalContext":"…"}`, or plain text | Gives the model more information |
| Exit code 2 | Blocks the action. Standard error is the reason |

To make a check a condition for finishing, set `"required": true` on a `Stop` command:

```json
{ "Stop": [{ "command": "npm test", "timeout": 90, "required": true }] }
```

In Covey Desktop, `"repair": true` also hands a failed check (exit code 1) back to Covey to fix, up to three times.

Hooks in a project's `.tora/hooks.json` do **not** run until you trust that folder, because a repository you clone could contain any command.

## Custom tools

Covey Desktop loads JavaScript tools from `~/.tora/tools/*.js`:

```js
export default {
  name: 'HelloTool',
  description: 'Says hello',
  parameters: { type: 'object', properties: {} },
  async execute(args, ctx) { return 'hi'; }
};
```

Tools in a project's `.tora/tools` load only if you add the absolute path of the project to `trustProjectToolsFor` in `~/.tora/config.json`. This is separate from trusting hooks.

## Language servers

Covey finds definitions and references with its own code index. For exact results, connect a language server in `~/.tora/config.json`:

```json
{
  "lspServers": {
    ".py": { "command": "pyright-langserver", "args": ["--stdio"] },
    ".ts": {
      "command": "/path/to/typescript-language-server",
      "args": ["--stdio"],
      "initializationOptions": { "tsserver": { "path": "/path/to/typescript/lib/tsserver.js" } }
    }
  }
}
```

For TypeScript, set `tsserver.path` unless the project has TypeScript installed. If a server fails, Covey goes back to its own index and shows the reason.
