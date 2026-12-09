---
name: switchyard
description: Mission control for Claude Code fan-out, shown through its own live TUI.
colors:
  ground: "#0b0b0c"
  raise: "#141416"
  line: "#26262a"
  line-strong: "#34343a"
  ink: "#f3efe8"
  ink-muted: "#b9b3aa"
  ink-faint: "#8a857e"
  claude-orange: "#d77757"
  claude-orange-hover: "#e3876a"
  orange-ink: "#1d0f09"
  orange-ink-soft: "#3a1a0e"
  terminal-black: "#000000"
  terminal-text: "#f0f0f0"
  terminal-dim: "#8a8a8a"
  state-amber: "#ffc107"
  state-green: "#4eba65"
  state-red: "#ff6b80"
  state-lavender: "#b1b9f9"
typography:
  display:
    fontFamily: "Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2.6rem, 6.2vw, 4.75rem)"
    fontWeight: 720
    lineHeight: 1.02
    letterSpacing: "-0.035em"
    fontVariation: "'wdth' 112"
  headline:
    fontFamily: "Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(1.9rem, 3.4vw, 2.75rem)"
    fontWeight: 680
    lineHeight: 1.08
    letterSpacing: "-0.025em"
    fontVariation: "'wdth' 108"
  title:
    fontFamily: "Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 620
    letterSpacing: "-0.005em"
  lede:
    fontFamily: "Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(1.08rem, 1.6vw, 1.28rem)"
    fontWeight: 400
    lineHeight: 1.55
  body:
    fontFamily: "Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
  mono:
    fontFamily: "Menlo, ui-monospace, SF Mono, Consolas, monospace"
    fontSize: "13.5px"
    lineHeight: "18px"
    fontFeature: "'tnum' 1"
rounded:
  xs: "4px"
  sm: "7px"
  md: "8px"
  lg: "12px"
  xl: "14px"
  pill: "99px"
spacing:
  xs: "8px"
  sm: "14px"
  md: "28px"
  lg: "56px"
  section: "136px"
  section-mobile: "96px"
components:
  button-primary:
    backgroundColor: "{colors.claude-orange}"
    textColor: "{colors.orange-ink}"
    rounded: "{rounded.md}"
    padding: "11px 14px"
  button-primary-hover:
    backgroundColor: "{colors.claude-orange-hover}"
  button-primary-done:
    backgroundColor: "{colors.state-green}"
  install-field:
    backgroundColor: "{colors.raise}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "6px 6px 6px 18px"
  pill-toggle:
    backgroundColor: "{colors.raise}"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.pill}"
    padding: "9px 16px"
  pill-toggle-pressed:
    backgroundColor: "{colors.claude-orange}"
    textColor: "{colors.orange-ink}"
  terminal-window:
    backgroundColor: "{colors.terminal-black}"
    textColor: "{colors.terminal-text}"
    rounded: "{rounded.xl}"
  terminal-figure:
    backgroundColor: "{colors.terminal-black}"
    textColor: "{colors.terminal-text}"
    rounded: "{rounded.lg}"
    padding: "16px 18px"
  prompt-card:
    backgroundColor: "{colors.raise}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "18px 20px"
  close-band:
    backgroundColor: "{colors.claude-orange}"
    textColor: "{colors.orange-ink}"
    padding: "96px 28px"
---

# Design System: switchyard

## Overview

**Creative North Star: "The Working Console"**

The product is the picture. switchyard's page is a clean developer-tool product page in the Warp, Linear and Raycast register, set on a near-black ground, with the real TUI (black window, Claude orange, Claude Code's own state colours) carrying the visual weight. Everything around the console is quiet: warm off-white type in one variable sans, hairline borders, generous vertical space, and one accent.

Density is low in the page and high in the console. Sections breathe (136px apart on desktop) and hold a single idea each, alternating text and a terminal figure in a 5:7 split. The console itself is dense, tabular and monospaced, because that is what the product is. The page ends on one drenched orange band, the only place the accent becomes a surface.

