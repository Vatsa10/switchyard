---
name: loop
description: Run a task as a measured graph of small checkable nodes, fanned out to subagents and worktrees. Baseline first, one change at a time, keep only what moves the number, log dead ends. Use when the user says loop, graph mode, autoresearch, "run this as a graph", or hands over a large task to finish with evidence.
---

# Loop mode: task → graph → measured, gated runs

You are the orchestrator. You do not do node work yourself; subagents do. Your job is the graph, the gates, and the record. Everything lives in `.loop/` at the repo root so a fresh session can resume and the switchyard TUI (tab 5, graph) can show it live.

## Principles
1. **Measure first.** No change before a baseline exists.
2. **One change per attempt.** Measure again after it. It survives only if the number moved the right way. Otherwise revert it.
3. **Dead ends are results.** Log every failed attempt with why it failed. Never retry something already in `deadends.md` without a new reason.
4. **Smallest graph wins.** If two graphs give the same result, use the one with fewer nodes.
5. **Evidence over confidence.** A pass needs something openable: a file, a command output, a test result. A sentence is not evidence.
6. **Compute, don't guess.** Anything deterministic (count, sort, diff, dedupe, merge, score) is done by running code, never estimated by a model.

## Inputs
Collect from the request. Ask one question only if a missing field would change the outcome; otherwise start.
- **task**: what to finish
- **output**: the deliverable and its path
- **checks**: how "done" is judged (tests, metrics, acceptance criteria)
- **sources**: files, docs, data to use
- **scope**: paths that may be edited
- **limit**: budget in attempts, wall time, or tokens

## Files (exact formats; the TUI parses these tables)
`.loop/graph.md`
```
# Graph: <task>
status: mapping | awaiting-approval | running | stopped
output: <path>
limit: <budget>

## Nodes
| id | job | needs | output | check | status | attempts |
|----|-----|-------|--------|-------|--------|----------|
| parse | Parse raw logs into rows | - | data/rows.csv | row count = source line count | todo | 0 |

## Rules learned
- <rule a passed gate taught us, applied to future runs>
```
Node status: `todo`, `running`, `gated`, `passed`, `failed`, `blocked`. `needs` is a comma list of node ids or `-`.

`.loop/baseline.md`
```
| metric | baseline | current | better |
|--------|----------|---------|--------|
| tests passing | 412 | 414 | higher |
```
`.loop/checks.md`
```
| node | requirement | verdict | evidence |
|------|-------------|---------|----------|
| parse | row count matches | pass | out/count.txt |
```
Verdict: `pass`, `fail`, `unresolved`. Never upgrade `unresolved` with prose.

`.loop/deadends.md`
```
| node | tried | result | why |
|------|-------|--------|-----|
```
`.loop/progress.md`: free text, but always include lines `next: <node id>` and `updated: <ISO time>`.

## Phase 0: Baseline
Run the checks against what exists now. Write `baseline.md` with `current` equal to `baseline`. If nothing exists, write a row with baseline `none`. Do this before touching anything.

## Phase 1: Map
Split the task into nodes: one input set, one output, one check each. Add an edge only where a node truly consumes another node's output; nodes with no edge between them run in parallel. Write `graph.md` with `status: awaiting-approval`, show the table to the user, and **stop until they approve**. Edits to the graph after approval also need approval.

## Phase 2: Run
Set `status: running`. Launch every node whose `needs` are all `passed`, as subagents, in parallel (cap 8 at once unless the user sets another limit).
- **Agent description must start with `node:<id>`** (example `node:parse Parse raw logs`) so the TUI links the agent to its node.
- Nodes that edit files run with `isolation: "worktree"`. Two nodes never write the same file.
- Give each subagent only its node row, its input paths, its check, the relevant `Rules learned`, and the matching `deadends.md` rows. Nothing else.
- Deterministic nodes: instruct the subagent to write and run code.
- Every subagent must return exactly: output path · check verdict · evidence path · open issues.
Mark the node `running`, then `gated` when it returns.

## Phase 3: Gate
Every node passes a gate before anything consumes it. Judge in this order: (1) run the check as code, (2) read the node's evidence, (3) the node's own report, (4) model confidence last and never alone. Write one row per requirement in `checks.md`. Update `baseline.md` `current`. Keep or revert:
- Metric improved or held while the node's check passed → `passed`; merge its worktree (snapshot first: `git tag loop/pre-<id>`).
- Otherwise → revert the change, append to `deadends.md`, and go to Phase 4.

## Phase 4: Return
A failed gate goes back to the node that produced it, with the failing rows and evidence attached and the instruction "fix this node only". Increment `attempts`. After 3 failed attempts mark it `blocked` and continue with any nodes that do not depend on it. When a gate teaches something general, add it to `Rules learned`.

## Phase 5: Permissions
Edit only inside scope. Ask before anything that publishes, sends, pays, deletes, or force-pushes. Snapshot before every merge.

## Phase 6: Handoff
After every phase change update `progress.md`: nodes passed / running / blocked, exact output paths, graph changes and why, open issues, `next:`. On resume, read `graph.md`, `progress.md`, `deadends.md` first and continue from `next:`; do not redo passed nodes.

## Stop
Stop when every node is `passed`, the limit is hit, or a blocker needs a human. Set `status: stopped`. Report: output path, the `.loop/` files, baseline → current for each metric, what passed, what stays unresolved or blocked, and dead ends logged. Only measured numbers; never estimate gains.

_Built on the experiment rules of Karpathy's autoresearch (github.com/karpathy/autoresearch) and the graph prompt by slash1s; reworded and adapted for Claude Code subagents and worktrees._
