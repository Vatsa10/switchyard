# Learning harness: the pane and the band below the prompt

## Why

The pane today is a status board (model, cost, agent counts, a log of every command). The person called it noise:
the TUI already shows status. They want the pane to be a **learning harness** for the work in progress: what worked,
what failed, where they had to redirect Claude, which architecture decisions were made, whether the session is getting
better or worse, and what is done versus what still needs another direction. The lessons must flow back into Claude Code
in full, so the next prompt, the next subagent and the next session use them. Prior art they pointed at: DeepSeek
Harness's Creator mode (panels that show the user message, the reply and the tool calls, and learn from them).

The band (headline and agent counts, drawn above the prompt today, collapsible as "plugin panel hidden") moves **below**
the prompt, into the status line slot, as claude-hud does, and `/switchyard:panel` shows or hides it.

## Goals

- Pane: goal with progress, lessons by kind, trend. No log, no cost board.
- Lessons come from each main-session turn: cheap signals (tool errors, retries, test results, redirect wording) and one
  small-model pass over a digest of the turn.
- Two modes: **manual** (default): new lessons wait in the pane with keep / drop; **auto**: kept at once. Toggle in the
  pane and with `/switchyard:learn auto|manual`.
- Kept lessons reach Claude in full: added as context to the next prompt (only those not yet sent), prepended to a
  starting subagent's prompt, and given to a new session in the same project at its start.
