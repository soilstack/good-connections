import { useMemo } from 'react'
import type { Mode } from '../game/board'
import { aggregateSolveTimes, type SolveTimeAggregate } from '../game/telemetry'
import { loadRecords } from './storage'
import { formatTime } from './format'
import { Card } from './Card'
import { CARD_THEMES, type CardTheme } from './cardThemes'
import type { AppTheme } from './appTheme'
import type { AuthState } from './useAuth'
import { LeaguesPanel } from './LeaguesPanel'
import type { League } from '../lib/leagues'

interface MenuProps {
  onStart: (mode: Mode) => void
  /** Bumped after each game so the history re-reads from storage. */
  refreshKey: number
  cardTheme: CardTheme
  onCardThemeChange: (theme: CardTheme) => void
  appTheme: AppTheme
  onAppThemeChange: (theme: AppTheme) => void
  auth: AuthState
  onSignIn: () => void
  onSignOut: () => void
  onSelectLeague: (league: League, intent?: 'play' | 'standings') => void
}

function AuthBar({
  auth,
  onSignIn,
  onSignOut,
}: {
  auth: AuthState
  onSignIn: () => void
  onSignOut: () => void
}) {
  if (auth.status === 'signedIn') {
    return (
      <div className="auth-bar">
        <span className="auth-who">
          Signed in as <strong>{auth.displayName}</strong>
        </span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onSignOut}>
          Sign out
        </button>
      </div>
    )
  }
  return (
    <div className="auth-bar">
      <span className="auth-who muted">Play daily league puzzles with friends</span>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        onClick={onSignIn}
        disabled={auth.status === 'loading'}
      >
        Sign in
      </button>
    </div>
  )
}

const THEME_PREVIEW_CARD = { count: 1, colour: 2, shape: 1, fill: 1 } as const

const APP_THEMES: { id: AppTheme; label: string }[] = [
  { id: 'system', label: 'Auto' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
]

/**
 * Page light/dark. Deliberately separate from the card style below: they are
 * different things, and mixing them into one control would imply a light page
 * forces a particular deck.
 */
function AppThemePicker({
  value,
  onChange,
}: {
  value: AppTheme
  onChange: (theme: AppTheme) => void
}) {
  return (
    <section className="theme-picker" aria-labelledby="app-theme-heading">
      <div className="theme-picker-head">
        <h3 id="app-theme-heading">Appearance</h3>
        <span>{value === 'system' ? 'Following your device' : `Always ${value}`}</span>
      </div>
      <div className="seg" role="group" aria-label="Appearance">
        {APP_THEMES.map((t) => {
          const selected = t.id === value
          return (
            <button
              type="button"
              key={t.id}
              className={`seg-option${selected ? ' is-active' : ''}`}
              aria-pressed={selected}
              onClick={() => onChange(t.id)}
            >
              {t.label}
            </button>
          )
        })}
      </div>
    </section>
  )
}

function ThemePicker({
  value,
  onChange,
}: {
  value: CardTheme
  onChange: (theme: CardTheme) => void
}) {
  return (
    <section className="theme-picker" aria-labelledby="theme-heading">
      <div className="theme-picker-head">
        <h3 id="theme-heading">Card style</h3>
        <span>{CARD_THEMES.find((theme) => theme.id === value)?.description}</span>
      </div>
      <div className="theme-options" role="group" aria-label="Card style">
        {CARD_THEMES.map((theme) => {
          const selected = theme.id === value
          return (
            <button
              type="button"
              className={`theme-option${selected ? ' is-active' : ''}`}
              aria-pressed={selected}
              onClick={() => onChange(theme.id)}
              key={theme.id}
            >
              <Card card={THEME_PREVIEW_CARD} theme={theme.id} label={`${theme.label} preview`} />
              <span>{theme.label}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

/**
 * Completed games only — an abandoned game is shorter than a finished one, so
 * counting it would make giving up look fast. In Modes B and C boards range
 * from 1 to 10 sets, and these numbers deliberately pool them all.
 */
function ModeCard({
  mode,
  title,
  blurb,
  agg,
  onStart,
}: {
  mode: Mode
  title: string
  blurb: string
  agg: SolveTimeAggregate
  onStart: (mode: Mode) => void
}) {
  const t = (ms: number | null) => (ms === null ? '—' : formatTime(ms))
  return (
    <button type="button" className="mode-card" onClick={() => onStart(mode)}>
      <span className="mode-card-title">{title}</span>
      <span className="mode-card-blurb">{blurb}</span>
      {agg.gamesCompleted === 0 ? (
        <span className="mode-card-stats">No completed games yet</span>
      ) : (
        <span className="mode-card-grid">
          <span className="mode-stat">
            <b>{agg.gamesCompleted}</b>completed
          </span>
          <span className="mode-stat">
            <b>{t(agg.medianTotalTimeMs)}</b>median
          </span>
          <span className="mode-stat">
            <b>{t(agg.p5TotalTimeMs)}</b>5th %ile
          </span>
          <span className="mode-stat">
            <b>{t(agg.p95TotalTimeMs)}</b>95th %ile
          </span>
        </span>
      )}
    </button>
  )
}

export function Menu({
  onStart,
  refreshKey,
  cardTheme,
  onCardThemeChange,
  appTheme,
  onAppThemeChange,
  auth,
  onSignIn,
  onSignOut,
  onSelectLeague,
}: MenuProps) {
  const records = useMemo(() => loadRecords(), [refreshKey])
  const aggA = aggregateSolveTimes(records, 'practice', 'A')
  const aggB = aggregateSolveTimes(records, 'practice', 'B')
  const aggC = aggregateSolveTimes(records, 'practice', 'C')

  return (
    <div className="menu">
      <header className="menu-head">
        <h1>Set</h1>
        <p className="muted">Find every set on the board.</p>
      </header>

      <AuthBar auth={auth} onSignIn={onSignIn} onSignOut={onSignOut} />

      {auth.status === 'signedIn' && (
        <section className="page-section" aria-labelledby="menu-leagues">
          <h2 id="menu-leagues" className="page-section-title">
            Your Leagues
          </h2>
          <LeaguesPanel onSelectLeague={onSelectLeague} />
        </section>
      )}

      <section className="page-section" aria-labelledby="menu-practice">
        <h2 id="menu-practice" className="page-section-title">
          Practice Boards
        </h2>
        <div className="mode-cards">
          <ModeCard
            mode="A"
            title="Mode A · Six sets"
            blurb="The board has exactly 6 sets. You can see how many remain."
            agg={aggA}
            onStart={onStart}
          />
          <ModeCard
            mode="B"
            title="Mode B · Unknown"
            blurb="Anywhere from 1 to 10 sets. You are not told how many."
            agg={aggB}
            onStart={onStart}
          />
          <ModeCard
            mode="C"
            title="Mode C · Hardcore"
            blurb="Unknown count, no auto-finish. Hit Done when you think you’re done — a wrong Done adds a growing time penalty."
            agg={aggC}
            onStart={onStart}
          />
        </div>
        <p className="muted menu-section-note">
          Times are over completed games only; boards of every size are pooled.
        </p>
      </section>

      <section className="page-section" aria-labelledby="menu-settings">
        <h2 id="menu-settings" className="page-section-title">
          Settings
        </h2>
        <AppThemePicker value={appTheme} onChange={onAppThemeChange} />
        <ThemePicker value={cardTheme} onChange={onCardThemeChange} />
      </section>
    </div>
  )
}
