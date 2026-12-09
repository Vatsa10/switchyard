# Changelog

## 0.7.0 (2026-12-10)

### Added
- Learning pane: after each main turn a small model (or, without one, the turn's signals) notes what worked, what failed, your redirects, decisions and what's open. Manual mode waits for keep or drop; `/switchyard:learn auto` keeps them at once. Kept lessons reach Claude in full: context on the next message, prepended to a new subagent's prompt, and a `switchyard-lessons` block at a new session's start. Stored per project in `~/.cache/switchyard/lessons/`. The pane also shows the session's goal with todo progress and a trend.
- Panel below the prompt, in the status line's place (`panel`, default on): model, context, cost, limits, goal, lessons waiting, agents. `/switchyard:panel [on|off]`. The band above the prompt is gone.
- Chat box parity with Claude Code's prompt: `@file`, `@file#L10-20` and `@folder/` attach the file (read through the Read tool, so deny rules hold) or the listing; the trace shows your message as typed, images as `[Image #n]`. An image alone sends.

- Learning from day one: at session start every earlier transcript of the project is read once, oldest first, through a deterministic pass (no model): redirects, retries that worked, calls that kept failing, failing tests; offered as pending lessons, and the trend starts from that history. A transcript is not read again until it changes.
- Deterministic before the model: each turn's facts (errors, retries, redirect, tests, edits) are computed first; only a turn with one of them goes to the small model, which sees the facts and rule-made drafts and may only confirm, sharpen or drop them, adding a decision or open item only with a quote.
- Lessons are one line of at most 320 characters; what goes back to Claude is framed as notes that never authorize an action, within 16K characters, oldest dropped first (ideas from DeepSeek Harness's timeline and session-reference plugins).
- The pane wraps every line to its width, nothing cut, at any width you drag it to; keep / drop sit under the lesson.
- The pane says its edge can be dragged to resize it (Claude Code keeps the width, up to 45%).

- Pane: a one-line note on any lesson (it goes back to Claude with the lesson), the last turns with their errors, retries, edits and tests, each session's lessons summed up, and a nudge when todos sit unchanged. Transcripts of any size are read in pieces (no 32 MB cap).
- Panel: the effort level and a bar per rate limit; the goal shows without a 0/0 bar until there are todos.

### Changed
- A newly copied image is offered (**📎 attach copied image**) instead of attached unasked: copying from a browser, Slack or Finder can carry a picture.
- `hideStatusLine` is replaced by `panel`.
- The goal is the first line of your own words: pasted text and wrappers such as `<pasted_content>` are skipped. "Do not …" inside a new request is no longer taken for a redirect.

## 0.6.0 (2026-12-09)

### Added
- Images copied while the full-screen TUI is open attach to the next message (macOS, Linux, Windows), since Claude Code gives plugins no paste event.
- The tree shows agents under the session that launched them by default (`w` groups by worktree, live and recent groups first).
- After a permission prompt moves the TUI aside, its hint says "click here to go back to full screen"; the full-screen hint says to click the TUI for its keys (Tab docks the pane there).
- Chat box: grows a row per line like Claude Code's prompt; Enter sends into a running turn instead of waiting (no lost messages); `/commands` and skills run from it; **Paste image** saves the clipboard image (macOS, Windows, Linux) to the session's scratchpad and sends its path, which Claude reads. Full screen shows a keys hint that matches what works there.
- The trace is drawn like Claude Code's transcript: `❯` your messages, `⏺` Claude and tool calls, `⎿` results.
- An agent's chat shows the messages sent to it (SendMessage, `@agent`, the chat box) and its later replies; an agent woken by a message shows as running, and its new report replaces the old one.
- Docked, the TUI opens at the widest Claude Code allows (45%). In full screen, Esc docks it so Claude Code's prompt (with image attach) is in reach.
- `/switchyard:watch` opens full screen by default, with Claude Code's own text field under the TUI as the chat box: Enter sends to the selected chat, new lines, paste and platform editing keys work as in the prompt; replies show in the TUI's trace. `dock` puts it beside the chat.
- Chat box slash typeahead: `/` lists every command, skill and plugin command, filtered as you type, names in Claude Code's blue. Enter completes the top match, Down walks the list; Enter on a known command runs it. An unknown command or a command's printed line shows in the TUI, since full screen hides the transcript.
- Open files in your editor: Cmd+click a file name, in the pane inside Claude Code and in a terminal (OSC 8 links), or double-click (or Ctrl/Alt+click) it in the pane. In VS Code's terminal the links are `file://`, so the file opens in that window. `SWITCHYARD_EDITOR` picks the editor (default `code`, which jumps to the line).
- The standalone TUI's message line edits like the prompt: Shift/Alt+Enter or `\`+Enter for a new line, word delete, line clear.
- Landing page on GitHub Pages (docs/index.html) with the playable TUI; README rewritten.
- `/switchyard:watch` opens the full TUI beside the chat inside Claude Code, so the prompt (chat, copy, undo, image paste) stays usable; `full` gives it the whole window, `close` closes it, `q` quits. No tmux or second terminal.
- Click a session or subagent in the TUI to open its chat; click a tab label to switch tabs.
- Hover hints in the TUI pane.
- Message any chat from the TUI: the `› message …` bar under each chat fills Claude Code's prompt with `@agent `; chats in other sessions go through an inbox file that session's pane delivers. Standalone TUI: `i` opens a message line; bracketed paste keeps long pastes whole and shows them as one chip.
- `@agent` mentions in the main prompt: typeahead of this session's agents; the message goes to that agent (resuming it if needed) and the main chat adds a task for it.
- `watchOnStart` option: open the full TUI by itself when a session starts or is resumed (`claude --resume`).
- `hideStatusLine` option (default on): the status line under the prompt is hidden while switchyard is loaded. While the full TUI is open, nothing is drawn above the prompt.
- `scripts/switchyard.mjs --serve`: keys and size in, styled frames out, as JSON lines.
- README screenshot (`docs/switchyard.gif`), recorded from the real TUI on a fictional repo by `docs/demo/make-demo.mjs`.
- `docs/index.html`: the TUI playable in a browser (click rows and tabs, arrow keys, `1`–`6`), recorded from the real TUI; served by GitHub Pages.

## 0.5.0 (2026-12-09)

### Added
- In-session pane (Claude Code mod in `hooks/`): a band above the prompt and a docked pane (`/switchyard:pane`, `/switchyard:pane close`) showing model, context, cost, rate limits, agents, and what needs you: permission checks waiting, failed agents, worktrees ready to merge. It only observes and draws nothing if any of its hooks fails.
- Live file per session at `~/.cache/switchyard/live/<sessionId>.json` (schema v1), written atomically, at most twice a second, masked; old files removed at start. Options `openOnStart` and `liveFile`.
- TUI reads live files: pending permission checks lead the needs-you bar and show on a session's summary, header shows live cost and rate limits, live agent status beats inferred.
- `.claude-plugin/marketplace.json` (`switchyard-dev`) so the repo installs as a marketplace.

### Changed
- Parser matched to real Claude Code 2.1.x transcripts: background-agent notifications are read from queue entries, deduplicated, matched by `tool-use-id`, and nested agents' notifications routed to them; agent files link by `meta.json` `toolUseId`; `toolUseResult.isAsync` marks background launches; session titles come from `custom-title`; compaction summaries are hidden.
- Background agents with no notification show as `done (inferred)` when quiet for 120s with no tool call waiting and the parent has moved on.
- Project folders are found by the `cwd` their transcripts record, so subfolder sessions and hashed long folder names are found.
- TUI redraws only changed lines, parses in a worker thread, and re-reads transcripts on `fs.watch` events.
- `redact()` moved to `scripts/redact.mjs`, shared by the TUI and the pane.
- Haiku summaries run with `--no-session-persistence`.

### Fixed
- Context bar went past 100% for 1M-context sessions.
- Finished background agents showed as idle; failed ones showed the launch text as their error.
