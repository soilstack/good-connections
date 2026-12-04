import { mockingRoll } from './mocking'
import type { Board, Mode } from '../game/board'
import { canonicalChecksToFinish, tripleCount } from '../game/set'
import { ditheringMs, findOrderString, gaveUpWithAllFound, matchHighlights, type FindOrder } from '../game/telemetry'
import type { LeaderboardRow } from '../lib/leagues'
import { heroToZero, lostWins, zeroToHero } from '../lib/records'
import { Card } from './Card'
import { formatTime, setLabel } from './format'

/**
 * The day's board, read through the players: for each of them the set that cost
 * them the most (their longest stall) and the set they found last. Everyone
 * plays the identical board, so when the same letter keeps appearing you are
 * looking at a genuinely nasty set rather than one person having a bad day.
 *
 * Sets are named by their position in the solution and never by their cards, so
 * this is safe to show to everyone who has played — including someone who gave
 * up, who must not be handed a solution they could pass on.
 */

interface Entry {
  userId: string
  name: string
  isYou: boolean
  hardest: { label: string; gapMs: number } | null
  last: { label: string; atMs: number } | null
  order: FindOrder | null
  /** Mode C: how long they sat on a finished board before pressing Done. */
  ditheringMs: number | null
  /** Gave up with every set found: the board's set count. Null otherwise. */
  hadThemAll: number | null
}

/** The set index most players share, if enough of them do to be worth saying. */
function consensus(indices: number[]): { label: string; count: number } | null {
  if (indices.length < 2) return null
  const counts = new Map<number, number>()
  for (const i of indices) counts.set(i, (counts.get(i) ?? 0) + 1)
  let top: [number, number] | null = null
  for (const entry of counts) {
    if (top === null || entry[1] > top[1]) top = entry
  }
  return top !== null && top[1] >= 2 ? { label: setLabel(top[0]), count: top[1] } : null
}

/**
 * Whether it is safe to show the day's actual sets.
 *
 * Two ways in, and both are genuinely closed:
 *   - every member has played, so there is nobody left to leak to; or
 *   - the day's slot has rolled over, so the board is history.
 *
 * The second is what stops a day staying locked forever because one member was
 * away — the first alone would do that. If the roster could not be read the
 * "everyone played" test is unavailable, and this falls back to waiting for the
 * slot to close, which is the cautious direction.
 */
export type RevealReason = 'all-played' | 'slot-closed' | 'you-finished'

export function canRevealSets(args: {
  playedUserIds: readonly string[]
  roster: readonly string[] | null
  slotClosed: boolean
  /**
   * Whether the VIEWER completed this day's board. Completing means finding
   * every set — Modes A and B end on the last one, and Mode C only completes
   * when `found.size === board.sets.length` — so the solution is something
   * they already hold. Showing it back to them reveals nothing, which is why
   * this can fire while the day is still live for everyone else.
   *
   * Emphatically NOT true of someone who gave up: they have missing sets, and
   * those must stay hidden until the day closes.
   */
  viewerCompleted?: boolean
}): RevealReason | null {
  // Most public reason first, so the caption gives the strongest true one.
  if (args.roster && args.roster.length > 0) {
    const played = new Set(args.playedUserIds)
    if (args.roster.every((id) => played.has(id))) return 'all-played'
  }
  if (args.slotClosed) return 'slot-closed'
  return args.viewerCompleted ? 'you-finished' : null
}

/**
 * The remark for a "mocked" game: the SpongeBob "pErFeCt PlAy?", a bold
 * "Ha HAW!", or nothing — decided by a roll fixed per player per day (see
 * ./mocking), so it never changes on refresh and everyone sees the same one.
 */
function MockingRemark({ userId, puzzleDate }: { userId: string; puzzleDate: string }) {
  const { verdict, letters } = mockingRoll(userId, puzzleDate)
  if (verdict === 'silent') return null
  if (verdict === 'haw') return <span className="order-remark order-remark-haw">Ha HAW!</span>
  return (
    <span className="order-remark order-remark-mocked" aria-label="perfect play?">
      {letters.map((l, i) => (
        <span key={i} style={{ color: l.colour }} aria-hidden="true">
          {l.ch}
        </span>
      ))}
    </span>
  )
}

