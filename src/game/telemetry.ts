/**
 * Telemetry: the append-only event log and the statistics derived from it.
 *
 * This is the reason the app exists. It is pure and dependency-free — the clock
 * is injected, storage is someone else's job — so the exact same records that
 * go to localStorage in slice 1 are POSTed to the server unchanged in slice 3.
 * Only the transport changes.
 *
 * Two rules keep practice out of league scoring, and both are enforced here:
 *   1. Every record carries an explicit `context`. One pipeline, one schema —
 *      practice is a flag, never a parallel system.
 *   2. Every aggregate takes `context` (and `mode`) as REQUIRED arguments, so
 *      forgetting to filter is a compile error, not a silently wrong number.
 */

import type { Mode } from './board'
import { percentile } from './pace'

/** League play and practice share one pipeline; this flag is what separates them. */
export type GameContext = 'league' | 'practice'

/** Board index of a card (0..boardSize-1), not its deck id. Events are board-relative. */
export type CardIndex = number

/**
 * One entry in the append-only log. `t_ms` is milliseconds since board reveal;
 * `type` and `payload` describe what happened. Everything is derived from this
 * — nothing summary is stored, so nothing can drift from the log.
 */
export type TelemetryEvent =
  | { t_ms: number; type: 'card_select'; payload: { card: CardIndex } }
  | { t_ms: number; type: 'card_deselect'; payload: { card: CardIndex } }
  | { t_ms: number; type: 'set_valid'; payload: { cards: [CardIndex, CardIndex, CardIndex]; setIndex: number } }
  | { t_ms: number; type: 'set_invalid'; payload: { cards: [CardIndex, CardIndex, CardIndex] } }
  // A valid set the player had already found — a wasted re-selection, not an error.
  | { t_ms: number; type: 'set_duplicate'; payload: { cards: [CardIndex, CardIndex, CardIndex]; setIndex: number } }
  | { t_ms: number; type: 'deal'; payload: { added: number } }
  // Mode C: the player declared "done". `complete` false = premature; `penaltyMs`
  // is the penalty this attempt cost (0 for the final, correct done).
  | { t_ms: number; type: 'done_attempt'; payload: { complete: boolean; penaltyMs: number } }
  | { t_ms: number; type: 'abandon_prompt'; payload: Record<string, never> }
  | { t_ms: number; type: 'abandon_cancel'; payload: Record<string, never> }
  | { t_ms: number; type: 'game_end'; payload: { reason: 'completed' | 'abandoned' } }

export type TelemetryEventType = TelemetryEvent['type']

/**
 * One game's record: the event log plus the minimal metadata needed to place it
 * (who, which context, which mode). No derived statistics live here — those are
 * computed on read by {@link deriveStats}. `totalSets` is a property of the
 * board (the system always knows it), not a summary, so it is safe to store.
 */
export interface GameRecord {
  readonly id: string
  readonly player: string
  readonly context: GameContext
  readonly mode: Mode
  /** Total sets on the board. Mode A is always 6; Mode B is system-known. */
  readonly totalSets: number
  /** Wall-clock epoch ms at board reveal, for ordering a player's history. */
  readonly startedAtMs: number
  /** Optional link to a stored league board (slice 3). */
  readonly boardId?: string
  readonly events: TelemetryEvent[]
}

/**
 * Accumulates the event log for a single game. Pure given its injected clock:
 * `now()` supplies wall-clock ms, and every event is stamped relative to the
 * reveal time captured at construction. No React, no storage, no globals.
 */
export class GameRecorder {
  private readonly id: string
  private readonly player: string
  private readonly context: GameContext
  private readonly mode: Mode
  private readonly totalSets: number
  private readonly boardId: string | undefined
  private readonly now: () => number
  private readonly startedAtMs: number
  private readonly events: TelemetryEvent[] = []
  /** Accumulated Mode C penalty; folded into every event's t_ms so the final
   * time already reflects the penalties. */
  private penaltyMs = 0

  constructor(opts: {
    id: string
    player: string
    context: GameContext
    mode: Mode
    totalSets: number
    now: () => number
    boardId?: string
  }) {
    this.id = opts.id
    this.player = opts.player
    this.context = opts.context
    this.mode = opts.mode
    this.totalSets = opts.totalSets
    this.boardId = opts.boardId
    this.now = opts.now
    this.startedAtMs = opts.now()
  }

