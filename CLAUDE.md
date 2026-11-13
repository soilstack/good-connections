# Set — league play with solve telemetry

## What this is

A web app for playing the card game Set, aimed at a small group of
registered players organised into leagues. The distinguishing feature is
**high-resolution solve telemetry**: not just "who won", but how long each
player took to find each individual set, what mistakes they made along the
way, and how that compares to everyone else in the league who played the
**same board**.

Primary target is **iPhone Safari**, installed to the home screen as a PWA.
Desktop should work but is not the design target.

## Current scope

**Slice 1 (build this now): practice mode, single-player, no accounts.**

- Correct Set game logic, fully tested
- Both board modes (A and B)
- Faithful card rendering
- Local telemetry capture and an end-of-session summary
- Deployed as a static PWA, playable on iPhone

Practice mode *is* slice 1 — it is not additional scope on top. Leagues,
accounts, and scheduling are layers added over a working practice game.

Do not build auth, leagues, or a backend yet. Do not scaffold for them
"in advance" — but do keep game logic and telemetry capture in pure,
dependency-free modules so they can move to a server later without a
rewrite.

**Slice 2 (later): accounts + personal history.**
**Slice 3 (later): leagues, shared boards, cross-player comparison.**

If you think something in slice 1 is being designed in a way that will
block slices 2 or 3, say so before writing the code.

## Game rules — canonical

The deck is exactly 81 cards: every combination of four attributes, each
with three values.

| Attribute | Values |
|---|---|
| Count | 1, 2, 3 |
| Colour | red, green, purple |
| Shape | diamond, squiggle, oval |
| Fill | solid, striped, open |

Three cards form a **set** if, for *each* of the four attributes
independently, the three values are either all the same or all different.

Encode each attribute value as 0, 1, or 2. Then three cards form a set
if and only if, for every attribute, `(a + b + c) % 3 == 0`. Use this.
It is the whole detection algorithm and it should be three lines.

A useful consequence: any two cards determine a unique third card that
completes a set with them. This gives an O(n²) way to enumerate all sets
on a board, and a cheap way to test your brute-force O(n³) implementation
against a second independent implementation.

**Board dynamics (standard rules, for the free-play mode):** deal 12
cards. When a player takes a valid set, replace those three from the deck.
If no set exists among the visible cards, deal 3 more (15, then 18…).
Game ends when the deck is empty and no sets remain.

## Board generation and the puzzle format

**The game format is a fixed puzzle, not a deck playthrough.** Deal 12
cards. The board never changes — no replacement, no extra deals. The
player's job is to find every set on that board. This is what makes solve
times comparable between players, which is the entire point of the
telemetry.

**There are exactly three game modes.** A league is configured to use one
of them. Do not build a general "configure any number of sets" parameter.

**Mode A — six sets exactly.** The board contains exactly 6 sets. The
player is told this and can see how many remain.

**Mode B — unknown count.** The player is **not** told how many sets
exist.

**Mode C — unknown count, declare done.** Boards like Mode B, but the game
does not end on its own: the player presses "Done" when they believe they
have every set. A premature Done costs a time penalty that doubles each
time (the nth costs `penalty_base_ms × 2^(n-1)`, base set per league).
The one exception: on a pool board (below) or a practice board the tenth
set ends the game, since ten is their ceiling and finding it gives nothing
away (`cappedBoardFinished` in `src/game/relabel.ts`, keyed on the board's
`maxSets`). Seed-built league boards, which can hold up to 14, always wait
for Done.

Modes A and B end automatically, the moment the last set on the board is
found. There is no "done" button in them, and no way to end a game with
sets remaining other than giving up. In Mode B the player simply does not
know how close they are until the game ends underneath them.

The UI should show a running count of sets found in every mode. In Mode A
it is shown against a denominator (4 of 6); in Modes B and C it is a bare
count with no denominator.

### Generation

Practice, free play and Mode A generate on demand. League Mode B and C
boards, from 2026-10-23, come from a precomputed pool (below).

- **Mode B/C practice** (from 2026-11-13): N uniform on 1–10, like a pool
  day, then deal 12 until a board has exactly N sets
  (`generatePracticeBoard` in `src/game/practiceBoard.ts`). Practice still
  never reads `board_pool`; it deals live. A 10-set board averages ~41,000
  deals — about 36 ms on a desktop with the integer-only `countSetsById`
  (the general `countSets` took ~220 ms). Every practice board is capped
  at 10 (`maxSets`), so Mode C practice ends on its tenth set too.
- **Mode B/C legacy league days** (before 2026-10-23): shuffle, take 12,
  keep with probability min(N/6, 1) where N is the set count
  (`generateModeB/C`, pinned — see below). Practice used this too until
  2026-11-13. A board with zero sets is always rejected — a setless board
  is a game that can never end. This is not an edge case to handle
  gracefully; it is a board that must never be dealt.