- "Now" line: the session's first prompt as the goal, progress from the session's todos (TodoWrite, TaskCreate,
  TaskUpdate): what completes and what is left. (Builder's call; no goal command.)
- Band in the status line slot: line 1 the headline (model, context, cost, limits), line 2 goal progress, lessons waiting,
  agents. `/switchyard:panel` (`on`, `off`, or toggle) shows or hides it; hidden, the slot falls through to whatever status
  line the person has.

## Non-goals

- No cross-project lesson sharing. No editing lessons in the pane (keep or drop only). No charts.

## Anti-goals

- A lesson stream that floods Claude's context: cap what is sent (new kept lessons per prompt, at most 30 at session start).
- Model calls on every trivial turn: skip turns with no tool calls and no redirect.
- Losing lessons on a crash: the store is an append-friendly JSONL file.

## Approaches considered

1. **Signals only (no model).** Cheap and instant, but cannot name a decision or say why something failed. Too thin.
2. **Model pass per turn over a digest, plus signals as fallback.** (Chosen.) One small fast model call
   (`$.model.complete`, default small model) at each non-trivial main-turn end; signals fill in when the call fails.
3. **Ask the main Claude to write lessons (a tool or an instruction).** Costs main-model tokens and pollutes the
   transcript. Rejected.

## Design

### Store

`~/.cache/switchyard/lessons/<project-slug>.jsonl`, one Lesson per line, rewritten whole on change (small files).
Project slug = the session cwd with `/` replaced by `-`. Outside the repo so nothing gets committed by accident
(builder's call).

### Contract (hooks/learn.mjs, pure, tested in tests/learn.test.mjs, typed in hooks/learn.d.mts)

```ts
export type LessonKind = 'worked' | 'failed' | 'redirect' | 'decision' | 'open'
export type Lesson = { id: string; ts: number; sessionId: string; kind: LessonKind; text: string; evidence?: string;
  status: 'pending' | 'kept' | 'dropped'; fedAt?: number }
export type ToolSignal = { tool: string; summary: string; isError: boolean; agentId?: string }
export type TurnSignals = { prompt: string; tools: ToolSignal[]; answer: string; redirect: boolean;
  tests: { pass: number; fail: number } }
export type TrendPoint = { errors: number; redirects: number; retries: number; testsPass: number; testsFail: number }
export type Trend = { turns: number; recent: TrendPoint; earlier: TrendPoint;
  dir: { errors: -1 | 0 | 1; redirects: -1 | 0 | 1; retries: -1 | 0 | 1; tests: -1 | 0 | 1 } }
export type Todo = { text: string; done: boolean }
export type Goal = { text: string; source: 'command' | 'first-prompt'; todos: Todo[] }
export type Harness = { goal: Goal | null; lessons: Lesson[]; trend: Trend | null; mode: 'manual' | 'auto' }

export function newTurn(prompt: string): TurnSignals
export function addTool(sig: TurnSignals, t: ToolSignal): TurnSignals   // also counts test pass/fail
export function isRedirect(prompt: string): boolean                    // "no", "don't", "instead", "wrong", "stop", "why did you"...
export function isTestCommand(summary: string): boolean                // npm test, node --test, pytest, go test, cargo test, jest, vitest...
export function retries(tools: ToolSignal[]): number                   // same tool+summary run again after an error
export function pointOf(sig: TurnSignals): TrendPoint
export function trendOf(points: TrendPoint[]): Trend | null            // last 3 turns vs the ones before; null under 4 turns
export function isTrivial(sig: TurnSignals): boolean                   // no tools and no redirect
export const LESSON_PROMPT: string                                     // instructions; reply is a JSON array only
export function digest(sig: TurnSignals, maxChars?: number): string     // the turn as text for the model, default 6000 chars
export function parseLessons(text: string, meta: { sessionId: string; now: number }): Lesson[]  // tolerant, max 5
export function heuristicLessons(sig: TurnSignals, meta: { sessionId: string; now: number }): Lesson[]
export function mergeLessons(have: Lesson[], incoming: Lesson[]): Lesson[]  // dedupe by normalized text, keep order
export function todosFrom(tool: string, input: unknown, prev: Todo[]): Todo[]  // TodoWrite / TaskCreate / TaskUpdate
export function feedText(lessons: Lesson[], limit?: number): string    // full text block for Claude; '' when none
export function toJsonl(lessons: Lesson[]): string
export function fromJsonl(text: string): Lesson[]                      // skips bad lines
```

### Drawing (hooks/harness-ui.tsx, pure render functions, tested in hooks/pane.test.tsx)

```ts
drawPane(el, h: Harness, o: { columns: number; rows: number; now: number;
  onKeep(id): void; onDrop(id): void; onMode(): void }): element
drawBand(el, b: { headline: ReturnType<typeof headline>; goal: Goal | null; waiting: number;
  counts: [string, number][]; columns: number }): element   // two lines
```

`el` is what `$.ui.resolve(e)` returns. Pane layout:

```
NOW   slash typeahead in watch box          ███████░░ 7/9
──────────────────────────────────────────────────────────
waiting for you (2)                          [manual ⇄ auto]
✗ failed    remount w/ new key kept the cursor   [keep] [drop]
◆ decision  Enter completes, 2nd Enter runs      [keep] [drop]
kept
✓ worked    list below box keeps focus
↻ redirect  you: "Enter should complete, not run"
⚠ open      Tab can't reach a plugin
──────────────────────────────────────────────────────────
trend  errors ↓  redirects ↓  retries ↑  tests 41/41
```

Colors: worked success, failed error, redirect warning, decision suggestion, open claude (orange). Dropped lessons are
not drawn. Empty states say what will appear.

### Wiring (hooks/register.tsx)

- `prompt.submit` (main): start a TurnSignals; mark redirect. Add `context` with feedText of kept lessons not yet fed;
  set their `fedAt`.
- `tool.call` (main loop only): addTool; todosFrom for todo tools.
- `turn.complete` (main): unless trivial, `$.model.complete` with LESSON_PROMPT + digest, parseLessons, else
  heuristicLessons; mergeLessons; in auto mode mark kept; save; push trend point.
- `agent.spawn`: prepend feedText(kept) to the subagent prompt when there are any.
- `session.start`: load the store; `prompt.context` adds a `switchyard-lessons` block with up to 30 kept lessons.
- Commands: `switchyard:panel`, `switchyard:learn` (with commands/*.md fallbacks).
- `StatusLine`: drawBand when the panel is on; otherwise next(e). The AbovePrompt band is removed.
- `userConfig`: `panel` (default true), `lessonsMode` (`manual` default). `hideStatusLine` is retired in favor of `panel`.

## Parity: A to B (the person's own words)

Everything that goes from switchyard into Claude Code, and what comes back, must be the same as typing in Claude
Code's own prompt: full length, nothing dropped or reworded. What the watch chat box sends today, against that bar:

| Input | Claude Code prompt | switchyard box today | Plan |
|---|---|---|---|
| Plain text, multi-line, any length | sent as typed | `prompt.submit({ asUser: true, wait: false })`, full text | keep |
| `/command args`, skills | runs | `$.command.run`, errors and printed line shown in the TUI | keep |
| `@path/to/file` | file content attached for the model | sent as literal text (plugin prompts are not expanded) | expand ourselves: our `prompt.submit` hook, on a prompt from switchyard, attaches each existing `@file`'s content as `context` (the same text the model would get; over 100k chars the engine keeps a head and the path) |
| Pasted image | image attached | saved to the session scratchpad, path appended, Claude reads it | platform limit (context is text only): keep, documented |
| Reply | transcript | TUI trace, transcript style, tool output collapsed with "+N lines" as Claude Code does | keep; check assistant text is never cut |

The same `@file` expansion applies to a message sent to an agent (`session.send`): the file content is appended to the
text, since that call takes no context.

## Left to the builder

Exact regex lists, exact digest format, the precise prompt wording, how much of a tool's summary goes in the digest.