  /** Wall-clock ms captured at board reveal. For a UI live clock. */
  startTimeMs(): number {
    return this.startedAtMs
  }

  /** Milliseconds since board reveal (including any Mode C penalty). */
  private t(): number {
    return this.now() - this.startedAtMs + this.penaltyMs
  }

  /** Add a Mode C time penalty, applied to this and all later events. */
  addPenalty(ms: number): void {
    this.penaltyMs += ms
  }

  /** Mode C: the player declared "done"; `complete` false means premature. */
  doneAttempt(complete: boolean, penaltyMs: number): void {
    this.events.push({ t_ms: this.t(), type: 'done_attempt', payload: { complete, penaltyMs } })
  }

  cardSelect(card: CardIndex): void {
    this.events.push({ t_ms: this.t(), type: 'card_select', payload: { card } })
  }

  cardDeselect(card: CardIndex): void {
    this.events.push({ t_ms: this.t(), type: 'card_deselect', payload: { card } })
  }

  setValid(cards: [CardIndex, CardIndex, CardIndex], setIndex: number): void {
    this.events.push({ t_ms: this.t(), type: 'set_valid', payload: { cards, setIndex } })
  }

  setInvalid(cards: [CardIndex, CardIndex, CardIndex]): void {
    this.events.push({ t_ms: this.t(), type: 'set_invalid', payload: { cards } })
  }

  /** A valid set the player had already found (re-selected). */
  setDuplicate(cards: [CardIndex, CardIndex, CardIndex], setIndex: number): void {
    this.events.push({ t_ms: this.t(), type: 'set_duplicate', payload: { cards, setIndex } })
  }

  deal(added: number): void {
    this.events.push({ t_ms: this.t(), type: 'deal', payload: { added } })
  }

  abandonPrompt(): void {
    this.events.push({ t_ms: this.t(), type: 'abandon_prompt', payload: {} })
  }

  abandonCancel(): void {
    this.events.push({ t_ms: this.t(), type: 'abandon_cancel', payload: {} })
  }

  end(reason: 'completed' | 'abandoned'): void {
    this.events.push({ t_ms: this.t(), type: 'game_end', payload: { reason } })
  }

  /** Snapshot the accumulated record. The events array is copied defensively. */
  record(): GameRecord {
    const record: GameRecord = {
      id: this.id,
      player: this.player,
      context: this.context,
      mode: this.mode,
      totalSets: this.totalSets,
      startedAtMs: this.startedAtMs,
      events: this.events.slice(),
    }
    return this.boardId === undefined ? record : { ...record, boardId: this.boardId }
  }
}

/** Everything worth knowing about one game, all derived from its event log. */
export interface GameStats {
  /** t_ms of game_end, or null if the game never ended. */
  totalTimeMs: number | null
  /** t_ms of the first valid set, or null if none was found. */
  timeToFirstSetMs: number | null
  /** Gaps between consecutive valid sets (length = setsFound - 1). */
  setIntervalsMs: number[]
  setsFound: number
  /** Number of invalid set attempts. */
  errorCount: number
  /** Invalid attempts as a fraction of all attempts; 0 when there were none. */
  errorRate: number
  /** Re-selections of an already-found set (wasted, but not errors). */
  duplicateCount: number
  /** Mode C: premature "done" declarations (each cost an escalating penalty). */
  falseDones: number
  /** Mode C: total time added by penalties (already included in totalTimeMs). */
  penaltyMs: number
  completed: boolean
  abandoned: boolean
  /** How many times the give-up prompt was opened (near-misses included). */
  abandonPrompts: number
}

/** Default Mode C base penalty; the nth premature done costs BASE * 2^(n-1).
 * A league may override this via leagues.penalty_base_ms. */
export const MODE_C_BASE_PENALTY_MS = 5000

