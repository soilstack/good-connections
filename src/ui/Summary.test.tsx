import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Summary } from './Summary'
import { generateModeA, mulberry32 } from '../game/board'
import { deriveStats, type GameRecord, type TelemetryEvent } from '../game/telemetry'

const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const noop = () => {}
const board = generateModeA(mulberry32(7))

function render(found: number[], reason: 'completed' | 'abandoned', extra: TelemetryEvent[] = []) {
  const events: TelemetryEvent[] = [
    ...found.map(
      (si, i): TelemetryEvent => ({
        t_ms: (i + 1) * 10_000,
        type: 'set_valid',
        payload: { cards: [...board.sets[si]!] as [number, number, number], setIndex: si },
      }),
    ),
    ...extra,
  ]
  events.sort((a, b) => a.t_ms - b.t_ms)
  events.push({ t_ms: (found.length + 1) * 10_000, type: 'game_end', payload: { reason } })
  const stats = deriveStats({ events, totalSets: board.sets.length, mode: 'A' } as GameRecord)
  return renderToStaticMarkup(
    <Summary
      board={board}
      stats={stats}
      events={events}
      endReason={reason}
      found={new Set(found)}
      onPlayAgain={noop}
      onMenu={noop}
    />,
  )
}

describe('practice summary', () => {
  it('shows what a league game shows: pace chart, order string, timeline', () => {
    const html = render([0, 1, 2, 3, 4, 5], 'completed', [
      { t_ms: 15_000, type: 'set_invalid', payload: { cards: [0, 1, 2] } },
    ])
    expect(html).toContain('<polyline')
    expect(text(html)).toContain('Pace')
    expect(text(html)).toContain('AxBCDEF')
    expect(text(html)).toContain('Set 6')
    expect(text(html)).toContain('Your time')
    expect(text(html)).not.toContain('You (you)')
  })

  it('letters every set and shows the board when solved', () => {
    const html = text(render([0, 1, 2, 3, 4, 5], 'completed'))
    expect(html).toContain('The sets')
    expect(html).toContain('The board')
    expect(html).toContain('‘Perfect’ Play…')
  })

  it('after giving up, shows the missed sets with their letters, and the original board', () => {
    const raw = render([0, 2], 'abandoned')
    const html = text(raw)
    expect(html).toContain('Gave up at')
    expect(html).toContain('Sets you missed (4)')
    const missed = raw.slice(raw.indexOf('Sets you missed'), raw.indexOf('The board'))
    expect(text(missed)).toContain("(4) B D E F ")
    expect(text(missed)).not.toMatch(/ A | C /)
    expect(html).toContain('The board')
    // The whole board, all twelve cards, after the missed sets.
    const boardPart = raw.slice(raw.indexOf('board-mini"'))
    expect(boardPart.match(/class="mini-card"/g)?.length).toBe(12)
    expect(html).not.toContain('You had them all')
  })

  it('gave up with every set already found: says so, instead of a list of nothing missed', () => {
    const html = text(render([0, 1, 2, 3, 4, 5], 'abandoned'))
    expect(html).toContain('You had them all!')
    expect(html).toContain('All 6 sets found')
    expect(html).not.toContain('Sets you missed')
    expect(html).toContain('The sets')
    expect(html).toContain('The board')
  })
})
