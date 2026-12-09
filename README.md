# switchyard

Mission control for Claude Code fan-out: every session, subagent and worktree of a repo in one place, with what needs you first.

**[▶ Try it in your browser](https://vatsa10.github.io/switchyard/)**

[![switchyard TUI: a session fanning out to subagents in worktrees, with permission checks waiting, a failed agent and a worktree ready to merge](docs/switchyard.gif)](https://vatsa10.github.io/switchyard/)

<sub>The real TUI on a fictional repo. `node docs/demo/make-demo.mjs` re-records it.</sub>

## Install

At the Claude Code prompt:

```
/plugin install switchyard --marketplace Vatsa10/switchyard
```

Requires Node 18+ and git. No npm dependencies.

## Use

| Where | How |
|---|---|
| Inside Claude Code | `/switchyard:watch` opens the TUI full screen with a chat box under it. Esc (or `dock`) puts it beside the chat, where Claude Code's prompt takes images. `close` closes it |
| Above the prompt | A band shows context, cost, rate limits, agents and what needs you. It's on by default |
| A second terminal | `node scripts/switchyard.mjs` at the repo root |
| Status line | `/switchyard:setup` |

## What you get

- **Needs-you bar**: permission checks waiting on you (with how long), failed agents, worktrees ready to merge.
- **One tree** of every session and the agents it launched, nested, across all worktrees.
- **Six tabs per agent**: summary, trace (its chat), diff, merge, graph, timeline.
- **Talk to any agent**: type in the chat box under the TUI to message the selected chat, or `@agent-name` in the prompt. Enter sends (even while Claude is working); the box grows with each line; type `/` for every command, skill and plugin command, as in Claude Code's prompt (Enter or Down picks one, shown in blue; Enter again runs it, errors show in the TUI); `@file`, `@file#L10-20` and `@folder/` attach what Claude Code's prompt attaches (read with the Read tool, so your deny rules hold); an image you copy while it's open is offered as **📎 attach copied image** (or use **Paste image**), and Enter sends it alone or with text. Claude Code gives plugins no paste event, so Cmd+V of an image goes to the prompt in dock mode, and an image reaches Claude as a file it reads. Replies show in the trace, drawn like Claude Code's transcript. A message to an agent is also added to the main chat's tasks.
- **Open files**: Cmd+click a file name (Ctrl+click off macOS), or double-click it, and it opens in your editor (`SWITCHYARD_EDITOR`, default `code`). Cmd+click needs a terminal with links (VS Code, Cursor, iTerm2, Ghostty, WezTerm, kitty); in VS Code's terminal the file opens in that window. Double-click works in any.
- **Learning pane** (`/switchyard:pane`): from every earlier session of the project (read once, deterministically) and after each turn (facts sorted by rules first, then a small model sharpens them), it notes what worked, what failed, where you redirected Claude, decisions made and what's still open. Keep or drop each one (`/switchyard:learn auto` keeps them at once); kept lessons go to Claude in full with your next message, to new subagents, and to new sessions in the project. Plus the session's goal with its todo progress, and a trend of errors, redirects, retries and tests.
- **Resizable**: drag the pane's `│` edge (or the docked TUI's) to make it wider or narrower, up to the 45% Claude Code allows; the width is kept.
- **Panel below the prompt**: model, context, cost, limits, goal and agents where the status line sits; `/switchyard:panel` shows or hides it.
- **Live numbers**: real cost, context and rate limits from the session, credentials masked everywhere.
- **Loop mode**: `/switchyard:loop <task>` runs a task as a measured, gated graph of subagents.

## Keys

| Key | Action |
|---|---|
| `↑` `↓` / `j` `k`, click | select a session or agent (in full screen, click the TUI first to give it the keys) |
| `1`–`6` | summary · trace · diff · merge · graph · timeline |
| `i`, or click the message bar | message the selected chat (Enter sends · Shift/Alt+Enter or `\`+Enter new line) |
| `enter` | trace: expand a step · merge: merge the worktree (asks first) |
| `[` `]` | move step by step in the trace |
| `/` · `?` `n` `N` | filter the tree · search the trace |
| `a` · `w` · `S` | needs-you only · tree or group by worktree · scope repo/session |
| `s` · `t` · `f` · `z` | summarize with Haiku · hide tools · follow · zoom |
| `esc` · `q` | back to the main chat · quit |

## Options

Set with `/plugin configure switchyard@<marketplace>`:

| Option | Default | |
|---|---|---|
| `watchOnStart` | `false` | open the TUI on every start and `claude --resume` |
| `panel` | `true` | show the panel (context, cost, limits, agents) under the prompt in the status line's place; `/switchyard:panel [on\|off]` toggles |
| `openOnStart` | `false` | open the small pane on start |
| `liveFile` | `true` | write the live file the TUI reads |

Terminal flags: `--since <hours>` (default 24), `--cwd <repo>`, `--no-ai`. Env: `SWITCHYARD_EDITOR` (default `code`), `SWITCHYARD_AI=0`, `SWITCHYARD_MODEL`.

## How it works

- **Reads, never writes your project.** It parses Claude Code's transcripts under `~/.claude/projects/` for every worktree of the repo, finding folders by the `cwd` they record.
- **Live file.** The plugin writes `~/.cache/switchyard/live/<sessionId>.json` (schema v1), masked, at most twice a second. It holds pending permission checks, agents, cost and limits.
- **Watches, and adds only lessons.** The in-session hooks never block or delay a tool call, prompt or agent. They add one thing: lessons you kept, as context on your next message, a new subagent's prompt and a new session's start. After each turn one small-model call writes the lessons, saved in `~/.cache/switchyard/lessons/`. If a hook fails, the pane draws nothing and Claude Code carries on.
- **Measured vs. inferred.** A background agent with no completion notice shows as dim `done (inferred)`, and only once it's quiet and its parent has moved on. A live status or a real notice always wins.
- **Fast.** Parsing runs in a worker thread, files are re-read on `fs.watch` events, and the screen redraws only changed lines.

<details>
<summary>Known limits</summary>

- Sessions without the plugin loaded show no pending permission checks or rate limits.
- An agent killed without a notice stays `done (inferred)`.
- A session that exits uncleanly can show stale pending checks for up to 10 minutes.

</details>

## Develop

```
node --test tests/*.test.mjs   # unit and end-to-end tests
claude plugin test .           # pane drawing tests
claude plugin validate .       # manifest and hooks module
```

From a clone: `/plugin marketplace add <clone>`, `/plugin install switchyard@switchyard-dev`, then `/reload-plugins` after edits. CI runs on Ubuntu and macOS with Node 18, 20 and 22. See [CHANGELOG.md](CHANGELOG.md).

<sub>Loop mode builds on the experiment rules of Karpathy's autoresearch and the graph prompt by slash1s, reworded and adapted.</sub>