export function MatchSummary({
  rows,
  currentUserId,
  mode,
  puzzleDate,
  board,
  reveal = null,
  historic = false,
}: {
  rows: LeaderboardRow[]
  currentUserId: string
  /** The league's mode; the mocking remark is Mode A only. */
  mode: Mode
  /** The day on screen. Seeds each player's mocking roll for that day. */
  puzzleDate?: string
  /** A finished day rather than today's live one. */
  historic?: boolean
  /** Today's board. Only needed to draw the sets once they may be revealed. */
  board?: Board | null
  /** Caller's verdict from {@link canRevealSets}; null keeps the cards hidden. */
  reveal?: RevealReason | null
}) {
  const played = rows.map((r) => ({ row: r, high: matchHighlights(r.events) }))
  const entries: Entry[] = played.map(({ row, high }) => ({
    userId: row.userId,
    name: row.displayName,
    isYou: row.userId === currentUserId,
    hardest: high.hardest && {
      label: setLabel(high.hardest.setIndex),
      gapMs: high.hardest.sincePrevMs,
    },
    last: high.last && { label: setLabel(high.last.setIndex), atMs: high.last.atMs },
    order: findOrderString(row.events, mode, row.totalSets),
    ditheringMs: ditheringMs(row.events),
    hadThemAll: gaveUpWithAllFound(row.stats, row.totalSets) ? row.totalSets : null,
  }))
  if (entries.every((e) => e.last === null)) return null

  const wall = consensus(played.flatMap((p) => (p.high.hardest ? [p.high.hardest.setIndex] : [])))
  // "Last to fall" only means something for a game that finished: where someone
  // who gave up happened to stop is not the board's final set.
  const finishers = played.filter((p) => p.row.stats.completed)
  const lastToFall = consensus(finishers.flatMap((p) => (p.high.last ? [p.high.last.setIndex] : [])))
  const players = entries.length

  // Only once the day's field is complete: while people are still playing, a
  // later finisher can take "slowest" off the hero, and naming them early
  // would be wrong. The viewer having finished is not enough.
  const fieldComplete = reveal === 'all-played' || reveal === 'slot-closed'
  const field = rows.map((r) => ({ userId: r.userId, stats: r.stats }))
  const heroId = fieldComplete ? heroToZero(field, mode) : null
  const zeroId = fieldComplete ? zeroToHero(field, mode) : null
  // Mode C: who lost the day to their own Done button.
  const lost = fieldComplete
    ? lostWins(
        rows.map((r) => ({ userId: r.userId, stats: r.stats, ditheringMs: ditheringMs(r.events) })),
        mode,
      )
    : { dithered: [], cried: [] }
  const penaltyOf = new Map(rows.map((r) => [r.userId, r.stats.penaltyMs]))

  /** The day's awards for one player, shown in their own row. */
  const awardsFor = (e: Entry) => [
    // Not gated on the field: it is a fact about their own game, and no later
    // finisher can change it.
    ...(e.hadThemAll !== null
      ? [
          {
            key: 'had-them-all',
            icon: '🤦',
            title: 'Had them all, gave up anyway!',
            why: `${e.hadThemAll === 1 ? 'The only set' : `All ${e.hadThemAll} sets`} found — one press of Done from a finish.`,
          },
        ]
      : []),
    ...(e.userId === heroId
      ? [{ key: 'hero', icon: '🦸 → 🫠', title: 'Hero to Zero!', why: 'Fastest to five sets, then finished last.' }]
      : []),
    ...(e.userId === zeroId
      ? [{ key: 'zero', icon: '🐢 → 🦸', title: 'Zero to Hero!', why: 'Slowest to five sets, then finished first.' }]
      : []),
    ...(lost.dithered.includes(e.userId)
      ? [
          {
            key: 'dither',
            icon: '👍🪑',
            title: 'Sat on your thumb too long!',
            why: `Dithered ${formatTime(e.ditheringMs ?? 0)} before Done — without that, first place.`,
          },
        ]
      : []),
    ...(lost.cried.includes(e.userId)
      ? [
          {
            key: 'cried',
            icon: '📢',
            title: 'Cried “Done!” too often!',
            why: `Paid ${formatTime(penaltyOf.get(e.userId) ?? 0)} in penalties — without them, first place.`,
          },
        ]
      : []),
  ]

  return (
    <section className="league-stats">
      <h2 className="section-label">{historic ? 'The match' : 'Today’s match'}</h2>

      {(wall || lastToFall) && (
        <p className="match-note">
          {wall && (
            <>
              Set <b>{wall.label}</b> was the wall — the longest stall for {wall.count} of {players}.
            </>
          )}
          {wall && lastToFall && ' '}
          {lastToFall && (
            <>
              Set <b>{lastToFall.label}</b> was the last to fall for {lastToFall.count} of{' '}
              {finishers.length} finishers.
            </>
          )}
        </p>
      )}

      <ol className="member-list">
        {entries.map((e) => (
          <li key={e.userId} className={`member-row${e.isYou ? ' is-you' : ''}`}>
            <span className="member-name">
              {e.name}
              {e.isYou ? ' (you)' : ''}
            </span>
            <span className="member-detail">
              {e.last === null ? (
                'no sets found'
              ) : (
                <>
                  {e.hardest && (
                    <>
                      hardest <b>{e.hardest.label}</b> +{formatTime(e.hardest.gapMs)} ·{' '}
                    </>
                  )}
                  last <b>{e.last.label}</b> at {formatTime(e.last.atMs)}
                  {e.ditheringMs !== null && <> · dithered {formatTime(e.ditheringMs)}</>}
                </>
              )}
            </span>
            {/* Everything they submitted, in order: upper case a new find,
                lower case a repeat, x a false set. Green and bold only for a
                perfect or almost-perfect game; everything else in grey. */}
            {e.order && (
              <OrderStringView
                order={e.order}
                {...(puzzleDate ? { mocking: { userId: e.userId, puzzleDate } } : {})}
              />
            )}
            {awardsFor(e).map((a) => (
              <span key={a.key} className="member-award">
                <span aria-hidden="true">{a.icon} </span>
                <b>{a.title}</b> {a.why}
              </span>
            ))}
          </li>
        ))}
      </ol>

      <p className="muted timeline-hint">
        Sets are lettered by their place in the board’s solution — the same letter is the same set
        for everyone.
        {/* Three states, not two: the gate can be open while the board is
            still unavailable (a finished day whose seed cannot be fetched),
            and saying "hidden while the day is live" there would be a lie. */}
        {!reveal
          ? ' The cards stay hidden while the day is live.'
          : board
            ? reveal === 'all-played'
              ? ' Everyone has played, so here they are.'
              : reveal === 'slot-closed'
                ? ' The day is over, so here they are.'
                : ' You found them all, so here they are.'
            : ''}
      </p>

      {reveal && board && <LetteredSets board={board} indices={board.sets.map((_, si) => si)} />}

      {/* The whole board as it was dealt, under the same gate as the sets.
          Sized so the six sets and the board fit one iPhone screen together. */}
      {reveal && board && <BoardMini board={board} title={historic ? 'The board' : 'Today’s board'} />}

    </section>
  )
}

