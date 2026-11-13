/**
 * Practice boards.
 *
 * Practice Mode A is the ordinary six-set generator. Practice Modes B and C
 * match a league pool day: draw N uniformly from 1–10, then deal until a board
 * has exactly N sets. A pool day draws its board from the precomputed pool;
 * practice deals one live instead, because practice must never touch the league
 * board table (CLAUDE.md, "Practice mode").
 *
 * Nothing here is seed-pinned. Practice runs on Math.random and is never redrawn,
 * so this module can change freely — unlike `generateBoard` in board.ts, which
 * rebuilds stored league days and must never change. That is why practice gets
 * its own deal rather than a tweak to `generateModeB/C`.
 *
 * Pure like board.ts: everything is drawn from an explicit RNG.
 */

import { cardFromId, cardId, DECK_SIZE } from './cards'
import { completingCard, enumerateSets } from './set'
import { BOARD_SIZE, generateModeA, type Board, type Mode, type RNG } from './board'
import { MAX_POOL_SETS } from './relabel'

/**
 * Safety cap on deals for one practice board. Exactly ten sets turns up about
 * once in 37,000 random deals, so board.ts's 100,000-deal cap would fail about
 * one 10-set board in 15. At two million the chance of hitting the cap is about
 * e^-54; its only job is to turn a bug into a loud failure.
 */
const MAX_PRACTICE_DEALS = 2_000_000

/** N for a practice B/C board: uniform on 1..10, like a league pool day. */
export function drawPracticeSetCount(rng: RNG): number {
  return 1 + Math.floor(rng() * MAX_POOL_SETS)
}

/**
 * THIRD[a * 81 + b] is the id of the card completing a set with cards a and b,
 * built once from set.ts's completingCard so the two can never disagree.
 */
const THIRD: Uint8Array = (() => {
  const t = new Uint8Array(DECK_SIZE * DECK_SIZE)
  for (let a = 0; a < DECK_SIZE; a++) {
    for (let b = 0; b < DECK_SIZE; b++) t[a * DECK_SIZE + b] = cardId(completingCard(cardFromId(a), cardFromId(b)))
  }
  return t
})()

/** Scratch marks for countSetsById; always left all-zero between calls. */
const onBoard = new Uint8Array(DECK_SIZE)

/**
 * Count the sets among `count` distinct card ids at the front of `ids`. The same
 * pair-and-lookup method as set.ts's countSets, on plain integers with no
 * allocation: it runs tens of thousands of times for one 10-set board, where
 * countSets's per-call Map and per-pair card objects cost ~6× the time. Each set
 * is seen once from each of its three pairs, hence the division.
 */
export function countSetsById(ids: ArrayLike<number>, count: number = ids.length): number {
  for (let i = 0; i < count; i++) onBoard[ids[i]!] = 1
  let pairs = 0
  for (let i = 0; i < count; i++) {
    const row = ids[i]! * DECK_SIZE
    for (let j = i + 1; j < count; j++) pairs += onBoard[THIRD[row + ids[j]!]!]!
  }
  for (let i = 0; i < count; i++) onBoard[ids[i]!] = 0
  return pairs / 3
}

/**
 * Deal a board with exactly `target` sets by plain rejection sampling, as
 * scripts/gen-board-pool.ts does offline: deal 12, keep it if it has exactly
 * `target` sets. No construction or hill-climbing, which would leave structure.
 *
 * Each deal is the first 12 steps of a Fisher–Yates shuffle — a uniform 12-card
 * draw, already in random display order — rather than a full 80-step shuffle,
 * since only 12 cards are ever looked at. The deck is reused between deals; the
 * draw is uniform whatever order it starts in.
 */
export function generateExactUnknown(mode: 'B' | 'C', target: number, rng: RNG): Board {
  if (!Number.isInteger(target) || target < 1 || target > MAX_POOL_SETS) {
    throw new Error(`practice board: cannot deal ${target} sets (1..${MAX_POOL_SETS} only)`)
  }
  const deck = Uint8Array.from({ length: DECK_SIZE }, (_, id) => id)
  for (let attempts = 1; attempts <= MAX_PRACTICE_DEALS; attempts++) {
    for (let i = 0; i < BOARD_SIZE; i++) {
      const j = i + Math.floor(rng() * (DECK_SIZE - i))
      const tmp = deck[i]!
      deck[i] = deck[j]!
      deck[j] = tmp
    }
    if (countSetsById(deck, BOARD_SIZE) === target) {
      const cards = Array.from(deck.subarray(0, BOARD_SIZE), cardFromId)
      const sets = enumerateSets(cards)
      // Cross-check the fast count against set.ts once per accepted board.
      if (sets.length !== target) throw new Error(`practice board: count mismatch (${sets.length} != ${target})`)
      return { mode, cards, sets, attempts, maxSets: MAX_POOL_SETS }
    }
  }
  throw new Error(`practice board: no ${target}-set board within ${MAX_PRACTICE_DEALS} deals`)
}

/** A practice board for the chosen mode. Practice never reads the league pool. */
export function generatePracticeBoard(mode: Mode, rng: RNG): Board {
  if (mode === 'A') return generateModeA(rng)
  return generateExactUnknown(mode, drawPracticeSetCount(rng), rng)
}
