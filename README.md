# Claude Code Side Dock

A Claude Code mod (plugin name `agent-dock`) that docks a side pane titled "Agents" next to your session. Tabs at the top choose the view; click one, or press its number while the pane has the focus:

- **Main**: the current task, a progress bar with an ETA, context-window fill, every subagent (helper) with its last action and model, and "Key findings": short notes Claude records for you through an `mcp__agent-dock__note_finding` tool (kinds: assumption, design, surprise, risk, idea)
- **Rules**: the standing rules you gave in the chat ("use at most 30% of the GPU") that Claude is following now. Claude keeps the list with an `mcp__agent-dock__chat_rule` tool, and gets it again after a compaction. To change it, just say so: "drop rule 2"
- **Files**: files changed and files only read this session. Only Claude's file tools are counted; edits made by shell commands are not seen
- **Usage**: rate limits with their reset times, context tokens, and the session's estimated cost

The buttons at the bottom add files to your prompt, open the app you are working on, and offer to compact when the context gets full.

The pane animates at about 15 frames a second while Claude works, drops to about 8 and then 4 when the machine cannot keep up, and does nothing while idle.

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
