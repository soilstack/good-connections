/**
 * Said to a player who gave up with every set already found (see
 * gaveUpWithAllFound): there was nothing left to miss, only Done to press.
 * Used on the practice end page and, for the viewer's own game, the league page.
 */
export function HadThemAllBanner({ totalSets }: { totalSets: number }) {
  return (
    <div className="record-banner had-them-all-banner" role="status">
      <span className="record-banner-icon" aria-hidden="true">
        🤦
      </span>
      <span>
        <b>You had them all!</b> {totalSets === 1 ? 'The only set' : `All ${totalSets} sets`} found —
        then you gave up instead of pressing Done.
      </span>
    </div>
  )
}
