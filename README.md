# Switchyard

Mission control for Claude Code when you run 10-50 subagents across many git worktrees.

Two parts:
- **Status line** (`scripts/hud.mjs`): model, branch, cost, context bar, tool counts, todos, worktrees, running agents.
- **TUI** (`scripts/switchyard.mjs`, `/switchyard:watch`): full-screen, interactive, black + Claude orange.

## TUI layout
```
✻ switchyard │ model │ repo main │ sessions · worktrees │ ctx bar │ working · waiting · done · failed
needs you  ✗ failed agents   ? sessions waiting for your reply   ✓ worktrees ready to merge
─────────────────────────────────────────────────────────────────────────────
⎇ worktree  n/m live         │ [1 summary] 2 trace 3 diff 4 merge
● session                    │ selected item
 └ ✻ agent  12m04s           │
   └ ✓ sub-agent             │
```
- Left pane: every session in every worktree of the repo (last 24h), with the agents each one started nested beneath it. `w` switches between grouping by worktree and the plain hierarchy.
- **1 summary**: outcome card. Goal, Haiku summary (Done / Now / Risk), blockers, done / now / next from the todos, files changed (+/-), test results, child agents, final result.
- **2 trace**: the full chat. YOU / CLAUDE / TOOL / NOTE turns with timestamps; each tool call shows its arguments, a `→` result line and its duration. `[ ]` moves between steps, `enter` expands one (full input JSON and output), `t` hides tool calls for a chat-only view, `?` searches, `n/N` jump to the next/previous match, `f` follows live.
- **3 diff**: the selected item's worktree: commits not yet in the base branch, files changed, uncommitted files, coloured patch.
- **5 graph**: loop mode state (see below).
- **6 timeline**: every session and agent as a swimlane on one time axis (━ agents, ═ sessions), coloured by state, with live spinners and durations.
- **4 merge**: every worktree with its state (ready / working / uncommitted / empty), commits ahead/behind, agent count. `enter` on a `ready` row merges it with `--no-ff` after you press `y`; the merge is aborted automatically if it conflicts.

Keys: `↑↓/jk` select · `1-6/tab` view · `PgUp/PgDn/space/g/G` scroll · `a` attention only · `/` filter · `s` summarize now · `S` scope repo/current session · `z` zoom (hide tree) · `r` refresh · `esc` back to main chat · `q` quit.

## Loop mode (`/switchyard:loop <task>`, skill `loop`)
Runs a task as a measured graph: baseline first, map into nodes (one output + one check each), stop for your approval, fan nodes out to subagents (worktrees for writers, max 8 parallel), gate every node on evidence, keep a change only if the metric improved, revert and log dead ends otherwise, 3 attempts then blocked, resume from `.loop/progress.md`.
State lives in `.loop/` (graph, baseline, checks, deadends, progress). TUI tab **5 graph** shows baseline → current with ▲▼, nodes by stage with check verdicts and the live agent per node (`node:<id>` in the agent description), dead ends, and rules learned. Blocked nodes and graphs awaiting approval appear in the needs-you bar.
Built on the experiment rules of Karpathy's autoresearch and the graph prompt by slash1s; reworded and adapted.

## Credential masking
Everything shown in the TUI or sent to Haiku passes through a masker first: bearer/basic tokens, Anthropic/OpenAI/GitHub/GitLab/Slack/Stripe/npm/Hugging Face keys, AWS and Google keys, JWTs, passwords in URLs (including ones containing `/`), `*_TOKEN=` / `*_PASSWORD=` / `*_API_KEY=` style assignments, JSON fields such as `"password"`, `--password` flags, and PEM private keys. Secrets show as `••••`.

## Haiku summaries (low token use)
- Only for the item you have selected, only on the summary tab.
- Only when its transcript has changed since the last summary, at most once every 90s per agent.
- Finished agents are summarized once and cached in `~/.cache/switchyard/` across restarts.
- One request at a time, via `claude -p --model claude-haiku-5-5`, run from a temp dir so it does not show up in your repo's sessions.
- Off: `SWITCHYARD_AI=0` or `--no-ai`. Model: `SWITCHYARD_MODEL`.

## Install
```
/plugin marketplace add <path or git repo containing switchyard>
/plugin install switchyard
/switchyard:setup     # status line
/switchyard:watch     # opens TUI in a tmux split, or prints the command
```
Or run directly in a second terminal at the repo root: `node /path/switchyard/scripts/switchyard.mjs`

Options: `--since <hours>` (default 24), `--cwd <repo>`, `--no-ai`, `--once --width W --height H --view trace --select N` (render one frame for debugging).

## How it reads data
Read-only. Parses `~/.claude/projects/<slugged worktree path>/<session>.jsonl` and `<session>/subagents/*.jsonl` (inline sidechain entries from older Claude Code versions are also supported). Agent launches are matched to subagent transcripts by prompt. Background agents finish when their completion notice arrives or their transcript goes idle after a final reply. Todos come from `TodoWrite` or `TaskCreate/TaskUpdate`.

Requires Node 18+ and git. No npm dependencies.

## Develop
`node --test tests/*.test.mjs` runs unit tests (masking, layout, transcript parsing, notifications) and an end-to-end test that builds a fixture repo with a worktree, sessions, a subagent and a `.loop/` graph, then renders every view. CI runs it on Ubuntu and macOS with Node 18, 20 and 22.

## Related
[scasella/claude-flightdeck](https://github.com/scasella/claude-flightdeck) is a Claude Code mod with a live pane for one session (permission checks, cost, rate limits). Switchyard covers the whole fleet across sessions and worktrees: chat traces, summaries, diffs, merges and loop mode.