- **Mode A:** rejection sampling. Shuffle, take 12, count sets, retry
  until the count is exactly 6. A random 12-card board averages 220/79 ≈
  2.78 sets, so 6 is above the mean but well within reach — expect on the
  order of tens of attempts, each only 220 triple-checks. Measure the
  actual attempt count and report it. If it is not fast, say so rather
  than silently changing approach.

For league play, generate the board **once** when the game slot is
created, store it, and serve that stored board to every member. Never
regenerate per player. Store the solution alongside it and **never send
the solution to the client.**

### League Mode B/C boards: the pool

From the league-local date in `board_pool_config.cutover` (2026-10-23),
each Mode B or C league day draws N **uniformly from 1–10, independently
per day** — not a shuffled bag, which in Mode C would let a player who
tracked earlier days work out N. `issue_puzzle()` then picks a board with
exactly N sets from `board_pool` (2,000 per N; ones the league has not
had yet first) and records its `pool_id` on the `daily_seeds` row. N is
never sent to the client.

The pool is plain rejection samples (shuffle, take 12, keep if exactly N
sets), made offline by `scripts/gen-board-pool.ts` on a crypto RNG and
committed as `supabase/board-pool/pool-NN.sql`. 10 is the cap because
exact-count sampling gets steep past it: ~33,000–41,000 deals per 10-set
board (tens of milliseconds — practice does it live), but hundreds of
thousands for 11. (The proven maximum on 12 cards is 14.)

The client relabels each pool board deterministically from the day's
seed (`boardFromPool` in `src/game/relabel.ts`): a random affine bijection
v → Mv + t of GF(3)^4, then a shuffle into display order, both from one
`mulberry32(seed)` stream. Affine maps send sets to sets, so the count
stays exactly N, and with ~2×10⁹ maps × 12! orders the pool never visibly
repeats. Every member has the same seed, so every member sees the same
board.

**Seed-based generation must never change.** Every Mode A day, and every
B/C day before the cutover (`pool_id` null), is rebuilt on read from its
stored seed by `generateBoard(mode, mulberry32(seed))`. Any change to
`mulberry32`, `shuffle`, `deal` or `generateModeA/B/C` silently turns
past boards into different boards, with telemetry recorded against cards
that were never on them. `src/game/legacyBoards.test.ts` pins the output;
if it fails, revert — never update the numbers.

Pool days are served only by `today_puzzle_v2` / `past_puzzle_v2`. The
old `today_puzzle` / `past_puzzle` refuse pool rows with "app update
required", so an app version cached before the pool fails loudly rather
than redrawing the wrong board from the seed. Practice never reads
`board_pool`.

Worth knowing before changing the RNG: because `mulberry32` advances its
state by a constant, every seed walks the same 2³² cycle and only picks a
starting offset on it — so Mode A can reach only ~5.3×10⁷ distinct boards, not
the 2×10⁹ its seed space implies. Harmless at league scale, but re-hashing the
seed will NOT widen it; only a wider-state generator would. Measured and
written up in Michael's notes, not in this repo.

## Practice mode

Alongside league play there is **practice**: unlimited puzzles, on
demand, in either Mode A or Mode B at the player's choice. No schedule,
no opponents, no cap on how many you play.

Practice games are fully instrumented. Same event log, same schema, same
storage, same derived statistics. A player should be able to see their
own practice history and watch their times move.

**Practice results never touch league scoring.** Two rules make that
hold:

1. Every game record carries an explicit
   `context: "league" | "practice"` field. There is **one** telemetry
   pipeline, not two — practice is a flag on the same records, never a
   parallel system that can drift out of sync with the real one.
2. Every league aggregate filters on it. This is the obvious place for a
   silent bug: someone writes a standings query, forgets the filter, and
   a player who practised forty puzzles quietly dominates the league.
   Make the context an explicit required argument to the aggregation
   functions rather than something with a default, so omitting it is a
   compile error and not a wrong number. Write a test that seeds practice
   games and asserts the standings do not move.

**Practice boards are generated fresh and never drawn from a league slot
that has not yet closed.** If a player could practise on the board that
is about to be their league game, the entire comparison is void. Practice
generation must be a separate call that has no access to the league board
table.

Practice is the natural place to reveal missed sets immediately on
abandonment — there is no one to leak to, and seeing what you missed is
the point of practising.

Keep the practice UI oriented around finishing a session and seeing a
summary, rather than an endless next-puzzle loop with a live-updating
stat line. Same information, and it ends somewhere.

### Note on comparing across modes
Mode B and C boards vary in difficulty — a 2-set board and a 5-set board
are different games. Within a single game slot every player gets the same
board so head-to-head comparison is valid, but season-long aggregates in
Modes B and C are noisier than Mode A. Do not mix modes in one leaderboard.

Since the pool (league days from 2026-10-23, practice from 2026-11-13), N
is flat on 1–10, so a 1-set board and a 10-set board differ by roughly 10×
in solve time. A raw season average of solve times in B/C now mostly
measures which days a player happened to play, and the practice menu's
B/C averages mix games from before and after practice switched. Per-board
or per-N normalisation is the fix, and it matters more than it did. It is
not built yet.

