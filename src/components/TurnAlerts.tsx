import { useEffect, useState } from 'react';
import type { GameBackend } from '../backend';
import {
  disableTurnAlerts,
  enableTurnAlerts,
  loadTurnAlertsPref,
  turnAlertState,
  type Seat,
  type TurnAlertState,
} from '../lib/push';

/**
 * The "turn alerts" preference, shaped by what this device can actually do:
 * install instructions on iOS Safari, a one-time permission button, Settings
 * guidance when blocked, and an on/off toggle once granted.
 */
export function TurnAlerts({ backend, seat }: { backend: GameBackend; seat: Seat }) {
  const [state, setState] = useState<TurnAlertState>(() => turnAlertState(backend));
  const [on, setOn] = useState(loadTurnAlertsPref);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Permission can change in Settings while the app is in the background.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') setState(turnAlertState(backend));
    };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [backend]);

  if (state === 'unavailable') return null;

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    setOn(true); // optimistic; reverted below if it doesn't stick
    try {
      const next = await enableTurnAlerts(backend, seat);
      setState(next);
      setOn(next === 'granted');
    } catch (e) {
      setOn(false);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    setError(null);
    setOn(false);
    try {
      await disableTurnAlerts(backend, seat);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="turn-alerts">
      {state === 'unsupported' && (
        <p className="muted turn-alerts-note">
          Turn alerts aren't available in this browser. On iPhone or iPad they need iOS 16.4 or later.
        </p>
      )}

      {state === 'ios-install' && (
        <p className="turn-alerts-note">
          <strong>Turn alerts on iPhone/iPad:</strong> tap <strong>Share</strong> then{' '}
          <strong>Add to Home Screen</strong>, open Hanabi from your Home Screen, type this room code, and turn
          alerts on there.
        </p>
      )}

      {state === 'ask' && (
        <button type="button" className="primary-btn slim" onClick={turnOn} disabled={busy}>
          {busy ? '…' : 'Turn on turn alerts'}
        </button>
      )}

      {state === 'denied' && (
        <p className="turn-alerts-note">
          <strong>Notifications are blocked for Hanabi.</strong> iPhone/iPad: Settings › Notifications › Hanabi ›
          Allow Notifications. Other browsers: the site settings next to the address bar. Then come back here.
        </p>
      )}

      {state === 'granted' && (
        <label className="setting-row checkbox">
          <input
            type="checkbox"
            checked={on}
            disabled={busy}
            onChange={(e) => void (e.target.checked ? turnOn() : turnOff())}
          />
          <span>
            Turn alerts
            <em className="muted block">a notification when it's your turn and you're not looking</em>
          </span>
        </label>
      )}

      {error && <p className="error-text">{error}</p>}
    </div>
  );
}
