import type { Board } from '../game/board'
import { findOrderString, gaveUpWithAllFound, type GameStats, type TelemetryEvent } from '../game/telemetry'
import { HadThemAllBanner } from './HadThemAllBanner'
import type { LeaderboardRow } from '../lib/leagues'
import { formatTime } from './format'
import { Stat } from './Stat'
import { SameBoardCompare } from './SameBoardCompare'
import { SolveTimelineView } from './SolveTimelineView'
import { BoardMini, LetteredSets, OrderStringView } from './MatchSummary'

interface SummaryProps {
  board: Board
  stats: GameStats
  /** The game's event log — the pace chart, order string and timeline all read it. */
  events: readonly TelemetryEvent[]
  endReason: 'completed' | 'abandoned'
  /** Indices (into board.sets) of the sets the player found. */
  found: ReadonlySet<number>
  onPlayAgain: () => void
  onMenu: () => void
}

/**
 * End of a practice game. Shows what a league game shows — the headline
 * numbers, the pace chart, the order string and the set-by-set timeline — and
 * then the sets and the board. There is nobody to leak to in practice, so the
 * missed sets and the board are shown at once, given up or not.
 */
export function Summary({ board, stats, events, endReason, found, onPlayAgain, onMenu }: SummaryProps) {
  const total = board.sets.length
  const order = findOrderString(events, board.mode, board.sets.length)
  const missed = board.sets.map((_, si) => si).filter((si) => !found.has(si))
  // The pace chart takes leaderboard rows; practice is a field of one.
  const self: LeaderboardRow = { userId: 'local', displayName: 'You', stats, events: [...events], totalSets: total }

  return (
    <div className="summary">
      <header className="summary-head">
        <h1>{endReason === 'completed' ? 'Solved!' : 'Gave up'}</h1>
        <p className="muted">
          Practice · Mode {board.mode} · {stats.setsFound} of {total} {total === 1 ? 'set' : 'sets'}{' '}
          found
        </p>
      </header>

      {gaveUpWithAllFound(stats, total) && <HadThemAllBanner totalSets={total} />}

      <div className="stats-grid">
        <Stat
          label={stats.completed ? 'Your time' : 'Gave up at'}
          value={stats.totalTimeMs === null ? '—' : formatTime(stats.totalTimeMs, true)}
        />
        <Stat label="Sets found" value={`${stats.setsFound}`} />
        <Stat label="Mistakes" value={`${stats.errorCount}`} />
        {stats.penaltyMs > 0 && <Stat label="Penalties" value={`+${formatTime(stats.penaltyMs)}`} />}
      </div>

      {/* `historic`: nothing here is hidden from anyone, so no waiting for a
          completed game before the chart may show. */}
      <SameBoardCompare rows={[self]} currentUserId="local" historic title="Pace" />

      <section className="league-stats">
        <h2 className="section-label">Your solve</h2>
        {order && (
          <p className="practice-order">
            <OrderStringView order={order} />
          </p>
        )}
        <SolveTimelineView events={[...events]} />
      </section>

      <section className="league-stats">
        {endReason === 'abandoned' && missed.length > 0 ? (
          <>
            <h2 className="section-label">Sets you missed ({missed.length})</h2>
            <LetteredSets board={board} indices={missed} />
          </>
        ) : (
          <>
            <h2 className="section-label">The sets</h2>
            <LetteredSets board={board} indices={board.sets.map((_, si) => si)} />
          </>
        )}
        <p className="muted timeline-hint">
          Sets are lettered by their place in the board’s solution, as in the order string above.
        </p>
        <BoardMini board={board} title="The board" />
      </section>

      <div className="summary-actions">
        <button type="button" className="btn btn-primary" onClick={onPlayAgain}>
          Play again
        </button>
        <button type="button" className="btn btn-ghost" onClick={onMenu}>
          Menu
        </button>
      </div>
    </div>
  )
}
