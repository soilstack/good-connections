import { supabase } from './supabase'
import { generateBoard, mulberry32, type Board, type Mode } from '../game/board'
import { boardFromPool } from '../game/relabel'
import { runningMedian, timeSpread, type MedianPoint, type TimeSpread } from '../game/pace'
import { zonedDateISO } from './time'
import {
  fastestPerSetCount,
  headToHead,
  personalBests,
  resultsTable,
  TOP_SOLVES,
  victoryNews,
  type PersonalBest,
  type ResultsRow,
  type VictoryNews,
} from './records'
import {
  deriveStats,
  finalSetGapMs,
  findOrderString,
  scanOrderScore,
  timeToSetMs,
  summarisePlayer,
  type GameRecord,
  type GameStats,
  type PlayerSummary,
  type TelemetryEvent,
} from '../game/telemetry'

/**
 * League data layer over Supabase. Board generation and stats stay in the pure
 * modules: today_puzzle_v2() hands back a per-day seed (plus a pool board for
 * B/C days from the cutover) and the client turns that into the same board for
 * everyone; the leaderboard runs deriveStats() over each player's event log.
 * The server stores no derived numbers, so nothing drifts.
 */

export interface League {
  id: string
  name: string
  timezone: string
  mode: Mode
  join_code: string
  /** Mode C base penalty in ms (nth false done costs base * 2^(n-1)). */
  penalty_base_ms: number
}

/** Leagues the signed-in user belongs to. */
export async function getMyLeagues(): Promise<League[]> {
  const { data, error } = await supabase
    .from('memberships')
    .select('leagues(id, name, timezone, mode, join_code, penalty_base_ms)')
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as unknown as { leagues: League | League[] | null }[]
  const leagues: League[] = []
  for (const row of rows) {
    if (!row.leagues) continue
    if (Array.isArray(row.leagues)) leagues.push(...row.leagues)
    else leagues.push(row.leagues)
  }
  return leagues
}

/**
 * The league's members, in join order — the order chart colours are assigned
 * from, so it must stay append-only (see ui/playerColour).
 *
 * Returns null rather than throwing if the `league_members()` function is not
 * installed on the database yet. Every caller treats null as "roster unknown"
 * and degrades: colours fall back to a stable sort, and the set-card reveal
 * falls back to waiting for the day to close. A missing migration should soften
 * two features, not break the results page.
 */
export async function getLeagueRoster(leagueId: string): Promise<string[] | null> {
  const { data, error } = await supabase.rpc('league_members', { p_league: leagueId })
  if (error) return null
  const ids = (data ?? []) as unknown
  if (!Array.isArray(ids)) return null
  // The RPC returns a setof uuid, which supabase-js hands back as bare strings.
  return ids.map((v) => String(v))
}

/** Join a league by its code; returns the league id. */
export async function joinLeague(code: string): Promise<string> {
  const { data, error } = await supabase.rpc('join_league', { code: code.trim() })
  if (error) throw new Error(error.message)
  return data as string
}

/**
 * Every date this league has games on record for, newest first.
 *
 * RLS already lets a member read their league's records, so this needs no new
 * policy. It returns the raw list INCLUDING today — deciding what a given
 * member may actually look at is {@link viewableDates}'s job, kept separate so
 * the "today is not safe until you've played it" rule has one home.
 */
export async function getLeagueDates(leagueId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('game_records')
    .select('puzzle_date')
    .eq('context', 'league')
    .eq('league_id', leagueId)
  if (error) throw new Error(error.message)
  const dates = ((data ?? []) as { puzzle_date: string }[])
    .map((r) => r.puzzle_date)
    .filter((d): d is string => typeof d === 'string')
  return [...new Set(dates)].sort((a, b) => b.localeCompare(a))
}

export interface TodayPuzzle {
  seed: number
  puzzleDate: string // YYYY-MM-DD, the league's local date
  mode: Mode
  board: Board
}

/** What today_puzzle_v2() and past_puzzle_v2() return. */
interface PuzzleRow {
  seed: number
  puzzle_date: string
  mode: Mode
  /** The pool board's 12 card ids, or null for a legacy seed-only day. */
  cards: number[] | null
}

/**
 * Build a league day's board. A legacy day (no pool board: every Mode A day, and
 * B/C days before the cutover) is redrawn from its seed exactly as it always
 * was. A pool day is the pool board relabelled and reshuffled by the seed.
 */