**Key Characteristics:**
- Near-black ground (#0b0b0c) with warm off-white ink, never pure white on black for set type.
- Claude orange is the only accent outside the TUI; state colours live only inside terminal content and status chips.
- Mona Sans is the only set face, with width (font-stretch) used for display weight; Menlo is reserved for the TUI, commands and prompts.
- Real terminal windows and figures, not screenshots or illustrations.
- One orange closing band; nowhere else does orange fill a large area.

## Colors

A dark, warm-neutral ground with a single terracotta accent and a strictly scoped set of terminal state colours.

### Primary
- **Claude Orange** (claude-orange): the brand accent from PRODUCT.md. Primary button fill, the install prompt glyph, the wordmark mark, link hover, focus rings, selection, `@mention` highlights, step numerals, the pressed pill, and the closing band. Its hover lightens to **Lit Orange** (claude-orange-hover).
- **Ember Ink** (orange-ink): text and glyphs set on orange (buttons, selection, the closing band). Also the fill of the install field when it sits inside the orange band. **Soft Ember** (orange-ink-soft) is the secondary text tone on the band.

### Tertiary (terminal state colours)
- **Waiting Amber** (state-amber): permission checks waiting on the user.
- **Done Green** (state-green): ready to merge, done; also the copy button's confirmed state.
- **Failed Red** (state-red): failed agents.
- **Lavender** (state-lavender): appears only inside recorded TUI frames, as the product draws it.

### Neutral
- **Night Ground** (ground): page background and theme colour.
- **Raised Slate** (raise): fills for the install field, prompt cards, pill toggles and inline step code.
- **Hairline** (line) and **Strong Hairline** (line-strong): dividers in the facts list, borders on fields, terminals, pills, kbd keys and step markers.
- **Warm Ink** (ink): headings, strong text, field text.
- **Muted Ink** (ink-muted): body paragraphs, lede, nav links, chips.
- **Faint Ink** (ink-faint): captions, sub-install note, controls, footer, terminal title.
- **Terminal Black** (terminal-black), **Terminal Text** (terminal-text), **Terminal Dim** (terminal-dim): the inside of every terminal window and figure. These are the TUI's own values and stay distinct from the page neutrals.

### Named Rules
**The One Accent Rule.** Outside terminal content, Claude orange is the only colour. Amber, green, red and lavender never style page chrome, headings or buttons (the green confirmed-copy state is the single exception, and it is a state, not decoration).

**The State Means State Rule.** A state colour on the page must mean the same thing it means in the TUI: amber waits, red failed, green done. Status chips use a dot in the state colour, never a filled badge.

**The One Band Rule.** Orange fills a large surface exactly once per page: the closing band.

## Typography

**Display Font:** Mona Sans (with ui-sans-serif, system-ui), self-hosted variable, weight 200 to 900, width 75% to 125%
**Body Font:** Mona Sans
**Label/Mono Font:** Menlo (with ui-monospace, SF Mono, Consolas), tabular numerals

**Character:** One grotesque used across its width axis: headings widen and tighten (108 to 112% width, negative tracking) while body stays at normal width. Monospace appears only where the user would type or read a terminal.

### Hierarchy
- **Display** (720, clamp(2.6rem, 6.2vw, 4.75rem), 1.02): the hero headline only, centred, max 14ch, balanced. Drops to 2.35rem below 900px.
- **Headline** (680, clamp(1.9rem, 3.4vw, 2.75rem), 1.08): one per section, max 20ch. The closing band enlarges it to clamp(2.2rem, 4.6vw, 3.6rem), max 16ch.
- **Title** (620, 17px): items in the measured facts list.
- **Lede** (400, clamp(1.08rem, 1.6vw, 1.28rem)): the single hero sub line, max 58ch, in muted ink.
- **Body** (400, 16px, 1.55): paragraphs at max 62ch in muted ink; `strong` lifts to warm ink at 600.
- **Label** (400, 13.5 to 14px): captions, chips, controls, footer, in faint or muted ink. Sentence case, no tracking.
- **Mono** (13.5px/18px in the hero TUI, 13px/19px in figures, 14.5px/1.6 in prompt cards, 15px in the install field): terminal content, commands, prompts, kbd.

### Named Rules
**The One Face Rule.** Mona Sans sets every line of page copy, including buttons and labels. No second display or serif face.

**The Mono Is Product Rule.** Monospace marks something the user types or the TUI draws. Never use it for decoration, headings or labels.

## Layout

A centred 1180px container (`.wrap`) with 28px side padding; the hero stage widens to 1320px with 20px padding so the TUI can span past the text column. The hero is centred: headline, lede, install field, then the full-width playable terminal. Below, each section is a two-column grid at 5fr:7fr (text:figure), mirrored to 7fr:5fr on alternate sections, 56px gap, vertically centred. The facts list is a 2-column grid with 56px column gap and hairline rules above and between items. Install steps are a single column capped at 760px.

Rhythm: 136px between sections (96px under 900px), 140px before the closing band, 96px padding inside it. Inner gaps step through 8, 14, 18 to 22, 28 to 34 and 56px.

Responsive: one breakpoint at 900px. Below it, nav keeps only the GitHub link; all grids collapse to one column (28px gap); the install field goes full width and its command wraps; terminal figures shrink to 11px/17px mono and fade their right edge with a mask; the hero TUI gains Agents / Chat-and-tabs pill toggles and hides its title and key hint.

## Elevation & Depth

Mostly flat, with depth carried by tone (ground, raise, terminal black) and hairline borders. Shadows are used sparingly and only under the two things the page wants you to touch: the install field and the hero terminal.

### Shadow Vocabulary
- **Orange glow** (`0 18px 40px -22px rgba(215,119,87,.45)`): under the hero install field.
- **Console drop** (`0 40px 90px -40px rgba(0,0,0,.9), 0 0 0 1px rgba(255,255,255,.02) inset`): under the hero terminal window.
- **Ember drop** (`0 24px 48px -24px rgba(29,15,9,.7)`): under the install field on the orange band.

### Named Rules
**The Lift What You Use Rule.** Only the install field and the playable terminal cast shadows. Figures, cards, pills and the facts list stay flat.

## Shapes

Soft, small-radius rectangles. Terminals are the roundest containers (14px hero, 12px figures); the install field and prompt cards share 12px; buttons 8px; inline code 7px; kbd 5px; focus rings and mention highlights 4px. Pills (99px) are reserved for toggles and the sample-data tag; circles for status dots, step numerals and the terminal's traffic lights. Borders are 1px hairlines; kbd keys add a 2px bottom border as their only bevel.

## Components

### Buttons
Compact, confident, orange.
- **Shape:** gently rounded (8px).
- **Primary (Copy):** orange fill, ember ink text, 600 14px Mona Sans, 11px 14px padding, with an 18px stroke icon.
- **Hover / Active / Done:** hover lightens to Lit Orange; active scales to 0.97; after copying it turns green for 1.8s. Transitions 0.2s on the house ease.
- **On the orange band:** inverts to warm ink fill with ember text, hover to white.

### Install Field
The page's call to action is the command itself: a raised slate field with a 12px radius and strong hairline border, an orange `❯` prompt glyph, the command in 15px mono, and the Copy button docked inside its right edge. It appears twice: in the hero and inside the closing band (there with an ember fill).

### Chips (status)
Muted 13.5px label text led by an 8px dot in the state colour. No fill, no border.

### Pill Toggles
Raised slate pills with muted text and a strong hairline border; the pressed state fills orange with ember text. Shown only under 900px to switch the hero TUI between its two panes.

### Cards / Containers
- **Terminal window:** black, 14px radius, strong hairline border, with a 42px title bar (#0e0e10) carrying macOS traffic lights, a mono title, a pill "Sample data" tag and a key hint built from kbd keys. Border turns orange while it has focus.
- **Terminal figure:** black, 12px radius, 16px 18px padding, mono pre, followed by a faint 13.5px caption that always says the data is sample data.
- **Prompt card:** raised slate, 12px radius, 14.5px mono, an orange `❯`, the `@mention` set on a 12% orange tint, and a 13px sans meta line below.

### Navigation
68px bar: wordmark (orange asterisk mark plus "switchyard" at 650 weight, 110% width) on the left, three 15px muted links on the right with the GitHub link and icon in warm ink. Links turn orange on hover. Below 900px only GitHub remains.

### Steps
Numbered install steps: a 30px circular marker with a hairline border and an orange tabular numeral, beside inline code chips (raised slate, 7px radius) and a muted note.

### Closing Band
Full-bleed orange section, 96px vertical padding, enlarged headline in ember ink left, the install field (ember fill) right, aligned to the bottom.

## Do's and Don'ts

### Do:
- **Do** show the real TUI in its own colours (terminal black, terminal text, Claude orange, amber, green, red, lavender) and label recorded content as sample data in a caption or tag.
- **Do** keep Claude orange as the only accent in page chrome, and reserve the full orange fill for the single closing band.
- **Do** set all page copy in Mona Sans, using width (108 to 112%) and negative tracking for display and headline sizes.
- **Do** keep body copy in muted ink at max 62ch and lift only `strong` text and headings to warm ink.
- **Do** give every interactive element the orange 2px focus ring with 3px offset, and honour `prefers-reduced-motion` by removing transitions and the auto-tour.
- **Do** use 1px hairline borders and tonal steps for depth; shadow only the install field and the playable terminal.

### Don't:
- **Don't** use amber, green, red or lavender for page decoration, headings or buttons; they are product states.
- **Don't** set headings, labels or buttons in monospace, or add a second typeface.
- **Don't** use pure white (#fff) for page text; the ink is warm (#f3efe8). Pure white appears only as the hover of the inverted button on the orange band.
- **Don't** replace a terminal with a screenshot or illustration when the real recorded frames are available.
- **Don't** add small uppercase kickers or eyebrows above headlines; each section leads with its headline.