## Card rendering

The reference image is at `docs/reference-cards.png` — match it.

- Render cards as **SVG**, generated from the four attributes. No bitmap
  card images, no sprite sheets.
- One `<Card>` component takes `{count, colour, shape, fill}` and draws it.
  All 81 cards come from that one component.
- Shapes: diamond, squiggle, oval (stadium/rounded-rectangle). The
  squiggle is the fiddly one — it is a specific curved shape, not a
  generic blob. Build it as a bezier path and iterate against the
  reference until it reads right.
- Fills: solid, open (outline only), and striped (horizontal lines). Use
  an SVG `<pattern>` for the stripes, not manually drawn lines.
- Symbols are outlined in the card colour with a consistent stroke weight
  across all three fills.
- Layout: symbols centred, vertically stacked, evenly spaced, with the
  card's footprint identical regardless of count.

Touch targets must be comfortable on an iPhone. Selected cards need an
obvious, non-colour-dependent selected state (border/lift/scale), because
the card colours are already carrying meaning.

Optional, low priority: a colourblind-friendly palette toggle. The
standard red/green/purple is hard for some players. Do not change the
default.

## Telemetry

This is the reason the app exists. Treat it as a first-class feature, not
instrumentation bolted on afterwards.

Capture an append-only event log per game:

```
{ t_ms, type, payload }
```

where `t_ms` is milliseconds since board-reveal, and `type` is one of:

- `card_select` / `card_deselect` — which card
- `set_valid` — the three cards, plus which set index it was
- `set_invalid` — the three cards attempted
- `deal` — extra cards dealt (free-play mode)
- `abandon_prompt` — the give-up confirmation was opened
- `abandon_cancel` — the player backed out and kept playing
- `game_end` — with `reason: "completed" | "abandoned"`

### Abandoning

A game can be given up at any time. The control must be behind a
confirmation step — accidental abandonment would destroy a league entry
— and the confirmation should state what is being lost (elapsed time,
sets found so far).

**The clock keeps running while the confirmation is open.** If it paused,
the abandon prompt would be a free thinking break: open it, study the
board, cancel. Do not pause it.

Capture the near-misses. A player who opened the prompt at 4:32 and
backed out is a more interesting data point than one who never
considered it, and it costs nothing to record.

**Abandonment is not completion, and the scoring must not conflate them.**
An abandoned game has a *shorter* elapsed time than a completed one, so
any average-solve-time statistic that includes abandoned games actively
rewards giving up. Aggregate solve times over completed games only.
Abandonment feeds the completion-rate statistic, which is where it
belongs and is the reason that statistic is worth having.

**Do not reveal the missed sets on abandonment while the league slot is
still open.** Every member of a league plays the same board; showing the
solution to whoever quits first hands them something they can pass on.
Reveal after the slot closes, not before. In single-player practice
outside a league, reveal immediately — seeing what you missed is the
whole value.

Everything else is derived from this log, not stored separately: time to
first set, interval between consecutive sets, error count, error rate,
completion, total time. Derive on read. Do not compute and store summary
stats that could drift from the log.

Keep the log as plain JSON. In slice 1 it goes to `localStorage`; in
slice 3 the same shape is posted to the server. Design it now so that
transition is a change of transport only.

## Architecture

**Slice 1:**
- Vite + React + TypeScript, strict mode
- PWA manifest and service worker so it installs to the iPhone home screen
- Deployed static to Cloudflare Pages or Vercel
- No backend, no server to keep running

**Slice 2–3 (decided, not yet built):**
- Supabase for auth and Postgres, with row-level security
- **Boards are generated server-side.** League comparison is meaningless
  unless every player in the league receives a byte-identical board, and
  the client must never receive the deck order or the precomputed
  solution.
- Set validation stays client-side for instant feedback (it is trivially
  computable from the visible cards anyway, so this leaks nothing) with
  a server-side audit of the submitted event log.

Be honest about the anti-cheat ceiling: client timestamps are spoofable
by anyone willing to open devtools. The server can bound the window
between board-serve and submission, and that is enough for a league of
people who know each other. Do not build more than that.

## Working conventions

- **Game logic gets tests first.** Set detection, board generation, and
  set enumeration are pure functions with unambiguous correct answers.
  Write the tests, then implement. Vitest.
- Verify the deck is exactly 81 unique cards, that the O(n²) and O(n³)
  set enumerations agree, and that a known-set and known-non-set triple
  classify correctly.
- Game logic, board generation, and telemetry live in pure modules with
  no React imports.
- Small commits, one concern each. Commit before starting anything
  structural so I can roll back.
- Ask before adding a dependency. This project should stay close to
  vanilla; a card game does not need a state management library.
- If a requirement here is ambiguous, ask rather than guessing. The
  six-set board question above is the known one — there may be others.