function boardForRow(row: PuzzleRow): Board {
  const seed = Number(row.seed)
  if (row.cards === null || row.cards === undefined) return generateBoard(row.mode, mulberry32(seed))
  if (row.mode === 'A') throw new Error('a Mode A league was issued a pool board')
  return boardFromPool(row.mode, row.cards.map(Number), seed)
}

/** Shown when the server says this app version is too old to play the day. */
export const UPDATE_REQUIRED_MESSAGE = 'A new version is available — reload the app'

function leagueError(message: string): Error {
  return new Error(message.includes('app update required') ? UPDATE_REQUIRED_MESSAGE : message)
}

/** Fetch today's puzzle for a league and build its board with the pure modules. */
export async function getTodayPuzzle(leagueId: string): Promise<TodayPuzzle> {
  const { data, error } = await supabase.rpc('today_puzzle_v2', { p_league: leagueId })
  if (error) throw leagueError(error.message)
  const row = data as PuzzleRow
  return { seed: Number(row.seed), puzzleDate: row.puzzle_date, mode: row.mode, board: boardForRow(row) }
}

/**
 * Rebuild the board for a league day that is already over.
 *
 * Returns null when the day cannot be redrawn — no `past_puzzle_v2()` function
 * installed, nobody ever played that day so no seed was issued, or the server
 * refused because the date is not actually finished. Every caller treats null
 * as "no cards for this day" and still shows the rest of the summary, so this
 * never has to be the difference between a page and an error.
 */
export async function getPastPuzzleBoard(leagueId: string, puzzleDate: string): Promise<Board | null> {
  const { data, error } = await supabase.rpc('past_puzzle_v2', {
    p_league: leagueId,
    p_date: puzzleDate,
  })
  if (error || data === null || data === undefined) return null
  return boardForRow(data as PuzzleRow)
}

/** Shown when the failure analyzer's SQL function has not been installed yet. */
export const PAST_BOARDS_MISSING = 'missing'

/**
 * Every finished day's board for a league, by puzzle date, in one call — for
 * the failure analyzer. past_puzzles_v2() applies the same rules as the
 * one-day past_puzzle_v2(): members only, and never a day still being played.
 *
 * Throws an Error whose message is PAST_BOARDS_MISSING when the function is not
 * in the database yet (supabase/add-past-puzzles-fn.sql not run).
 */
export async function getPastBoards(leagueId: string): Promise<Map<string, Board>> {
  const { data, error } = await supabase.rpc('past_puzzles_v2', { p_league: leagueId })
  if (error) {
    // PostgREST's "no such function" — the SQL file has not been run.
    if (error.code === 'PGRST202' || /past_puzzles_v2/.test(error.message)) throw new Error(PAST_BOARDS_MISSING)
    throw new Error(error.message)
  }
  const out = new Map<string, Board>()
  for (const row of (data ?? []) as PuzzleRow[]) out.set(row.puzzle_date, boardForRow(row))
  return out
}

/** Post a completed/abandoned league game's event log to the server. */
export async function submitLeagueRecord(args: {
  leagueId: string
  puzzleDate: string
  mode: Mode
  totalSets: number
  startedAtMs: number
  events: TelemetryEvent[]
}): Promise<void> {
  const { data: userData } = await supabase.auth.getUser()
  const userId = userData.user?.id
  if (!userId) throw new Error('not signed in')
  const { error } = await supabase.from('game_records').insert({
    user_id: userId,
    context: 'league',
    league_id: args.leagueId,
    puzzle_date: args.puzzleDate,
    mode: args.mode,
    total_sets: args.totalSets,
    started_at: new Date(args.startedAtMs).toISOString(),
    events: args.events,
  })
  if (error) throw new Error(error.message)
}

export interface LeaderboardRow {
  userId: string
  displayName: string
  stats: GameStats
  /** Raw event log, so a per-player solve timeline can be rendered. */
  events: TelemetryEvent[]
  /**
   * Sets on the day's board. Every member played the same board, so it is the
   * same on every row; it is here so a row can say "found all of them" and so a
   * 1- or 2-set board is never rated "‘Perfect’ Play…".
   */
  totalSets: number
}