/** Derive a game's statistics from its log. Never stored — computed on read. */
export function deriveStats(record: GameRecord): GameStats {
  const validTimes: number[] = []
  let errorCount = 0
  let duplicateCount = 0
  let falseDones = 0
  let penaltyMs = 0
  let abandonPrompts = 0
  let totalTimeMs: number | null = null
  let completed = false
  let abandoned = false

  for (const ev of record.events) {
    switch (ev.type) {
      case 'set_valid':
        validTimes.push(ev.t_ms)
        break
      case 'set_invalid':
        errorCount++
        break
      case 'set_duplicate':
        duplicateCount++
        break
      case 'done_attempt':
        if (!ev.payload.complete) falseDones++
        penaltyMs += ev.payload.penaltyMs
        break
      case 'abandon_prompt':
        abandonPrompts++
        break
      case 'game_end':
        totalTimeMs = ev.t_ms
        completed = ev.payload.reason === 'completed'
        abandoned = ev.payload.reason === 'abandoned'
        break
      default:
        break
    }
  }

  const setIntervalsMs: number[] = []
  for (let i = 1; i < validTimes.length; i++) {
    setIntervalsMs.push(validTimes[i]! - validTimes[i - 1]!)
  }

  const attempts = validTimes.length + errorCount
  return {
    totalTimeMs,
    timeToFirstSetMs: validTimes.length > 0 ? validTimes[0]! : null,
    setIntervalsMs,
    setsFound: validTimes.length,
    errorCount,
    errorRate: attempts > 0 ? errorCount / attempts : 0,
    duplicateCount,
    falseDones,
    penaltyMs,
    completed,
    abandoned,
    abandonPrompts,
  }
}

/**
 * When the nth set was found (1-based), in a COMPLETED game. Null for an
 * abandoned game or one with fewer than n sets.
 *
 * Completed only, because a partial game's pace is not the same thing: someone
 * who quits right after their fifth set would otherwise compete on equal terms
 * with someone who went on to finish.
 */
export function timeToSetMs(stats: GameStats, n: number): number | null {
  if (!stats.completed || stats.timeToFirstSetMs === null || stats.setsFound < n || n < 1) return null
  let t = stats.timeToFirstSetMs
  for (let i = 0; i < n - 1; i++) t += stats.setIntervalsMs[i]!
  return t
}

/**
 * How long the board's final set took to find: the gap from the previous find to
 * the last one. Null unless the game was completed — in an abandoned game the
 * final set was never found — and null on a one-set board, where the "final" set
 * is also the first and the figure is really time-to-first-set in disguise.
 *
 * Penalties are inside the gap, as they are in every timing here. In Mode C that
 * is the honest figure: a premature "done" while hunting for the last set is part
 * of how long that set took.
 */
export function finalSetGapMs(stats: GameStats): number | null {
  if (!stats.completed || stats.setIntervalsMs.length === 0) return null
  return stats.setIntervalsMs[stats.setIntervalsMs.length - 1]!
}

/** One found set on the solve timeline, with what happened in the gap before it. */
export interface TimelineStep {
  /** Index into the board's solution (set_valid payload). */
  setIndex: number
  cards: readonly [number, number, number]
  /** Cumulative time when this set was found (ms since reveal). */
  atMs: number
  /** Time since the previous set (or since reveal, for the first). */
  sincePrevMs: number
  /** Invalid attempts in the gap before this set. */
  falseBefore: number
  /** Already-found re-selections in the gap before this set. */
  duplicatesBefore: number
}

export interface SolveTimeline {
  steps: TimelineStep[]
  /** Attempts after the last set was found (e.g. before giving up). */
  trailingFalse: number
  trailingDuplicates: number
  endMs: number | null
  completed: boolean
}

/**
 * Reconstruct the play-by-play from the event log: when each set was found and
 * how many wrong / already-found attempts happened in each gap. Pure, derive on
 * read — the raw log stays the single source of truth.
 */
export function deriveTimeline(record: GameRecord): SolveTimeline {
  const steps: TimelineStep[] = []
  let prevMs = 0
  let falseSince = 0
  let dupSince = 0
  let endMs: number | null = null
  let completed = false

  for (const ev of record.events) {
    switch (ev.type) {
      case 'set_invalid':
        falseSince++
        break
      case 'set_duplicate':
        dupSince++
        break
      case 'set_valid':
        steps.push({
          setIndex: ev.payload.setIndex,
          cards: ev.payload.cards,
          atMs: ev.t_ms,
          sincePrevMs: ev.t_ms - prevMs,
          falseBefore: falseSince,
          duplicatesBefore: dupSince,
        })
        prevMs = ev.t_ms
        falseSince = 0
        dupSince = 0
        break
      case 'game_end':
        endMs = ev.t_ms
        completed = ev.payload.reason === 'completed'
        break
      default:
        break
    }
  }

  return { steps, trailingFalse: falseSince, trailingDuplicates: dupSince, endMs, completed }
}

