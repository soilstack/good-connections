import { describe, it, expect } from 'vitest'
import { cardId, fullDeck } from './cards'
import { countSets, enumerateSetsBrute } from './set'
import { mulberry32, shuffle, BOARD_SIZE, MODE_A_SET_COUNT } from './board'
import { MAX_POOL_SETS } from './relabel'
import { countSetsById, drawPracticeSetCount, generateExactUnknown, generatePracticeBoard } from './practiceBoard'

describe('countSetsById', () => {
  it('agrees with countSets on 20,000 random boards', () => {
    const rng = mulberry32(31337)
    for (let b = 0; b < 20_000; b++) {
      const cards = shuffle(fullDeck(), rng).slice(0, BOARD_SIZE)
      expect(countSetsById(cards.map(cardId))).toBe(countSets(cards))
    }
  })

  it('agrees on boards rich in sets, where a miscount would show', () => {
    // A whole 9-card plane of AG(4,3) holds 12 sets; the full deck holds 1,080.
    const plane = [0, 1, 2, 3, 4, 5, 6, 7, 8]
    expect(countSetsById(plane)).toBe(12)
    expect(countSetsById(fullDeck().map(cardId))).toBe(1080)
  })

  it('counts only the first `count` ids when given a count', () => {
    const ids = [0, 1, 2, 40, 41, 42]
    expect(countSetsById(ids, 3)).toBe(1)
  })
})

describe('drawPracticeSetCount', () => {
  it('draws every N from 1 to 10 equally often', () => {
    const rng = mulberry32(7)
    const draws = 100_000
    const hist = new Map<number, number>()
    for (let i = 0; i < draws; i++) {
      const n = drawPracticeSetCount(rng)
      hist.set(n, (hist.get(n) ?? 0) + 1)
    }
    expect([...hist.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    // Expect 10,000 each; one standard deviation is ~95, so ±500 is five.
    for (const count of hist.values()) {
      expect(count).toBeGreaterThan(9_500)
      expect(count).toBeLessThan(10_500)
    }
  })

  it('maps the ends of [0, 1) to 1 and 10', () => {
    expect(drawPracticeSetCount(() => 0)).toBe(1)
    expect(drawPracticeSetCount(() => 0.999999)).toBe(10)
  })
})

describe('generateExactUnknown', () => {
  it('deals a board with exactly N sets, for every N from 1 to 10', () => {
    for (let n = 1; n <= MAX_POOL_SETS; n++) {
      const board = generateExactUnknown('B', n, mulberry32(1000 + n))
      expect(board.mode).toBe('B')
      expect(board.cards).toHaveLength(12)
      expect(new Set(board.cards.map(cardId)).size).toBe(12)
      expect(board.sets).toHaveLength(n)
      expect(board.sets).toEqual(enumerateSetsBrute(board.cards))
      expect(board.attempts).toBeGreaterThanOrEqual(1)
      expect(board.maxSets).toBe(MAX_POOL_SETS)
    }
  })

  it('refuses an N it cannot or should not deal', () => {
    for (const n of [0, 11, 14, 2.5, Number.NaN]) {
      expect(() => generateExactUnknown('C', n, mulberry32(1))).toThrow()
    }
  })

  it('MEASUREMENT: deals per board and time per board at the top counts', () => {
    // A 10-set board is about 1 in 37,000 random deals, so this is the slow end
    // of practice. Reported for visibility, not asserted tightly.
    for (const n of [8, 9, 10]) {
      const boards = n === 10 ? 4 : 10
      let deals = 0
      const start = performance.now()
      for (let s = 0; s < boards; s++) deals += generateExactUnknown('C', n, mulberry32(5000 + 31 * s + n)).attempts
      const ms = (performance.now() - start) / boards
      // eslint-disable-next-line no-console
      console.log(`practice N=${n}: average ${Math.round(deals / boards)} deals, ${ms.toFixed(1)} ms per board`)
      expect(ms).toBeLessThan(2_000)
    }
  })
})

describe('generatePracticeBoard', () => {
  it('leaves Mode A at exactly six sets', () => {
    for (let seed = 0; seed < 20; seed++) {
      expect(generatePracticeBoard('A', mulberry32(seed)).sets).toHaveLength(MODE_A_SET_COUNT)
    }
  })

  it("gives a B/C board whose set count is the uniform draw it started with", () => {
    for (let seed = 0; seed < 25; seed++) {
      for (const mode of ['B', 'C'] as const) {
        // The first number off the stream picks N; the board must have exactly that.
        const expected = drawPracticeSetCount(mulberry32(seed))
        const board = generatePracticeBoard(mode, mulberry32(seed))
        expect(board.mode).toBe(mode)
        expect(board.sets).toHaveLength(expected)
        expect(board.maxSets).toBe(MAX_POOL_SETS)
      }
    }
  })

  it('is deterministic for a given rng seed', () => {
    const a = generatePracticeBoard('C', mulberry32(99))
    const b = generatePracticeBoard('C', mulberry32(99))
    expect(a.cards.map(cardId)).toEqual(b.cards.map(cardId))
  })
})