/** Today's standings for a league: every member's game, ranked by solve time. */
export async function getLeaderboard(leagueId: string, puzzleDate: string): Promise<LeaderboardRow[]> {
  const { data: recs, error } = await supabase
    .from('game_records')
    .select('user_id, total_sets, events')
    .eq('context', 'league')
    .eq('league_id', leagueId)
    .eq('puzzle_date', puzzleDate)
  if (error) throw new Error(error.message)
  const records = (recs ?? []) as { user_id: string; total_sets: number; events: TelemetryEvent[] }[]

  const userIds = [...new Set(records.map((r) => r.user_id))]
  const names = new Map<string, string>()
  if (userIds.length > 0) {
    const { data: profs } = await supabase.from('profiles').select('id, display_name').in('id', userIds)
    for (const p of (profs ?? []) as { id: string; display_name: string }[]) {
      names.set(p.id, p.display_name)
    }
  }

  const rows: LeaderboardRow[] = records.map((r) => ({
    userId: r.user_id,
    displayName: names.get(r.user_id) ?? '—',
    stats: deriveStats({ events: r.events } as GameRecord),
    events: r.events,
    totalSets: r.total_sets,
  }))

  // Completed games first, fastest total time first; unfinished games after.
  rows.sort((a, b) => {
    if (a.stats.completed !== b.stats.completed) return a.stats.completed ? -1 : 1
    return (a.stats.totalTimeMs ?? Infinity) - (b.stats.totalTimeMs ?? Infinity)
  })
  // One row per player — their best attempt (first after the sort).
  const seen = new Set<string>()
  return rows.filter((r) => (seen.has(r.userId) ? false : (seen.add(r.userId), true)))
}

// --- league-wide records / member stats (all-time) -------------------------

export interface SoloRecord {
  /** Who holds it. Display names are not unique, so matching "is this mine?"
   * has to go by id. */
  userId: string
  displayName: string
  timeMs: number
  puzzleDate: string
}

export interface MemberStat {
  userId: string
  displayName: string
  gamesPlayed: number
  gamesCompleted: number
  completionRate: number
  bestTimeMs: number | null
  /** Best/worst/mean/std-dev over COMPLETED games only — abandoned games have
   * a shorter elapsed time, so including them would reward giving up. Null
   * until the member has finished at least one. */
  spread: TimeSpread | null
  /** Total penalty time this member has been charged across the league. */
  penaltyMs: number
  /** Consecutive calendar days completed, ending at the member's latest. */
  currentStreak: number
}

/** A "hall of fame/shame" superlative — the single game that maxed some metric. */
export interface NotableRecord {
  label: string
  displayName: string
  value: number
  unit: 'count' | 'time' | 'percent'
  /** The game it happened in, or null for an award earned across many games. */
  puzzleDate: string | null
  /** Set for a whole-history award: how many games it was averaged over. */
  games?: number
}

/** One pair's {@link headToHead} entry, with names attached. */
export interface PairResults {
  userIds: [string, string]
  days: number
  rows: (ResultsRow & { displayName: string })[]
}

export interface LeagueStats {
  mode: Mode
  /** Mode A: the TOP_SOLVES fastest completed solves. */
  topSolves: SoloRecord[]
  /** Mode B: fastest completed solve for each board set-count. */
  fastestBySetCount: { setCount: number; record: SoloRecord }[]
  /** Modes B and C: the TOP_SOLVES fastest completed solves for each set count. */
  topBySetCount: { setCount: number; records: SoloRecord[] }[]
  members: MemberStat[]
  notables: NotableRecord[]
  /** Every game that set a personal best, oldest first. */
  personalBests: PersonalBest[]
  /** First ever wins and broken victory droughts, oldest first. */
  victoryNews: VictoryNews[]
  /** The Results table: games, first places, perfects, best first five. */
  results: (ResultsRow & { displayName: string })[]
  /** The Results table again, once per pair of players that shared a day. */
  headToHead: PairResults[]
  /** Mode A: each member's running median solve time over the season. Empty in B/C. */
  medianSeries: { userId: string; displayName: string; points: MedianPoint[] }[]
}

function prevDateISO(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() - 1)
  return dt.toISOString().slice(0, 10)
}

function currentStreak(completedDates: string[]): number {
  if (completedDates.length === 0) return 0
  const days = new Set(completedDates)
  const latest = [...days].sort()[days.size - 1]!
  let streak = 0
  let day = latest
  while (days.has(day)) {
    streak++
    day = prevDateISO(day)
  }
  return streak
}

