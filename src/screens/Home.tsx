import { useState } from 'react';

export function Home({
  initialRoomCode,
  initialName,
  installedApp,
  iosBrowserTab,
  onCreate,
  onJoin,
  busy,
  error,
}: {
  initialRoomCode: string | null;
  /** The last name used on this device. */
  initialName: string;
  /** Running from the Home Screen: shared links open in Safari, not here, so lead with the code. */
  installedApp: boolean;
  /** iPhone/iPad Safari tab: friends who installed the app should type the code there. */
  iosBrowserTab: boolean;
  onCreate: (name: string) => void;
  onJoin: (roomCode: string, name: string) => void;
  busy: boolean;
  error: string | null;
}) {
  const [name, setName] = useState(initialName);
  const [code, setCode] = useState(initialRoomCode ?? '');
  const [mode, setMode] = useState<'create' | 'join'>(initialRoomCode || installedApp ? 'join' : 'create');

  const canSubmit = name.trim().length > 0 && (mode === 'create' || code.trim().length >= 3);

  return (
    <div className="screen home">
      <div className="home-hero">
        <div className="home-lantern">花火</div>
        <h1>Hanabi</h1>
        <p className="tagline">build fireworks together, one clue at a time</p>
      </div>

      <form
        className="home-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canSubmit || busy) return;
          if (mode === 'create') onCreate(name.trim());
          else onJoin(code.trim().toUpperCase(), name.trim());
        }}
      >
        <input
          className="text-input"
          placeholder="Your name"
          value={name}
          maxLength={16}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />

        <div className="segmented">
          <button
            type="button"
            className={mode === 'create' ? 'active' : ''}
            onClick={() => setMode('create')}
          >
            New game
          </button>
          <button
            type="button"
            className={mode === 'join' ? 'active' : ''}
            onClick={() => setMode('join')}
          >
            Join with code
          </button>
        </div>

        {mode === 'join' && (
          <>
            <input
              className={`text-input room-code-input${installedApp ? ' prominent' : ''}`}
              placeholder={installedApp ? 'ROOM CODE' : 'ROOM CODE (e.g. FOX-742)'}
              aria-label="Room code"
              value={code}
              maxLength={8}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
            {installedApp && (
              <p className="muted hint center code-hint">Got a link from a friend? Links open in Safari, so type its room code here.</p>
            )}
          </>
        )}

        {iosBrowserTab && (
          <p className="muted hint center">
            Have Hanabi on your Home Screen? Open it there and type{' '}
            {initialRoomCode ? <strong>{initialRoomCode}</strong> : 'the room code'} to get turn alerts.
          </p>
        )}

        {error && <p className="error-text">{error}</p>}

        <button type="submit" className="primary-btn" disabled={!canSubmit || busy}>
          {busy ? '…' : mode === 'create' ? 'Create room' : 'Join room'}
        </button>
      </form>
    </div>
  );
}
