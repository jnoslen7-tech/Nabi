import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GroupStats, SettingsStats, StatsFigures } from '../backend';
import type { GameSettings } from '../engine';

/**
 * Group stats UI: the "Stats" button + sheet (lobby and end screen) and the
 * end screen's "this game vs. the group" line. Server-only: App renders none of
 * this in demo mode. Styling is deliberately plain; a design pass comes later.
 */

export type LoadStats = () => Promise<GroupStats>;

/** Fetch stats once per `refreshKey` (null = don't fetch yet). */
export function useGroupStats(load: LoadStats | undefined, refreshKey: string | null) {
  const [stats, setStats] = useState<GroupStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!load || refreshKey === null) return;
    let live = true;
    setError(null);
    load().then(
      (s) => live && setStats(s),
      (e) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [load, refreshKey]);
  return { stats, error };
}

export const formatAverage = (avg: number | null) =>
  avg === null ? '–' : Number.isInteger(avg) ? String(avg) : avg.toFixed(1);

export const settingsLabel = (s: Pick<SettingsStats, 'maxClues' | 'errorsAllowed' | 'suits'>) =>
  `${s.maxClues} clues · ${s.errorsAllowed} error${s.errorsAllowed === 1 ? '' : 's'} · ${s.suits} suits${s.suits === 6 ? ' 🌈' : ''}`;

export const sameSettings = (b: SettingsStats, s: GameSettings) =>
  b.maxClues === s.maxClues && b.errorsAllowed === s.errorsAllowed && b.suits === s.suits;

const groupLabel = (names: string[]) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;

function Figures({ f }: { f: StatsFigures }) {
  const cells: [string, string | number][] = [
    ['Games', f.gamesPlayed],
    ['Average', formatAverage(f.averageScore)],
    ['Best', f.bestScore ?? '–'],
    ['Perfect', f.perfectGames],
    ['Bomb-outs', f.bombOuts],
    ['Streak', f.currentStreak],
  ];
  return (
    <dl className="stats-figures">
      {cells.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function StatsSheet({ load, onClose }: { load: LoadStats; onClose: () => void }) {
  const [openedAt] = useState(() => String(Date.now()));
  const { stats, error } = useGroupStats(load, openedAt);

  return createPortal(
    <div className="overlay stats-overlay" onClick={onClose}>
      <div className="sheet stats-sheet" onClick={(e) => e.stopPropagation()}>
        <h2>Stats</h2>
        {error && <p className="error-text">{error}</p>}
        {!stats && !error && <p className="muted">Loading…</p>}
        {stats && (
          <>
            <p className="muted">{groupLabel(stats.players)}, all games together</p>
            {stats.overall.gamesPlayed === 0 ? (
              <p className="muted">No finished games yet for this group. Play one and it shows up here.</p>
            ) : (
              <>
                <Figures f={stats.overall} />
                <p className="muted hint">Streak: games in a row without bombing out.</p>

                <h3 className="stats-h3">Last {stats.overall.recentScores.length}</h3>
                <ol className="stats-recent">
                  {stats.overall.recentScores.map((g, i) => (
                    <li key={i} className={g.outcome === 'lost' ? 'lost' : g.score >= g.maxScore ? 'perfect' : ''}>
                      {g.score}
                      <span className="muted">/{g.maxScore}</span>
                      {g.outcome === 'lost' && ' 💨'}
                    </li>
                  ))}
                </ol>
                <p className="muted hint">Newest first. 💨 marks a bomb-out.</p>

                <h3 className="stats-h3">By settings</h3>
                {stats.bySettings.map((b) => (
                  <section key={settingsLabel(b)} className="stats-bucket">
                    <p className="stats-bucket-label">
                      {settingsLabel(b)} <span className="muted">(out of {b.maxScore})</span>
                    </p>
                    <Figures f={b} />
                  </section>
                ))}
              </>
            )}
          </>
        )}
        <button type="button" className="ghost-btn" onClick={onClose}>
          Close
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** "Stats" button that opens the group's stats sheet. */
export function StatsButton({ load, small, initiallyOpen }: { load: LoadStats; small?: boolean; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen ?? false);
  return (
    <>
      <button type="button" className={`ghost-btn${small ? ' small' : ''}`} onClick={() => setOpen(true)}>
        Stats
      </button>
      {open && <StatsSheet load={load} onClose={() => setOpen(false)} />}
    </>
  );
}

/** End screen: this game's score against the group's average and best at the same settings. */
export function EndScreenComparison({ stats, score, settings }: { stats: GroupStats; score: number; settings: GameSettings }) {
  const bucket = stats.bySettings.find((b) => sameSettings(b, settings));
  if (!bucket) return null; // not recorded yet (shouldn't happen once the game has ended)
  if (bucket.gamesPlayed <= 1) {
    return <p className="muted hint center">Your group's first game at these settings.</p>;
  }
  return (
    <div className="end-compare">
      <dl className="stats-figures three">
        <div>
          <dt>This game</dt>
          <dd>{score}</dd>
        </div>
        <div>
          <dt>Group average</dt>
          <dd>{formatAverage(bucket.averageScore)}</dd>
        </div>
        <div>
          <dt>Group best</dt>
          <dd>{bucket.bestScore}</dd>
        </div>
      </dl>
      <p className="muted hint center">
        {bucket.gamesPlayed} games at {settingsLabel(bucket)}, this one included
      </p>
    </div>
  );
}