/** All-time records + per-member stats for a league. */
export async function getLeagueStats(leagueId: string, mode: Mode): Promise<LeagueStats> {
  const { data, error } = await supabase
    .from('game_records')
    .select('user_id, puzzle_date, total_sets, events')
    .eq('context', 'league')
    .eq('league_id', leagueId)
  if (error) throw new Error(error.message)
  const recs = (data ?? []) as {
    user_id: string
    puzzle_date: string
    total_sets: number
    events: TelemetryEvent[]
  }[]

  const userIds = [...new Set(recs.map((r) => r.user_id))]
  const names = new Map<string, string>()
  if (userIds.length > 0) {
    const { data: profs } = await supabase.from('profiles').select('id, display_name').in('id', userIds)
    for (const p of (profs ?? []) as { id: string; display_name: string }[]) {
      names.set(p.id, p.display_name)
    }
  }

  const games = recs.map((r) => ({
    userId: r.user_id,
    name: names.get(r.user_id) ?? '—',
    date: r.puzzle_date,
    setCount: r.total_sets,
    stats: deriveStats({ events: r.events } as GameRecord),
    // Null on a game with too few finds for the number to mean anything.
    scan: scanOrderScore(r.events),
    perfect: findOrderString(r.events, mode, r.total_sets)?.rating === 'perfect',
  }))
  const completed = games.filter((g) => g.stats.completed && g.stats.totalTimeMs !== null)

  const topSolves: SoloRecord[] = [...completed]
    .sort((a, b) => a.stats.totalTimeMs! - b.stats.totalTimeMs!)
    .slice(0, TOP_SOLVES)
    .map((g) => ({
      userId: g.userId,
      displayName: g.name,
      timeMs: g.stats.totalTimeMs!,
      puzzleDate: g.date,
    }))

  const topBySetCount = fastestPerSetCount(
    completed.map((g) => ({
      setCount: g.setCount,
      record: { userId: g.userId, displayName: g.name, timeMs: g.stats.totalTimeMs!, puzzleDate: g.date },
    })),
  )
  const fastestBySetCount = topBySetCount.map(({ setCount, records }) => ({ setCount, record: records[0]! }))

  const byUser = new Map<string, typeof games>()
  for (const g of games) {
    const arr = byUser.get(g.userId) ?? []
    arr.push(g)
    byUser.set(g.userId, arr)
  }
  const members: MemberStat[] = [...byUser.entries()]
    .map(([userId, gs]) => {
      const comp = gs.filter((g) => g.stats.completed && g.stats.totalTimeMs !== null)
      const spread = timeSpread(comp.map((g) => g.stats.totalTimeMs!))
      return {
        userId,
        displayName: names.get(userId) ?? '—',
        gamesPlayed: gs.length,
        gamesCompleted: comp.length,
        completionRate: gs.length > 0 ? comp.length / gs.length : 0,
        bestTimeMs: spread?.bestMs ?? null,
        spread,
        // Every game, not just completed ones: a penalty was really paid even
        // in a game the player went on to abandon.
        penaltyMs: gs.reduce((acc, g) => acc + g.stats.penaltyMs, 0),
        currentStreak: currentStreak(comp.map((g) => g.date)),
      }
    })
    .sort((a, b) => (a.bestTimeMs ?? Infinity) - (b.bestTimeMs ?? Infinity))

  const notable = (
    label: string,
    unit: 'count' | 'time',
    metric: (g: (typeof games)[number]) => number,
  ): NotableRecord | null => {
    let best: { g: (typeof games)[number]; value: number } | null = null
    for (const g of games) {
      const v = metric(g)
      if (v > 0 && (best === null || v > best.value)) best = { g, value: v }
    }
    return best
      ? { label, displayName: best.g.name, value: best.value, unit, puzzleDate: best.g.date }
      : null
  }
  // The same, for awards where LOWER wins. Games the metric does not apply to
  // return null and are skipped, rather than counting as a zero that would win.
  const fastest = (
    label: string,
    metric: (g: (typeof games)[number]) => number | null,
  ): NotableRecord | null => {
    let best: { g: (typeof games)[number]; value: number } | null = null
    for (const g of games) {
      const v = metric(g)
      if (v !== null && (best === null || v < best.value)) best = { g, value: v }
    }
    return best
      ? { label, displayName: best.g.name, value: best.value, unit: 'time', puzzleDate: best.g.date }
      : null
  }

  const notables = [
    // Mode A only: every board has six sets, so "the first five" is the same
    // amount of work for everyone and the times compare.
    mode === 'A'
      ? fastest('Fastest to find the first 5 sets', (g) => timeToSetMs(g.stats, 5))
      : null,
    notable('Longest time to find the final set', 'time', (g) => finalSetGapMs(g.stats) ?? 0),
    notable('Most wrong guesses in a game', 'count', (g) => g.stats.errorCount),
    notable('Most repeat picks in a game', 'count', (g) => g.stats.duplicateCount),
    notable('Longest stall between sets', 'time', (g) =>
      g.stats.setIntervalsMs.length > 0 ? Math.max(...g.stats.setIntervalsMs) : 0,
    ),
    notable('Most premature “done”s', 'count', (g) => g.stats.falseDones),
    notable('Most time lost to penalties', 'time', (g) => g.stats.penaltyMs),
  ].filter((n): n is NotableRecord => n !== null)

  // Two awards that belong to a player rather than to a single game: who works
  // the board most like an exhaustive scanner, and who works it least like one.
  //
  // "Chaotic" is deliberately not framed as a failing. A low scan-order rate
  // means finding sets against the canonical sweep, which is a different way of
  // reading the board, not a worse one.
  const scanByUser = new Map<string, { name: string; total: number; n: number }>()
  for (const g of games) {
    if (g.scan === null) continue
    const cur = scanByUser.get(g.userId) ?? { name: g.name, total: 0, n: 0 }
    cur.total += g.scan.inOrderRate
    cur.n++
    scanByUser.set(g.userId, cur)
  }
  const scanRanked = [...scanByUser.values()]
    .map((v) => ({ name: v.name, rate: v.total / v.n, games: v.n }))
    .sort((a, b) => b.rate - a.rate)
  // Needs at least two players, or "most" is just "the only one".
  if (scanRanked.length >= 2) {
    const top = scanRanked[0]!
    const bottom = scanRanked[scanRanked.length - 1]!
    notables.push(
      {
        label: 'Most robotic (closest to a clean scan)',
        displayName: top.name,
        value: top.rate,
        unit: 'percent',
        puzzleDate: null,
        games: top.games,
      },
      {
        label: 'Most chaotic (finds them in their own order)',
        displayName: bottom.name,
        value: bottom.rate,
        unit: 'percent',
        puzzleDate: null,
        games: bottom.games,
      },
    )
  }

  const asPb = games.map((g) => ({
    userId: g.userId,
    puzzleDate: g.date,
    setCount: g.setCount,
    stats: g.stats,
    perfect: g.perfect,
  }))
  const pbs = personalBests(asPb, mode)
  const named = (r: ResultsRow) => ({ ...r, displayName: names.get(r.userId) ?? '—' })
  const results = resultsTable(asPb, mode).map(named)
  const pairs = headToHead(asPb, mode).map((p) => ({ ...p, rows: p.rows.map(named) }))

  // Mode A only, like the Solve times table: B/C boards differ too much in
  // size for a season median to mean anything.
  const medianSeries =
    mode === 'A'
      ? [...byUser.keys()]
          .map((userId) => ({
            userId,
            displayName: names.get(userId) ?? '—',
            points: runningMedian(
              completed.filter((g) => g.userId === userId).map((g) => ({ date: g.date, timeMs: g.stats.totalTimeMs! })),
            ),
          }))
          .filter((s) => s.points.length > 0)
      : []

  return {
    mode,
    topSolves,
    fastestBySetCount,
    topBySetCount,
    members,
    notables,
    personalBests: pbs,
    victoryNews: victoryNews(asPb),
    results,
    headToHead: pairs,
    medianSeries,
  }
}

