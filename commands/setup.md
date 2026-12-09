---
description: Install switchyard as the Claude Code status line
allowed-tools: Bash, Read, Edit
---
1. Find the hud script: run `ls -d ~/.claude/plugins/cache/*/switchyard/*/scripts/hud.mjs 2>/dev/null | sort -V | tail -1`. If empty, use `${CLAUDE_PLUGIN_ROOT}/scripts/hud.mjs`.
2. Read `~/.claude/settings.json` (create `{}` if missing) and set:
   "statusLine": { "type": "command", "command": "node <ABS_PATH_FROM_STEP_1>", "padding": 0, "refreshInterval": 1 }
   Keep all other keys. If a statusLine already exists, show it and confirm before replacing.
3. Test: `echo '{"model":{"display_name":"Test"},"workspace":{"current_dir":"'"$PWD"'"}}' | node <ABS_PATH>` and show the output.
4. Tell the user to restart Claude Code. Options via env vars in the command: SWITCHYARD_MAX_AGENTS (default 6), SWITCHYARD_NO_TOOLS=1, SWITCHYARD_NO_WORKTREES=1.
