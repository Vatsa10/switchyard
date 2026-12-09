# Switchyard

Mission control for Claude Code when you run 10-50 subagents across many git worktrees.

**[▶ Try the TUI in your browser](https://vatsa10.github.io/switchyard/)**: click sessions and subagents to open their chat, switch tabs, use the keys.

[![switchyard TUI: a session fanning out to background subagents in worktrees, with permission checks waiting, a failed agent, a timeline and a worktree ready to merge](docs/switchyard.gif)](https://vatsa10.github.io/switchyard/)

*Recorded from the real TUI on a fictional repo; `node docs/demo/make-demo.mjs` rebuilds the GIF and the browser page (`docs/index.html`).*

Three parts:
- **Pane** (`hooks/`, a Claude Code mod): a band above the prompt and a pane beside the transcript for the session you are in: context, cost, rate limits, agents, and what needs you. It also keeps a live file the TUI reads.
- **Status line** (`scripts/hud.mjs`): model, branch, cost, context bar, tool counts, todos, worktrees, running agents.
- **TUI** (`scripts/switchyard.mjs`, `/switchyard:watch`): full-screen, interactive, black + Claude orange, across every session and worktree of a repo.

## Full TUI inside Claude Code
`/switchyard:watch` opens the whole TUI (tree, all 6 tabs, every key) beside the chat, inside Claude Code: no second terminal, no tmux. The prompt stays Claude Code's own and stays in view, so chatting, copy, undo and image paste work as always.

- **Click** a session or subagent in the tree to open its chat (the trace tab); click a tab label to switch tabs. **Hover** a row or tab for a hint of what a click does.
- **Message a chat**: every chat ends in an orange `› message …` bar. Click it (or press `i`) and Claude Code's own prompt becomes the box: for a subagent it is filled with `@that-agent `, so paste (long pastes collapse as usual), images, undo and copy all work as always. The message goes to that agent; the main chat adds it to its task list. For a chat in another session, the TUI's own input line sends it there (that session's pane delivers it).
- **Keys**: click the TUI to give it the keys; **Esc** gives them back to the prompt. Claude Code keeps Tab there, so switch tabs with `1`–`6`. **q** quits the TUI.
- `/switchyard:watch full` gives it the whole window; `/switchyard:watch close` closes it.

### @agent mentions
In the main prompt, `@` offers this session's subagents (running, finished, and from before a resume) by name, e.g. `@eval-runner`. `@eval-runner add the k^3 eval` sends `add the k^3 eval` to that agent (resuming it if it had finished), and the main chat is asked to add it to its task list so it is tracked. A finished agent is matched from the session's own `subagents/*.meta.json`.

While the TUI is open nothing else is drawn above the prompt. While switchyard is loaded the status line under the prompt (claude-hud or any other) is hidden, because the band above the prompt shows the same; turn that off with the `hideStatusLine` option.

**Resumed sessions** (`claude --resume`, `claude --continue`): the plugin loads in them like in any session, so `/switchyard:watch` works right away. To have it open by itself on every start and resume, set `watchOnStart`:
```
/plugin configure switchyard@<marketplace>     # watchOnStart: true
```
Opened by itself it docks beside the chat, like `/switchyard:watch`.

Under the hood the mod runs `node scripts/switchyard.mjs --serve` for the session: key and size messages go in as JSON lines on stdin, styled frames come out as JSON lines on stdout, and the pane draws them.

## Pane (in-session)
Loads with the plugin. It only watches: every hook passes the event on unchanged and does its own work afterwards, unawaited, so it never blocks, changes or delays a tool call, prompt or agent. If any of its hooks fails, the pane and band draw nothing from then on and Claude Code carries on as usual.

Band above the prompt (at most 6 rows):
```
✻ haiku-5-5 · ctx █░░░░░░░░░ 5% · $0.01 · 7d 16% ↻118h20m
agents 0 running · 0 waiting · 1 done · 0 failed · turn 8s, 0 edits
◆ Bash  touch /tmp/switchyard-demo-perm.txt  waiting 4s
⎇ agent/demo  ready to merge (1 ahead)
```
Row 1: model, context bar, cost, rate limits with time to reset. Row 2: agents running · waiting · done · failed. Then what needs you: permission checks waiting on you (amber, with how long), failed agents (red), worktrees ready to merge (green; read from git every 5s).

`/switchyard:pane` docks the same beside the transcript, plus one line per agent (status, description, context, elapsed) and the last 8 log lines. `/switchyard:pane close` closes it. Options (`/plugin configure switchyard@<marketplace>`): `openOnStart` (default false), `liveFile` (default true), `watchOnStart` (default false: open the full TUI on start and resume), `hideStatusLine` (default true).

### Live file
`~/.cache/switchyard/live/<sessionId>.json` (or under `$XDG_CACHE_HOME`), written atomically (temp file, then rename), at most twice a second and only when something changed, plus a heartbeat every 2 minutes. Text in it passes through the same credential masker as the TUI (`scripts/redact.mjs`). Files older than 24h are removed when a session starts. Schema version 1:
```
{ v: 1, sessionId, cwd, updatedAt, model, effort, mode,
  context: { tokens, window, pct, compactions }, cost: { usd },
  limits: [{ kind, pct, resetsAt }],
  pending: [{ id, tool, summary, since, agentId? }],      // permission checks waiting on you
  agents: [{ toolUseId, agentId?, desc, type, status, startedAt, endedAt?, ctx, out, steps }],
  turn: { running, startedAt, edits, errors },
  recent: [ last 20 short log lines ] }
```
The TUI reads live files no more than 10 minutes old and of version 1: pending checks lead its needs-you bar and show on the session's summary tab, its header shows real cost and rate limits, and a live agent status beats an inferred one. Without a live file it falls back to the transcripts.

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
/plugin install switchyard --marketplace Vatsa10/switchyard
/switchyard:setup     # status line
/switchyard:watch     # opens TUI in a tmux split, or prints the command
/switchyard:pane      # pane beside the transcript
```
From a local clone: `/plugin marketplace add <clone>` then `/plugin install switchyard@switchyard-dev`; `/reload-plugins` picks up edits.
Or run directly in a second terminal at the repo root: `node /path/switchyard/scripts/switchyard.mjs`

Options: `--since <hours>` (default 24), `--cwd <repo>`, `--no-ai`, `--once --width W --height H --view trace --select N` (render one frame for debugging).

## How it reads data
Read-only. Project folders under `~/.claude/projects/` are found by the `cwd` their transcripts record (cached by folder name and mtime), so sessions started in a subfolder and folders whose long names Claude Code shortened with a hash are found. It parses `<session>.jsonl` and `<session>/subagents/*.jsonl` (inline sidechain entries from older Claude Code versions are also supported). Agent files are linked to their launch by `toolUseId` in `agent-*.meta.json`, by prompt as a fallback. Todos come from `TodoWrite` or `TaskCreate/TaskUpdate`.

Parsing runs in a worker thread, so keys never wait on it. Where recursive `fs.watch` works (macOS, Windows, Linux on Node 20+) a transcript is re-read only after a change event, with a full sweep every 30s; elsewhere every file is checked each second. The screen rewrites only lines that changed.

### Measured vs. inferred
- Measured (pane / live file): permission checks waiting, agent spawns and reports, steps, context, cost, rate limits, compactions, turns.
- Measured (transcripts): tool calls and results, background-agent notifications (`<task-notification>`, read from the queue entries), worktree path and branch, cost (`cost-state`).
- Inferred: a background agent with no notification is shown as `done (inferred)`, dim, once no tool call waits for a result, its file has not changed for 120s and its parent has moved past the launch. A live status or a real notification always wins.
- Context % from transcripts assumes a 200k window, or 1M once a session passes 200k tokens; the live file gives the exact window.

### Known limits
- A session with no live file (pane off, older sessions) shows no pending permission checks, and no rate limits.
- A background agent killed without a notification stays `done (inferred)` rather than failed.
- The live file's heartbeat is 2 minutes and readers drop it after 10, so a session that exited uncleanly can show stale pending checks for up to 10 minutes.
- The pane's ready-to-merge rows check `ahead` and a clean tree only; the TUI also waits for that worktree's agents to finish.

Requires Node 18+ and git. No npm dependencies.

## Develop
`node --test tests/*.test.mjs` runs unit tests (masking, layout, transcript parsing from real entry shapes, notifications, live files, the pane's reducer and throttled writer, the parser worker) and end-to-end tests that build fixture repos and render every view. CI runs it on Ubuntu and macOS with Node 18, 20 and 22. `claude plugin test .` runs the pane's drawing tests and `claude plugin validate .` checks the manifest and hooks module.

## Related
[scasella/claude-flightdeck](https://github.com/scasella/claude-flightdeck) is a Claude Code mod with a live pane for one session (permission checks, cost, rate limits). Switchyard covers the whole fleet across sessions and worktrees: chat traces, summaries, diffs, merges and loop mode.