// --- one player's history (the performance page) ---------------------------

export interface PlayerGame {
  /** game_records row id; ties a summary superlative back to its game. */
  id: string
  puzzleDate: string
  /** Sets on that day's board. */
  totalSets: number
  /** Wall-clock epoch ms when the board was revealed — for the time-of-day chart. */
  startedAtMs: number
  stats: GameStats
  events: TelemetryEvent[]
}

export interface PlayerHistory {
  userId: string
  displayName: string
  /** Newest puzzle date first. */
  games: PlayerGame[]
  summary: PlayerSummary
}

/**
 * Every league game one member has played, plus the summary derived from them.
 * Any member may look at any other member — RLS already allows reading the
 * league's records, and nothing here is a secret once a day has been played.
 */
export async function getPlayerHistory(
  leagueId: string,
  userId: string,
  mode: Mode,
): Promise<PlayerHistory> {
  const { data, error } = await supabase
    .from('game_records')
    .select('id, puzzle_date, total_sets, mode, started_at, events')
    .eq('context', 'league')
    .eq('league_id', leagueId)
    .eq('user_id', userId)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as {
    id: string
    puzzle_date: string
    total_sets: number
    mode: Mode
    started_at: string
    events: TelemetryEvent[]
  }[]

  const { data: prof } = await supabase
    .from('profiles')
    .select('display_name')
    .eq('id', userId)
    .maybeSingle()

  // Newest first, once — the page reads in that order and so do the
  // superlatives, whose ties then fall to the more recent game whatever order
  // the rows arrived in.
  rows.sort((a, b) => b.puzzle_date.localeCompare(a.puzzle_date))

  const records: GameRecord[] = rows.map((r) => ({
    id: r.id,
    player: userId,
    context: 'league',
    mode: r.mode,
    totalSets: r.total_sets,
    startedAtMs: Date.parse(r.started_at),
    events: r.events,
  }))

  const games: PlayerGame[] = rows.map((r, i) => ({
    id: r.id,
    puzzleDate: r.puzzle_date,
    totalSets: r.total_sets,
    startedAtMs: records[i]!.startedAtMs,
    stats: deriveStats(records[i]!),
    events: r.events,
  }))

  return {
    userId,
    displayName: (prof as { display_name: string } | null)?.display_name ?? '—',
    games,
    summary: summarisePlayer(records, 'league', mode),
  }
}

