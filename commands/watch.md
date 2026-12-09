---
description: Open the full switchyard TUI (agents, chat trace, summaries, diffs, merges) inside Claude Code ("close" closes it)
argument-hint: "[close]"
allowed-tools: Bash
---
The switchyard plugin's hooks answer this command themselves by opening the TUI in a full-window pane, so this text only reaches you when they are not loaded.

1. Script path: `${CLAUDE_PLUGIN_ROOT}/scripts/switchyard.mjs`.
2. If `$TMUX` is set, run: `tmux split-window -h -l 55% -c "$PWD" "node ${CLAUDE_PLUGIN_ROOT}/scripts/switchyard.mjs $ARGUMENTS"` and say it opened on the right.
3. Otherwise, do not run it. Tell the user that `/reload-plugins` loads the in-session TUI, or to run this in a second terminal in this repo:
   `node ${CLAUDE_PLUGIN_ROOT}/scripts/switchyard.mjs`