/** One set a player found, picked out of their timeline. */
export interface SetHighlight {
  /** Index into the board's solution — the same number for every player, since
   * everyone in a league slot plays the identical board. */
  setIndex: number
  /** Which find this was for this player: 1 = their first. */
  ordinal: number
  /** Cumulative time when they found it. */
  atMs: number
  /** Gap since their previous set (since reveal, for the first). */
  sincePrevMs: number
}

export interface MatchHighlights {
  /**
   * The set that cost the most: the longest gap between two consecutive finds.
   * The opening gap is excluded — "how long to get started" is its own
   * statistic, and counting it would name the first set as hardest in nearly
   * every game. Null for a player who found fewer than two sets.
   */
  hardest: SetHighlight | null
  /** The last set they found; null if they found none. */
  last: SetHighlight | null
}

/**
 * The two sets worth reporting for one player on one board. Identity is the
 * board-relative `setIndex` only — never the cards — so this can be shown to
 * everyone who played, including someone who gave up, without handing them a
 * solution to pass on.
 */
export function matchHighlights(events: readonly TelemetryEvent[]): MatchHighlights {
  const { steps } = deriveTimeline({ events } as GameRecord)
  const at = (i: number): SetHighlight => ({
    setIndex: steps[i]!.setIndex,
    ordinal: i + 1,
    atMs: steps[i]!.atMs,
    sincePrevMs: steps[i]!.sincePrevMs,
  })

  let hardestAt: number | null = null
  // From 1: index 0's gap is the opening, which is not a stall between sets.
  for (let i = 1; i < steps.length; i++) {
    if (hardestAt === null || steps[i]!.sincePrevMs > steps[hardestAt]!.sincePrevMs) hardestAt = i
  }

  return {
    hardest: hardestAt === null ? null : at(hardestAt),
    last: steps.length > 0 ? at(steps.length - 1) : null,
  }
}

/**
 * How close a player's find order came to the board's canonical scan order.
 *
 * The ideal is what an exhaustive scanner produces: pin the first card, sweep
 * for every set containing it, then pin the second, and so on. That is exactly
 * the order enumerateSets emits, and board.sets is stored in it — so a set's
 * index IS its ideal rank, and this needs nothing but the event log. No board,
 * no solution, nothing new sent to the client or stored.
 *
 * Scored as the share of set PAIRS found in scan order (Kendall's tau-a, shifted
 * into 0..1). A rate is used rather than exact-position matches because a single
 * early find shifts every later position, which would score a near-perfect
 * sequence at nearly zero.
 */
export interface ScanOrderScore {
  /** Sets the score is over — the ones the player actually found. */
  setsFound: number
  inOrderPairs: number
  totalPairs: number
  /** inOrderPairs / totalPairs. 0.5 is chance, 1 a perfect scan, 0 exact reverse. */
  inOrderRate: number
  /** Kendall's tau-a, = 2 * inOrderRate - 1. Same information, familiar scale. */
  tau: number
}

/**
 * Below this many finds the score is noise, not signal: with two sets there are
 * only two possible orders, so the "metric" is a coin flip.
 */
export const MIN_SETS_FOR_SCAN_ORDER = 4

/** Null when too few sets were found for the number to mean anything. */
export function scanOrderScore(events: readonly TelemetryEvent[]): ScanOrderScore | null {
  const order: number[] = []
  for (const ev of events) {
    if (ev.type === 'set_valid') order.push(ev.payload.setIndex)
  }
  if (order.length < MIN_SETS_FOR_SCAN_ORDER) return null

  // O(k²) over at most ~14 sets. Indices are distinct: a set can only be found
  // once, and re-selecting it logs set_duplicate instead.
  let inOrderPairs = 0
  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j < order.length; j++) {
      if (order[i]! < order[j]!) inOrderPairs++
    }
  }
  const totalPairs = (order.length * (order.length - 1)) / 2
  const inOrderRate = inOrderPairs / totalPairs
  return {
    setsFound: order.length,
    inOrderPairs,
    totalPairs,
    inOrderRate,
    tau: 2 * inOrderRate - 1,
  }
}