/**
 * Everything a player submitted, in order: upper case a new find, lower case a
 * repeat, x a false set. Green and bold only for a perfect or almost-perfect
 * game; everything else in grey. `mocking` seeds the botched-game remark (league
 * only — it is rolled per player per day).
 */
export function OrderStringView({
  order,
  mocking,
}: {
  order: FindOrder
  mocking?: { userId: string; puzzleDate: string }
}) {
  return (
    <span className={`order-string is-${order.rating}`}>
      {order.text}
      {order.rating === 'mocked' && mocking && (
        <MockingRemark userId={mocking.userId} puzzleDate={mocking.puzzleDate} />
      )}
      {(order.rating === 'perfect' || order.rating === 'almost-perfect') && (
        <span className="order-remark">
          {order.rating === 'perfect' ? '‘Perfect’ Play…' : 'Almost perfect...sigh'}
        </span>
      )}
    </span>
  )
}

/** The chosen solution sets, each with its letter, so A–F line up with the order string. */
export function LetteredSets({ board, indices }: { board: Board; indices: readonly number[] }) {
  return (
    <div className="set-reveal">
      {indices.map((si) => (
        <div className="set-reveal-item" key={si}>
          <span className="set-reveal-label">{setLabel(si)}</span>
          <div className="missed-set">
            {board.sets[si]!.map((ci) => (
              <div className="mini-card" key={ci}>
                <Card card={board.cards[ci]!} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * The whole board as it was dealt, laid out exactly as in play so "top-left"
 * means the same card it did then, with the canonical-scan check count.
 */
export function BoardMini({ board, title }: { board: Board; title: string }) {
  return (
    <>
      <h2 className="section-label section-label-gap">{title}</h2>
      <p className="muted board-mini-sub">
        A perfect scan from the top-left card checks{' '}
        <b>{canonicalChecksToFinish(board.sets, board.cards.length)}</b> of the{' '}
        {tripleCount(board.cards.length)} possible three-card groups before it finds the last set.
      </p>
      <div className="board-mini" aria-label="The board as dealt">
        {board.cards.map((c, ci) => (
          <div className="mini-card" key={ci}>
            <Card card={c} />
          </div>
        ))}
      </div>
    </>
  )
}
