import { describe, expect, it } from 'vitest'
import { deriveStats, ditheringMs, findOrderString, gaveUpWithAllFound, type GameRecord } from './telemetry'
import type { TelemetryEvent } from './telemetry'

const found = (t: number, setIndex: number): TelemetryEvent => ({
  t_ms: t,
  type: 'set_valid',
  payload: { cards: [0, 1, 2], setIndex },
})
const dup = (t: number, setIndex: number): TelemetryEvent => ({
  t_ms: t,
  type: 'set_duplicate',
  payload: { cards: [0, 1, 2], setIndex },
})
const done = (t: number, complete: boolean, penaltyMs = 0): TelemetryEvent => ({
  t_ms: t,
  type: 'done_attempt',
  payload: { complete, penaltyMs },
})

const bad = (t: number): TelemetryEvent => ({
  t_ms: t,
  type: 'set_invalid',
  payload: { cards: [0, 1, 2] },
})
const end = (t: number, reason: 'completed' | 'abandoned' = 'completed'): TelemetryEvent => ({
  t_ms: t,
  type: 'game_end',
  payload: { reason },
})

/** Sets found in the given order, one second apart. */
const sequence = (indices: number[]) => indices.map((idx, i) => found((i + 1) * 1000, idx))

const orderA = (events: TelemetryEvent[]) => findOrderString(events, 'A', 6)

describe('findOrderString', () => {
  /** A finished game: the given events, then a completed game_end. */
  const done_ = (events: TelemetryEvent[]) => [...events, end(99_000)]

  it('letters the finds in the order they happened', () => {
    expect(orderA(done_(sequence([0, 1, 2])))!.text).toBe('ABC')
  })

  describe('the string', () => {
    it('marks a re-submitted set in lower case, in place', () => {
      const o = orderA([found(1000, 0), found(2000, 1), dup(2500, 1), found(3000, 2)])!
      expect(o.text).toBe('ABbC')
    })

    it('marks a false set as x, in place', () => {
      // The example from the notes: ABCbDxxEF.
      const o = orderA([
        found(1000, 0),
        found(2000, 1),
        found(3000, 2),
        dup(3500, 1),
        found(4000, 3),
        bad(4500),
        bad(4800),
        found(5000, 4),
        found(6000, 5),
      ])!
      expect(o.text).toBe('ABCbDxxEF')
    })

    it('letters beyond F for a board with many sets', () => {
      expect(orderA(sequence([6, 7]))!.text).toBe('GH')
    })

    it('is null when nothing was found', () => {
      expect(orderA([])).toBeNull()
      expect(orderA([bad(1000), done(2000, false, 5000)])).toBeNull()
    })
  })

  describe('the rating', () => {
    it('perfect: a clean scan with no repeats and no false sets', () => {
      const o = orderA(done_(sequence([0, 1, 2, 3, 4, 5])))!
      expect(o.text).toBe('ABCDEF')
      expect(o.rating).toBe('perfect')
    })

    it('perfect: an exact reverse sweep counts too', () => {
      expect(orderA(done_(sequence([5, 4, 3, 2, 1, 0])))!.rating).toBe('perfect')
    })

    it('almost perfect: a clean scan with a repeat', () => {
      const o = orderA(
        done_([found(1000, 0), found(2000, 1), found(3000, 2), dup(3500, 2), found(4000, 3)]),
      )!
      expect(o.text).toBe('ABCcD')
      expect(o.rating).toBe('almost-perfect')
    })

    it('almost perfect in reverse as well', () => {
      const o = orderA(
        done_([found(1000, 3), dup(1500, 3), found(2000, 2), found(3000, 1), found(4000, 0)]),
      )!
      expect(o.text).toBe('DdCBA')
      expect(o.rating).toBe('almost-perfect')
    })

    it('one false set rules out both labels, even in perfect order', () => {
      const o = orderA(done_([found(1000, 0), bad(1500), found(2000, 1), found(3000, 2)]))!
      expect(o.text).toBe('AxBC')
      expect(o.rating).toBe('other')
    })

    it('a set out of turn is "other", however clean otherwise', () => {
      expect(orderA(done_(sequence([0, 1, 2, 5, 3, 4])))!.rating).toBe('other')
    })

    it('an order that changes direction is not a sweep', () => {
      const o = orderA(done_(sequence([5, 4, 3, 0, 1, 2])))!
      expect(o.text).toBe('FEDABC')
      expect(o.rating).toBe('other')
    })

    it('a game that was given up earns neither label', () => {
      // A, C, E in order looks tidy, but they did not find everything.
      const o = orderA([...sequence([0, 2, 4]), end(9_000, 'abandoned')])!
      expect(o.text).toBe('ACE')
      expect(o.rating).toBe('other')
    })

    it('a log with no ending yet earns neither label', () => {
      expect(orderA(sequence([0, 1, 2]))!.rating).toBe('other')
    })

    it('a single find in a completed game is perfect', () => {
      expect(orderA(done_(sequence([3])))!.rating).toBe('perfect')
    })

    describe('boards too small for order to mean anything', () => {
      // One set is always in order; two always form a sweep, one way or the
      // other. Neither board can be played anything BUT perfectly.
      it('a 1-set board earns neither label', () => {
        expect(findOrderString(done_(sequence([0])), 'B', 1)!.rating).toBe('other')
        expect(findOrderString(done_(sequence([0])), 'C', 1)!.rating).toBe('other')
      })

      it('a 2-set board earns neither label, in either order or with a repeat', () => {
        expect(findOrderString(done_(sequence([0, 1])), 'B', 2)!.rating).toBe('other')
        expect(findOrderString(done_(sequence([1, 0])), 'C', 2)!.rating).toBe('other')
        const rep = done_([found(1000, 0), dup(1500, 0), found(2000, 1)])
        expect(findOrderString(rep, 'C', 2)!.rating).toBe('other')
      })

      it('still writes the string', () => {
        expect(findOrderString(done_(sequence([1, 0])), 'B', 2)!.text).toBe('BA')
      })

      it('a 3-set board can be perfect, because it can also not be', () => {
        expect(findOrderString(done_(sequence([0, 1, 2])), 'B', 3)!.rating).toBe('perfect')
        expect(findOrderString(done_(sequence([0, 2, 1])), 'B', 3)!.rating).toBe('other')
      })
    })
  })

  describe('mocked', () => {
    /** `falses` false sets then `repeats` repeats of set A, between two finds. */
    const botched = (falses: number, repeats: number) =>
      done_([
        found(1000, 0),
        ...Array.from({ length: falses }, (_, i) => bad(1100 + i)),
        ...Array.from({ length: repeats }, (_, i) => dup(1500 + i, 0)),
        found(2000, 1),
      ])

    it('nine errors, three of them false sets', () => {
      const o = orderA(botched(3, 6))!
      expect(o.text).toBe('AxxxaaaaaaB')
      expect(o.rating).toBe('mocked')
    })

    it('nine false sets and nothing else counts', () => {
      expect(orderA(botched(9, 0))!.rating).toBe('mocked')
    })

    it('in any order', () => {
      const o = orderA(
        done_([
          found(1000, 0),
          dup(1100, 0),
          bad(1200),
          dup(1300, 0),
          dup(1400, 0),
          bad(1500),
          dup(1600, 0),
          dup(1700, 0),
          bad(1800),
          dup(1900, 0),
          found(2000, 1),
        ]),
      )!
      expect(o.rating).toBe('mocked')
    })

    it('eight errors is not enough, even all false sets', () => {
      expect(orderA(botched(8, 0))!.rating).toBe('other')
    })

    it('nine errors with only two false sets is not enough', () => {
      expect(orderA(botched(2, 7))!.rating).toBe('other')
    })

    it('repeats alone are never mocked', () => {
      expect(orderA(botched(0, 12))!.rating).not.toBe('mocked')
    })

    it('only in Mode A', () => {
      expect(findOrderString(botched(9, 0), 'B', 6)!.rating).toBe('other')
      expect(findOrderString(botched(9, 0), 'C', 6)!.rating).toBe('other')
    })

    it('only for a completed game', () => {
      const events = [found(1000, 0), ...Array.from({ length: 9 }, (_, i) => bad(1100 + i)), end(9_000, 'abandoned')]
      expect(orderA(events)!.rating).toBe('other')
    })
  })
})