/**
 * Name a set by its position in the board's solution: A, B, C…
 *
 * The letter is a label, not a hint — it says nothing about which cards the set
 * is made of. It is worth having because every player in a league slot gets the
 * identical board, so the same letter means the same set for everyone.
 *
 * Lives here rather than in the UI because the find-order string below is built
 * from it, and `game/` must not import from `ui/`. ui/format re-exports it, so
 * there is still exactly one definition.
 */
export function setLabel(setIndex: number): string {
  return String.fromCharCode(65 + (setIndex % 26))
}

/**
 * How cleanly a game was played, read off the find-order string.
 *
 * - perfect        — one clean sweep, no repeats, no false sets: ABCDEF
 * - almost-perfect — one clean sweep with repeats but no false sets: ABCcDEF
 * - mocked         — Mode A only: a completed game with at least nine errors
 *                    (repeats and false sets together), at least three of them
 *                    false sets. Order is irrelevant. Whether it is actually
 *                    mocked, and how, is a per-game roll (see ui/mocking.ts).
 * - other          — anything else
 *
 * "Clean sweep" is the same test as always: first finds in canonical scan order
 * or its exact reverse. Only a COMPLETED game can earn either label — someone who
 * gave up having found A, C and E in order did not play perfectly, however tidy
 * the letters look.
 *
 * Nor can a board with fewer than {@link MIN_SETS_FOR_ORDER} sets (Modes B and
 * C): one set is always in order and two always form a sweep, so there is no
 * way to play them other than "perfectly", and the label would mean nothing.
 */
export type OrderRating = 'perfect' | 'almost-perfect' | 'mocked' | 'other'

export interface FindOrder {
  /**
   * Everything the player submitted, in order. Upper case is a new find; lower
   * case is a set re-submitted after it was already found; "x" is a false set —
   * three cards that were not a set at all. "ABCbDxxEF" is: found A, B, C,
   * re-picked B, found D, two false sets, then found E and F.
   *
   * "x" cannot collide with a repeat letter: 12 cards hold at most 14 sets, so
   * set letters stop at N.
   */
  text: string
  rating: OrderRating
}

/**
 * The find-order string for one game.
 *
 * Deliberately a rating, not a score. How far from canonical an order is has a
 * metric already — scanOrderScore — and a second scale here would be the same
 * fact told twice on a different footing.
 */
export const MIN_SETS_FOR_ORDER = 3

/**
 * `totalSets` is the number of sets on the board — required, so no caller can
 * forget that a tiny board cannot be rated.
 */
export function findOrderString(
  events: readonly TelemetryEvent[],
  mode: Mode,
  totalSets: number,
): FindOrder | null {
  const parts: string[] = []
  const order: number[] = []
  let repeats = 0
  let falseSets = 0
  let completed = false
  for (const ev of events) {
    if (ev.type === 'set_valid') {
      parts.push(setLabel(ev.payload.setIndex))
      order.push(ev.payload.setIndex)
    } else if (ev.type === 'set_duplicate') {
      parts.push(setLabel(ev.payload.setIndex).toLowerCase())
      repeats++
    } else if (ev.type === 'set_invalid') {
      parts.push('x')
      falseSets++
    } else if (ev.type === 'game_end') {
      completed = ev.payload.reason === 'completed'
    }
  }
  if (order.length === 0) return null

  // One clean sweep: first finds strictly ascending or strictly descending.
  // Repeats and false sets never reach `order`, so they cannot bend it.
  let ascending = true
  let descending = true
  for (let i = 1; i < order.length; i++) {
    if (order[i]! < order[i - 1]!) ascending = false
    if (order[i]! > order[i - 1]!) descending = false
  }
  const sweep = ascending || descending

  let rating: OrderRating = 'other'
  if (completed && sweep && falseSets === 0 && totalSets >= MIN_SETS_FOR_ORDER) {
    rating = repeats === 0 ? 'perfect' : 'almost-perfect'
  } else if (completed && mode === 'A' && falseSets >= 3 && repeats + falseSets >= 9) {
    rating = 'mocked'
  }
  return { text: parts.join(''), rating }
}

/**
 * Gave up with nothing left to find: every set on the board already found, and
 * the player quit instead of pressing Done. Only Mode C can produce it (A and B
 * end themselves on the last set), and it is still a give-up — it ranks and
 * scores as one. It is only worth saying, loudly.
 *
 * Telling anyone this leaks nothing: there are no missed sets to reveal, and
 * the count it implies is the one every finisher's row already shows.
 */
