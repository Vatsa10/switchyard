# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Static HTML/CSS/JS on GitHub Pages, served from `/docs` on `main`. One self-contained `docs/index.html`, no build step, no framework, no dependencies (matches the plugin, which has none).

## Users

Power users of Claude Code: developers who already fan out 10 to 50 subagents across git worktrees from one or more sessions, and lose track of which agents are running, which are waiting on them, which failed and which worktrees are ready to merge. They read code and terminals all day and judge a tool by watching it work.

## Product Purpose

Switchyard is mission control for Claude Code fan-out. It shows every session, subagent and worktree of a repo in one place, surfaces what needs the person first (permission checks waiting, failed agents, worktrees ready to merge), and lets them open and message any agent's chat. Success: the person never has to dig through transcripts or terminals to know the state of their agents.

## Positioning

See every agent, in one place: across all sessions and all worktrees of a repo at once, not one session at a time, and inside Claude Code itself (a pane and a band above the prompt) as well as in a standalone terminal TUI. It reads Claude Code's own transcripts and a live file its pane writes, so it shows measured state, and says plainly when a status is inferred.

## Operating Context

- Claude Code (terminal), with subagents launched in the background and in git worktrees (`isolation: worktree`).
- Inside Claude Code: `/switchyard:watch` (the TUI beside the chat), `/switchyard:pane`, the band above the prompt, `@agent` mentions in the prompt.
- In a second terminal: `node scripts/switchyard.mjs`.
- Install: `/plugin install switchyard --marketplace Vatsa10/switchyard`.

## Capabilities and Constraints

- TUI tabs: summary, trace (the chat), diff, merge, graph (loop mode), timeline.
- Needs-you bar: permission checks waiting (with how long), failed agents, worktrees ready to merge.
- Header: model, context, cost, rate limits with reset time.
- Click a session or subagent to open its chat; message any chat; `@agent` sends to that agent and adds a task.
- Credential masking on everything shown.
- Requires Node 18+ and git; no npm dependencies. MIT/licence: not decided (no LICENSE file yet).

## Brand Commitments

- Name: switchyard, written lowercase in the product; the mark is `✻ switchyard`.
- The product's own look: black background with Claude orange (#D77757) accents and Claude Code's own green, red, amber and lavender. The landing page shows the real TUI in that look.

## Evidence on Hand

- `docs/switchyard.gif`: animated recording of the real TUI on a fictional repo.
- A playable recording of the real TUI (every tree row x tab) produced by `docs/demo/make-demo.mjs`.
- README feature list and CHANGELOG.
- No testimonials, users, stars, benchmarks or press: none may be invented.

## Product Principles

1. Show, don't claim: the real TUI is the proof.
2. Measured over guessed, and say which is which.
3. What needs the person comes first.
4. Zero setup friction: one install line, no dependencies.