/**
 * For each league, whether the signed-in user has already played its CURRENT
 * puzzle — so the menu can show at a glance which leagues have a fresh game
 * waiting.
 *
 * The league-local date is computed client-side with the same rule the server
 * uses in today_puzzle() (`(now() at time zone tz)::date`), which is what makes
 * a league with a non-midnight rollover come out right: CORSICA's day turns at
 * 6pm US Eastern, not at the viewer's midnight.
 *
 * One query for every league rather than one each. A league whose timezone the
 * browser cannot parse is reported as unplayed — "there might be a game" is the
 * harmless direction to be wrong in.
 */
export async function getPlayedToday(
  leagues: readonly { id: string; timezone: string }[],
): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {}
  const dates = new Map<string, string>()
  for (const l of leagues) {
    const d = zonedDateISO(l.timezone, Date.now())
    out[l.id] = false
    if (d !== null) dates.set(l.id, d)
  }
  if (dates.size === 0) return out

  const { data: userData } = await supabase.auth.getUser()
  const userId = userData.user?.id
  if (!userId) return out

  const { data, error } = await supabase
    .from('game_records')
    .select('league_id, puzzle_date')
    .eq('context', 'league')
    .eq('user_id', userId)
    .in('league_id', [...dates.keys()])
    .in('puzzle_date', [...new Set(dates.values())])
  if (error) return out

  // Two leagues can share a date, so match on the PAIR — filtering by the two
  // `in` lists separately would mark a league played on another league's date.
  const played = new Set(
    ((data ?? []) as { league_id: string; puzzle_date: string }[]).map(
      (r) => `${r.league_id}|${r.puzzle_date}`,
    ),
  )
  for (const [leagueId, date] of dates) {
    out[leagueId] = played.has(`${leagueId}|${date}`)
  }
  return out
}

/** Has the signed-in user already submitted a game for this league + date? */
export async function hasPlayedToday(leagueId: string, puzzleDate: string): Promise<boolean> {
  const { data: userData } = await supabase.auth.getUser()
  const userId = userData.user?.id
  if (!userId) return false
  const { data, error } = await supabase
    .from('game_records')
    .select('id')
    .eq('context', 'league')
    .eq('league_id', leagueId)
    .eq('puzzle_date', puzzleDate)
    .eq('user_id', userId)
    .limit(1)
  if (error) throw new Error(error.message)
  return (data ?? []).length > 0
}