export function gaveUpWithAllFound(stats: GameStats, totalSets: number): boolean {
  return stats.abandoned && totalSets > 0 && stats.setsFound >= totalSets
}

/**
 * Mode C only: the gap between finding the last set and pressing "Done"
 * successfully — how long the player sat there unsure they were finished.
 *
 * Premature dones are excluded by construction: only the successful press ends
 * the window, and any premature one necessarily happened before the last set was
 * found (a press with every set found is what makes it successful). So no
 * penalty can fall inside the window either, and the figure is clean.
 *
 * Null in Modes A and B, which end themselves the moment the last set is found
 * and so have no dithering to measure.
 */
export function ditheringMs(events: readonly TelemetryEvent[]): number | null {
  let lastSetMs: number | null = null
  for (const ev of events) {
    if (ev.type === 'set_valid') lastSetMs = ev.t_ms
    else if (ev.type === 'done_attempt' && ev.payload.complete) {
      return lastSetMs === null ? null : Math.max(0, ev.t_ms - lastSetMs)
    }
  }
  return null
}

/**
 * Records matching a context and mode. The obvious place for a silent bug is a
 * query that forgets this filter, so `context` and `mode` are required and there
 * is no default — omitting either fails to compile. Modes are never mixed in one
 * aggregate (a 2-set and a 5-set Mode B board are different games).
 */
function select(records: readonly GameRecord[], context: GameContext, mode: Mode): GameRecord[] {
  return records.filter((r) => r.context === context && r.mode === mode)
}

export interface SolveTimeAggregate {
  gamesCompleted: number
  meanTotalTimeMs: number | null
  meanTimeToFirstSetMs: number | null
  /** Middle solve time; one disastrous game barely moves it. */
  medianTotalTimeMs: number | null
  /** 5th percentile: a good day, without one fluke defining it. */
  p5TotalTimeMs: number | null
  /** 95th percentile: a bad day, likewise. */
  p95TotalTimeMs: number | null
}

/**
 * Aggregate solve times over COMPLETED games only. An abandoned game has a
 * shorter elapsed time, so counting it would reward giving up — it is excluded
 * here and shows up only in {@link completionRate}.
 */
export function aggregateSolveTimes(
  records: readonly GameRecord[],
  context: GameContext,
  mode: Mode,
): SolveTimeAggregate {
  const completed = select(records, context, mode)
    .map(deriveStats)
    .filter((s) => s.completed)

  if (completed.length === 0) {
    return {
      gamesCompleted: 0,
      meanTotalTimeMs: null,
      meanTimeToFirstSetMs: null,
      medianTotalTimeMs: null,
      p5TotalTimeMs: null,
      p95TotalTimeMs: null,
    }
  }

  const totals = completed.map((s) => s.totalTimeMs ?? 0)
  const sorted = [...totals].sort((a, b) => a - b)
  const meanTotalTimeMs = mean(totals)
  const firstSetTimes = completed
    .map((s) => s.timeToFirstSetMs)
    .filter((t): t is number => t !== null)

  return {
    gamesCompleted: completed.length,
    meanTotalTimeMs,
    meanTimeToFirstSetMs: firstSetTimes.length > 0 ? mean(firstSetTimes) : null,
    medianTotalTimeMs: percentile(sorted, 0.5),
    p5TotalTimeMs: percentile(sorted, 0.05),
    p95TotalTimeMs: percentile(sorted, 0.95),
  }
}

/**
 * Fraction of games (in the given context and mode) that were completed rather
 * than abandoned. This is where abandonment belongs, and the reason the
 * statistic is worth having.
 */
export function completionRate(
  records: readonly GameRecord[],
  context: GameContext,
  mode: Mode,
): number {
  const games = select(records, context, mode).map(deriveStats)
  const ended = games.filter((s) => s.completed || s.abandoned)
  if (ended.length === 0) return 0
  return ended.filter((s) => s.completed).length / ended.length
}

export interface StandingRow {
  player: string
  gamesCompleted: number
  meanTotalTimeMs: number
}

/**
 * League standings for one context and mode: mean solve time per player over
 * their completed games, fastest first. Practice records filter out by
 * construction, so no amount of practising can move a league leaderboard.
 */
