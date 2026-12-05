import { useState, type FormEvent } from 'react';
import { DEV_PERSONAS, setInMemoryToken, signInWithDevEmail } from '../lib/auth';

export interface AuthGateProps {
  reason?: string | null;
  onAuthenticated: () => void;
  onCancel?: () => void;
}

export function AuthGate({ reason, onAuthenticated, onCancel }: AuthGateProps) {
  const [tokenInput, setTokenInput] = useState('');
  const [busyEmail, setBusyEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handlePersonaClick = async (email: string) => {
    setBusyEmail(email);
    setError(null);
    try {
      const res = await signInWithDevEmail(email);
      if (res.ok) {
        onAuthenticated();
      } else {
        setError(res.message ?? 'Unable to issue dev session.');
      }
    } catch {
      setError('API unavailable while requesting dev token.');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleTokenSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = tokenInput.trim();
    if (!trimmed) {
      setError('Paste a valid JWT token first.');
      return;
    }
    setInMemoryToken(trimmed);
    setTokenInput('');
    setError(null);
    onAuthenticated();
  };

  return (
    <section className="auth-gate" aria-label="Workspace sign in">
      <div className="auth-card">
        <h2 className="auth-card__title">Sign in to workspace</h2>
        <p className="auth-card__subtitle">
          {reason ??
            'Select a seeded development account or paste a signed dev token. Tokens remain strictly in JS memory or httpOnly cookies, never localStorage.'}
        </p>

        {error ? (
          <div className="banner banner--error" role="alert">
            {error}
          </div>
        ) : null}

        <div className="persona-list" role="group" aria-label="Seeded development accounts">
          {DEV_PERSONAS.map((persona) => (
            <button
              key={persona.email}
              type="button"
              className="persona-btn"
              disabled={busyEmail !== null}
              onClick={() => void handlePersonaClick(persona.email)}
            >
              <span className="persona-btn__name">
                {busyEmail === persona.email ? 'Signing in…' : persona.label}
              </span>
              <span className="persona-btn__meta">{persona.roleSummary}</span>
            </button>
          ))}
        </div>

        <form className="token-form" onSubmit={handleTokenSubmit}>
          <label htmlFor="dev-jwt-input" className="filter-label">
            Or paste a dev JWT (held in memory only)
          </label>
          <div className="token-form__row">
            <input
              id="dev-jwt-input"
              type="password"
              autoComplete="off"
              className="text-input"
              placeholder="eyJhbGciOiJIUzI1NiIs..."
              value={tokenInput}
              onChange={(event) => setTokenInput(event.target.value)}
            />
            <button type="submit" className="btn btn--primary">
              Use token
            </button>
          </div>
        </form>

        {onCancel ? (
          <div className="auth-card__footer">
            <button type="button" className="btn btn--ghost" onClick={onCancel}>
              Cancel
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
