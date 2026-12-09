# Harness v2: Claude Code learns how this person works

## Why

The person wants Claude Code to learn from their own working style across every session of a project, not only
from one turn. Prior art they pointed at: DeepSeek Harness (desktop app and its timeline, stats, guards; studied in
a clone, see "Sources") and five posts on harness, loop and graph engineering. The posts agree that a failure stops
repeating only when it becomes a rule on the layer that owns it (harness: memory and walls; loop: a check that can
fail and stop rules; graph: how work is split), and that a lesson is a constraint, never a transcript. DeepSeek
Harness has strong progress, stats and guard machinery but deliberately learns nothing about the user; that part is
new here.

## Goals

1. **Working-style profile.** From every transcript of the project, by rules: the person's repeated corrections,
   standing asks, denied tools, commit habits, verbosity and interrupt patterns. Proposed only when seen in 3 or more
   sessions; the person keeps or drops each line; at most 12 lines (about 1.5 KB) go to Claude, once per session.
2. **Stuck detection, live.** The same tool call (same name, same canonical input) 3, 5 or 8 times in a row, or the
   same error seen twice, gives Claude a note in the next context (what repeated, what was already tried, "change the
   approach or ask") and shows in the pane.
3. **Lessons by layer.** Each lesson carries the layer it fixes: `never` (harness memory: a dead end not to retry),
   `check` (loop: a check that must pass before done), `split` (graph: how to cut work). Rendered and sent grouped by
   layer.
4. **Progress record and timeline.** Kept automatically: goal, tried (with outcome), known facts, next step, never
   list. Strict short reports every 15 minutes of activity, rolled up hourly, shown in the TUI timeline tab and the
   pane. No report when no tool ran since the last one.
5. **TUI views from the DeepSeek desktop.** Folded turns with category titles ("Read files and searched code"),
   one-line tool cards with an error mark, a per-turn stats table, a goal bar.

Build order: 1, 3 (stuck detection is part 2 of the list above), 2 (lessons by layer), 4, 5.

## Non-goals

- New tools Claude must call (a task tree like DeepSeek's `timeline_tasks`). Deferred: option B, added only if the
  hooks-only design falls short.
- Turning anything learned into a permission. The profile may *suggest* an allow rule; it never grants one.
- Cross-project profiles.

## Anti-goals

- A profile built from one bad afternoon: nothing below 3 sessions is proposed.
- Prompt injection through learned text: transcript text is untrusted; profile lines are written by rules from
  counts, never copied from a prompt verbatim; everything sent is framed as notes that never authorize.
- Context bloat or cache churn: the profile goes once per session (session-start context), not on every prompt.
- Nagging: a stuck note fires once per threshold crossing, not every call.

## Constraints

- Claude Code mod API only (hooks module, surface modules, `$` nouns). No new dependencies. Node 18+.
- A plugin's own `$.prompt.submit` and `$.command.run` reach none of its own hooks; the watch box feeds the harness
  directly (already in place).
- Deterministic first: rules compute facts; the small model (`$.model.complete`, `haiku`) only phrases or sharpens,
  with strict output and one repair attempt.
- Everything outside the repo: `~/.cache/switchyard/lessons/<project-slug>.*`.

## Approaches

- **A. Hooks only (chosen now).** Progress from Claude's own todos (TodoWrite / TaskCreate / TaskUpdate) and the
  transcripts; context added through `prompt.context`, `prompt.submit` context and `agent.spawn`. Native, no extra
  tokens per turn.
- **B. Tools Claude calls** (DeepSeek's task tree). More structure; Claude must remember to use them; costs tokens
  every turn. Deferred.
- **C. A now, B only if A falls short.** The person picked C.

## Design

### 1. Working-style profile (pure: `hooks/style.mjs`, tests `tests/style.test.mjs`)

Input: the slim transcript entries the streaming reader already yields, per session. Output items:
`{ id, kind, claim, sessions, evidence, lastSeen, status }` where `kind` is one of:

| kind | rule |
|---|---|
| `redirect` | person prompts that are redirects (existing `isRedirect`) grouped by the action they corrected (the tool or file of the last tool call before the prompt); claim names the pattern, e.g. "corrects new files: prefers editing existing ones" only via fixed templates per detected pattern |
| `ask` | standing asks: fixed phrase families counted per session (tests: "add tests", "run the tests"; brevity: "short", "concise", "brief"; deps: "no new dep", "don't add a dependency"; commits: "commit", "don't commit"; scope: "only", "don't touch") |
| `deny` | `tool_result` with `is_error` whose text says the person refused ("doesn't want to proceed", "denied") per tool and normalized Bash prefix (first two words) |
| `interrupt` | "[Request interrupted by user" markers: which tool was running, median seconds into the turn |
| `commit` | `git commit` in Bash inputs: count, Conventional Commits prefix share, co-author lines, whether the person asked for it in the same turn |
| `verbosity` | median person-prompt length; share of brevity asks vs "more detail" asks |
| `size` | median turns, tool calls and files edited per session |

Only items seen in ≥3 sessions are proposed; the claim is built from a template and the counts (no prompt text
copied). Items are pending until kept, always by the person: auto mode never keeps a style item. Dropped ids are never
proposed again. Stored apart from lessons (`<slug>.style.jsonl`) with their own pane section ("how you work"); a
line kept mid-session goes out once with the next prompt, then with each new session's start. *(Builder's calls.)* Fed back as one block at session start
(`prompt.context` block `switchyard-style`), at most 12 kept items, and a 3-line subset (brevity, tests,
dependencies) prepended to subagent prompts.

### 2. Stuck detection (pure in `hooks/learn.mjs`: `repeatRun`, `sameErrorTwice`; wired in `tool.call`)

- Key: tool name + input with keys deep-sorted. A run resets on a person prompt and after a successful poll-type
  call (`BashOutput`, `TaskOutput`, `Monitor`, a Bash `sleep`). Subagent calls are counted per agent.
- Thresholds 3, 5, 8: at each crossing, the `tool.call` result's context (the mod API carries context on
  `tool.call`) goes to the agent that is repeating, main or subagent, in its own loop; it carries: "Repeated N times: <tool> <summary>. Already tried: <dead ends>. Change the approach, or ask."
- Same error twice: two `is_error` results with the same tool+summary and the same first error line → the same kind
  of note, plus a `never` lesson draft.
- Shown in the pane as a warning row and counted in the turn row.

### 3. Lessons by layer

`Lesson` gains `layer: 'never' | 'check' | 'split' | null`. Rules assign it: a call that failed twice → `never`; a
"done" turn whose tests were not run while the person later reported a bug → `check`; a redirect about doing things in
one go vs separately → `split`; the model may set or change it in its JSON (`layer` key, validated). `feedText`
groups kept lessons by layer under three short headings.

### 4. Progress record and timeline

- `progress` per session: `{ goal, tried: [{ what, outcome: 'worked'|'failed' }], known: [], next, never: [] }`,
  all by rules (one pure function): `goal` the existing goal; `tried` the turns' notable tool calls with their outcome;
  `known` the kept `worked` and `decision` lessons; `next` the first open todo; `never` the kept `never` lessons.
  Shown at the top of the pane; written to `~/.cache/switchyard/lessons/<slug>.<sessionId>.progress.json` (one file
  per session, so two open sessions never overwrite each other). A new session starts clean; the pane shows the last
  session's record under "last time". *(Builder's call.)*
