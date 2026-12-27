import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { joinIncident } from '../incident/incident-client';
import { useIncidentStore } from '../store/incident.store';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function JoinPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const storedSession = useIncidentStore((s) => s.session);
  const params = new URLSearchParams(location.search);
  const linkedIncident = params.get('incident') ?? '';
  const linkedCode = params.get('code') ?? '';

  const [incidentId, setIncidentId] = useState(linkedIncident);
  const [code, setCode] = useState(linkedCode);
  const [name, setName] = useState('Responder');
  const [role, setRole] = useState('Responder');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canResume = Boolean(storedSession && linkedIncident && storedSession.incidentId === linkedIncident);

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const id = incidentId.trim();
    if (!id) {
      setError('Enter the incident ID or open the invite link from the owner.');
      return;
    }
    if (!code.trim()) {
      setError('Enter the access code from the incident owner.');
      return;
    }
    if (!name.trim()) {
      setError('Enter your name so the team knows who joined.');
      return;
    }
    setBusy(true);
    try {
      await joinIncident(id, { accessCode: code.trim().toUpperCase(), name: name.trim(), role: role.trim() || 'Responder' });
      navigate('/incident');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="landing" data-testid="join-page">
      <header className="landing-top">
        <div className="brand">FlytBase · Live Incident Response</div>
        <div className="landing-top-right">
          <Link className="dashboard-link" to="/">
            Home
          </Link>
        </div>
      </header>
      <main className="landing-main landing-main-narrow">
        <section className="landing-card" aria-labelledby="join-heading">
          <h1 id="join-heading" className="join-title">
            Join the incident
          </h1>
          <p className="muted">
            {linkedIncident
              ? 'Check the incident and enter your name to join the shared response room.'
              : 'Enter the incident ID, access code and your name.'}
          </p>

          {canResume && (
            <div className="resume-inline" data-testid="resume-inline">
              <span>
                You already have a session here as <strong>{storedSession?.name}</strong>.
              </span>
              <button type="button" className="btn btn-small" data-testid="resume-invite" onClick={() => navigate('/incident')}>
                Resume instead
              </button>
            </div>
          )}

          <form className="landing-form" onSubmit={(e) => void handleJoin(e)} data-testid="join-page-form">
            <label htmlFor="join-incident-id">Incident ID</label>
            <input
              id="join-incident-id"
              data-testid="join-incident-id"
              value={incidentId}
              onChange={(e) => setIncidentId(e.target.value)}
              placeholder="inc-…"
              autoComplete="off"
              spellCheck={false}
            />
            <label htmlFor="join-code">Access code</label>
            <input
              id="join-code"
              data-testid="join-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="10-character code"
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
            />
            <label htmlFor="join-name">Your name</label>
            <input
              id="join-name"
              data-testid="join-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Responder"
              maxLength={60}
            />
            <label htmlFor="join-role">Your role</label>
            <input
              id="join-role"
              data-testid="join-role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder="Responder"
              maxLength={40}
            />
            {error && (
              <div className="incident-error" role="alert" data-testid="join-error">
                {error}
              </div>
            )}
            <button type="submit" className="btn btn-primary" data-testid="incident-join" disabled={busy}>
              {busy ? 'Joining…' : 'Join incident'}
            </button>
          </form>
          <p className="muted landing-hint">
            No invite? <Link to="/">Start a new incident</Link>.
          </p>
        </section>
      </main>
    </div>
  );
}
