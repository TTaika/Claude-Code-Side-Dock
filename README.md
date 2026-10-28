# Claude Code Side Dock

A Claude Code mod (plugin name `agent-dock`) that docks a side pane titled "Agents" next to your session. The pane shows:

- the main task and a progress bar with an ETA
- every subagent (helper) with its last tool and model
- context-window fill
- "Key findings": short notes Claude records for you through an `mcp__agent-dock__note_finding` tool (kinds: assumption, design, surprise, risk, idea)

It also registers a `/agent-dock` slash command that toggles the pane. If the pane cannot be placed, it shows a toast pointing to that command.

## Install

1. Clone this repo somewhere, e.g. `~/.claude/mods/agent-dock`.
2. Point Claude Code at it by adding the directory to `CLAUDE_CODE_PLUGIN_DIRS` (in the `env` block of `~/.claude/settings.json`, or in your shell environment).
3. Restart Claude Code.

The mod entry point is `hooks/register.tsx` (listed in `hooks/hooks.json`). Pure logic lives in the other files under `hooks/`; tests are in `tests/`.

## Types

The mod is typed against type definitions that Claude Code generates into `.claude-plugin/types/` (claude-code, claude-code-tools, claude-code-mcp). They are not committed here because they are large generated files; they are recreated by Claude Code, and `tsconfig.json` extends them.

## License

MIT
