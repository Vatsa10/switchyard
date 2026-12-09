---
description: Open the switchyard TUI (agents, chat trace, summaries, diffs, merges) in a split pane
allowed-tools: Bash
---
Open the switchyard TUI for this repo.

1. Script path: `${CLAUDE_PLUGIN_ROOT}/scripts/switchyard.mjs`.
2. If `$TMUX` is set, run: `tmux split-window -h -l 55% -c "$PWD" "node ${CLAUDE_PLUGIN_ROOT}/scripts/switchyard.mjs $ARGUMENTS"` and say it opened on the right.
3. Otherwise, do not run it. Print this one-liner for the user to run in a second terminal in this repo, and suggest adding it as an alias:
   `node ${CLAUDE_PLUGIN_ROOT}/scripts/switchyard.mjs`
   alias: `alias sy='node ${CLAUDE_PLUGIN_ROOT}/scripts/switchyard.mjs'`