- Claude gets the record only after a compaction (on the next prompt), when it has just lost that state; never on
  every turn. *(Builder's call.)*
- Reports: on `turn.complete`, when 15 minutes have passed since the last level-0 report and tools ran since then,
  call the small model with the transcript excerpt since the last report and the previous summary. Output schema
  (strict, as DeepSeek's timeline): `{ "progress": [1-4 lines], "uncertainties": [0-2], "userActions": [0-2] }`, each
  line one line of at most 320 characters with no backticks; on a parse failure, one repair call with the draft and
  the error only. No tool calls since the last report: no report at all (goal 4 wins; no "No activity." entries).
  "15 minutes" is wall-clock time since the last level-0 report, checked at each main `turn.complete`. Every 4
  level-0 reports roll up into one hourly report from the child summaries alone. Per session, stored in
  `~/.cache/switchyard/lessons/<slug>.<sessionId>.reports.jsonl`, which the TUI reads. *(Builder's calls.)*
- The TUI's existing timeline tab (agent swimlanes) keeps its view and gains a "reports" section below it; tab numbers
  do not change. The pane shows the latest report. *(Builder's call.)*

### 5. TUI views (scripts/switchyard.mjs)

- Trace: closed turns fold to one line ("❯ prompt · 12 calls · 2m · ✗1"); Enter opens them. Adjacent tool calls form
  a group titled by category counts from a fixed tool-name table (read, search, edit, commands, subagents, web).
- Tool rows: icon, name, path or summary, size or diff (+a −b), a red `✗` on error.
- A stats tab (or the summary tab's lower half): per-turn rows of context tokens, output tokens, cache hit (from
  usage), tool calls, errors, retries, wall time.
- A goal bar at the top of the trace: the goal and todo progress.

## Left to the builder

Exact phrase lists, the tool-name category table, row layouts, and how the profile's claims read, within the
templates above. Each part ships with unit tests of its pure functions and one live check in a real `claude` session
through the pty driver.

## Sources

- DeepSeek Harness clone (read only): `packages/experimental/timeline` (reports, schema, repair, rollups, stale
  nudge), `packages/guard/repeat-tool-reminder` (3/5/8), `packages/experimental/client-ui-stats` (per-turn stats),
  `packages/experimental/auto-review` (authority roles), `packages/client/*` (chat folds, tool cards, goal bar).
- Posts: "Loops and Graphs" (hanakoxbt), "Harness, Loops, Graphs: What Each Layer Fixes" (m4lkxx), "Make Opus 5.5
  Finish Long Tasks" (beamnxw), "Prompt → Context → Harness → Loop → Graph" (L1vsun), "Harness, Loop and Graph: The
  Enhanced Edition" (0xwhrrari).