export function standings(
  records: readonly GameRecord[],
  context: GameContext,
  mode: Mode,
): StandingRow[] {
  const byPlayer = new Map<string, number[]>()
  for (const record of select(records, context, mode)) {
    const stats = deriveStats(record)
    if (!stats.completed || stats.totalTimeMs === null) continue
    const times = byPlayer.get(record.player) ?? []
    times.push(stats.totalTimeMs)
    byPlayer.set(record.player, times)
  }

  const rows: StandingRow[] = []
  for (const [player, times] of byPlayer) {
    rows.push({ player, gamesCompleted: times.length, meanTotalTimeMs: mean(times) })
  }
  // Fastest mean first; ties broken by player id for a stable, deterministic order.
  rows.sort((a, b) => a.meanTotalTimeMs - b.meanTotalTimeMs || a.player.localeCompare(b.player))
  return rows
}

/** A single game that holds some superlative, identified by its record id. */
export interface Superlative {
  gameId: string
  value: number
}

/**
 * One player's history in a league, for their performance page.
 *
 * The means cover COMPLETED games only, for the reason given on
 * {@link aggregateSolveTimes}: an abandoned game is shorter, so counting it
 * would make giving up look like improvement. Giving up is reported on its own
 * as `gamesGivenUp`. The superlatives are over every game played — a disastrous
 * game still counts as your worst even if you walked away from it, except
 * `fastest`, which can only come from a game that actually finished.
 */
export interface PlayerSummary {
  gamesPlayed: number
  gamesCompleted: number
  gamesGivenUp: number
  completionRate: number
  meanTotalTimeMs: number | null
  meanTimeToFirstSetMs: number | null
  meanErrorRate: number | null
  fastest: Superlative | null
  mostErrors: Superlative | null
  longestStall: Superlative | null
  mostFalseDones: Superlative | null
  /**
   * Mean share of set pairs found in canonical scan order, over the completed
   * games long enough to score. Null when no game qualifies. Per-game this
   * number is noisy — six sets is fifteen pairs — so it is only ever reported
   * as a season aggregate.
   */
  scanOrder: { rate: number; games: number } | null
}

export function summarisePlayer(
  records: readonly GameRecord[],
  context: GameContext,
  mode: Mode,
): PlayerSummary {
  const selected = select(records, context, mode)
  const games = selected.map((r) => ({ id: r.id, stats: deriveStats(r) }))
  const completed = games.filter((g) => g.stats.completed)

  // Completed games only, like the means above — one rule for the whole page.
  const scanRates = selected
    .filter((r) => deriveStats(r).completed)
    .map((r) => scanOrderScore(r.events))
    .filter((s): s is ScanOrderScore => s !== null)
    .map((s) => s.inOrderRate)

  // Strict >, so the earliest game wins a tie and the result is deterministic.
  const best = (
    pick: (g: (typeof games)[number]) => number,
    from: typeof games = games,
  ): Superlative | null => {
    let top: Superlative | null = null
    for (const g of from) {
      const value = pick(g)
      if (value > 0 && (top === null || value > top.value)) top = { gameId: g.id, value }
    }
    return top
  }

  let fastest: Superlative | null = null
  for (const g of completed) {
    const t = g.stats.totalTimeMs
    if (t !== null && (fastest === null || t < fastest.value)) fastest = { gameId: g.id, value: t }
  }

  const firstSetTimes = completed
    .map((g) => g.stats.timeToFirstSetMs)
    .filter((t): t is number => t !== null)

  return {
    gamesPlayed: games.length,
    gamesCompleted: completed.length,
    gamesGivenUp: games.filter((g) => g.stats.abandoned).length,
    completionRate: completionRate(records, context, mode),
    meanTotalTimeMs:
      completed.length > 0 ? mean(completed.map((g) => g.stats.totalTimeMs ?? 0)) : null,
    meanTimeToFirstSetMs: firstSetTimes.length > 0 ? mean(firstSetTimes) : null,
    meanErrorRate: completed.length > 0 ? mean(completed.map((g) => g.stats.errorRate)) : null,
    fastest,
    mostErrors: best((g) => g.stats.errorCount),
    longestStall: best((g) =>
      g.stats.setIntervalsMs.length > 0 ? Math.max(...g.stats.setIntervalsMs) : 0,
    ),
    mostFalseDones: best((g) => g.stats.falseDones),
    scanOrder:
      scanRates.length > 0 ? { rate: mean(scanRates), games: scanRates.length } : null,
  }
}

function mean(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length
}