describe('ditheringMs', () => {
  it('measures the last set to the winning “done”', () => {
    const events = [found(10_000, 0), found(20_000, 1), done(26_500, true)]
    expect(ditheringMs(events)).toBe(6_500)
  })

  it('ignores premature dones', () => {
    // The 5s press came before the last set was found; only the final,
    // successful press ends the dithering window.
    const events = [
      found(10_000, 0),
      done(15_000, false, 5_000),
      found(30_000, 1),
      done(33_000, true),
    ]
    expect(ditheringMs(events)).toBe(3_000)
  })

  it('is zero when they hit done immediately', () => {
    expect(ditheringMs([found(10_000, 0), done(10_000, true)])).toBe(0)
  })

  it('is null without a successful done — Modes A and B end themselves', () => {
    expect(ditheringMs([found(10_000, 0), found(20_000, 1)])).toBeNull()
  })

  it('is null for a game abandoned after a premature done', () => {
    expect(ditheringMs([found(10_000, 0), done(15_000, false, 5_000)])).toBeNull()
  })

  it('is null when no set was ever found', () => {
    expect(ditheringMs([done(9_000, true)])).toBeNull()
  })

  it('never goes negative', () => {
    // Defensive: a malformed log must not produce a negative "thinking time".
    expect(ditheringMs([found(20_000, 0), done(10_000, true)])).toBe(0)
  })
})

describe('gaveUpWithAllFound', () => {
  const stats = (events: TelemetryEvent[]) => deriveStats({ events } as GameRecord)

  it('every set found, then given up: yes', () => {
    // Mode C waits for Done; this player had them all and quit anyway.
    const s = stats([...sequence([0, 1, 2]), end(9_000, 'abandoned')])
    expect(gaveUpWithAllFound(s, 3)).toBe(true)
  })

  it('a set still missing: no', () => {
    const s = stats([...sequence([0, 1]), end(9_000, 'abandoned')])
    expect(gaveUpWithAllFound(s, 3)).toBe(false)
  })

  it('a completed game: no', () => {
    const s = stats([...sequence([0, 1, 2]), done(4_000, true), end(4_000)])
    expect(gaveUpWithAllFound(s, 3)).toBe(false)
  })

  it('a game still in progress: no', () => {
    expect(gaveUpWithAllFound(stats(sequence([0, 1, 2])), 3)).toBe(false)
  })
})
