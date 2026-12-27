import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { config } from '../config';
import { joinIncident, startIncident } from '../incident/incident-client';
import { useIncidentStore } from '../store/incident.store';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function LandingPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const storedSession = useIncidentStore((s) => s.session);

  const [incidentName, setIncidentName] = useState('Warehouse fire');
  const [ownerName, setOwnerName] = useState('Commander');
  const [ownerRole, setOwnerRole] = useState('Incident commander');
  const [lat, setLat] = useState('18.5613');
  const [lon, setLon] = useState('73.6944');
  const [locLabel, setLocLabel] = useState('Incident site');
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const [joinRef, setJoinRef] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [joinName, setJoinName] = useState('Responder');
  const [joinRole, setJoinRole] = useState('Responder');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  const params = new URLSearchParams(location.search);
  const linkedIncident = params.get('incident');

  // An invite link looks like `/?incident=<id>&code=<code>`: send it to the join screen.
  if (linkedIncident) {
    return <Navigate to={`/join?${params.toString()}`} replace />;
  }

  async function handleStart(e: FormEvent) {
    e.preventDefault();
    setStartError(null);
    let latitude: number | undefined;
    let longitude: number | undefined;
    if (lat.trim() !== '' || lon.trim() !== '') {
      latitude = Number(lat);
      longitude = Number(lon);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
        setStartError('Enter a valid latitude and longitude (or leave both blank to use the default site).');
        return;
      }
    }
    setStarting(true);
    try {
      await startIncident({
        name: incidentName.trim() || 'Untitled incident',
        ownerName: ownerName.trim() || 'Incident commander',
        role: ownerRole.trim() || 'Incident commander',
        latitude,
        longitude,
        locationLabel: locLabel.trim() || 'Incident site',
      });
      navigate('/incident');
    } catch (error) {
      setStartError(errorMessage(error));
    } finally {
      setStarting(false);
    }
  }

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    setJoinError(null);
    let incidentId = joinRef.trim();
    let code = joinCode;
    if (incidentId.includes('?')) {
      try {
        const url = new URL(incidentId, window.location.origin);
        incidentId = url.searchParams.get('incident') ?? '';
        code = url.searchParams.get('code') ?? code;
      } catch {
        setJoinError('That invite link could not be read.');
        return;
      }
    }
    if (!incidentId) {
      setJoinError('Paste the invite link or enter the incident ID.');
      return;
    }
    if (!code.trim()) {
      setJoinError('Enter the access code from the incident owner.');
      return;
    }
    if (!joinName.trim()) {
      setJoinError('Enter your name so the team knows who joined.');
      return;
    }
    setJoining(true);
    try {
      await joinIncident(incidentId, {
        accessCode: code.trim().toUpperCase(),
        name: joinName.trim(),
        role: joinRole.trim() || 'Responder',
      });
      navigate('/incident');
    } catch (error) {
      setJoinError(errorMessage(error));
    } finally {
      setJoining(false);
    }
  }

  return (
    <div className="landing" data-testid="landing-page">
      <header className="landing-top">
        <div className="brand">FlytBase · Live Incident Response</div>
        <div className="landing-top-right">
          <a className="dashboard-link" href={`${config.apiUrl}/dashboard`} target="_blank" rel="noreferrer">
            Control panel →
          </a>
        </div>
      </header>

      <main className="landing-main">
        <div className="landing-hero">
          <h1>One shared picture for every responder.</h1>
          <p>
            Start an incident, invite your team with a link, and coordinate live on a shared map — drone video and
            telemetry, teammate positions, markers, requests and messages, all in one room that works on a phone.
          </p>
          <ul className="landing-points">
            <li>Freshness badges tell you what is live, delayed, stale or disconnected.</li>
            <li>Everyone sees markers, requests and messages as they happen.</li>
            <li>After the incident ends, the timeline is kept as a read-only record.</li>
          </ul>
        </div>

        {storedSession && (
          <div className="landing-card resume-card" data-testid="resume-card">
            <h2>Resume your incident</h2>
            <p className="muted">
              You have a session for <code>{storedSession.incidentId}</code> as {storedSession.name || 'a participant'}.
            </p>
            <button type="button" className="btn btn-primary" data-testid="resume-incident" onClick={() => navigate('/incident')}>
              Resume incident
            </button>
          </div>
        )}

        <div className="landing-grid">
          <section className="landing-card" aria-labelledby="start-heading">
            <h2 id="start-heading">Start an incident</h2>
            <p className="muted">You become the incident owner and can invite responders.</p>
            <form className="landing-form" onSubmit={(e) => void handleStart(e)} data-testid="start-form">
              <label htmlFor="incident-name">Incident name</label>
              <input
                id="incident-name"
                data-testid="incident-name"
                value={incidentName}
                onChange={(e) => setIncidentName(e.target.value)}
                placeholder="Warehouse fire"
                maxLength={80}
                required
              />
              <label htmlFor="owner-name">Your name</label>
              <input
                id="owner-name"
                data-testid="owner-name"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder="Commander"
                maxLength={60}
                required
              />
              <label htmlFor="owner-role">Your role</label>
              <input
                id="owner-role"
                data-testid="owner-role"
                value={ownerRole}
                onChange={(e) => setOwnerRole(e.target.value)}
                placeholder="Incident commander"
                maxLength={40}
              />
              <fieldset className="landing-fieldset">
                <legend>Incident site</legend>
                <div className="landing-coords">
                  <div>
                    <label htmlFor="incident-lat">Latitude</label>
                    <input
                      id="incident-lat"
                      data-testid="incident-lat"
                      inputMode="decimal"
                      value={lat}
                      onChange={(e) => setLat(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="incident-lon">Longitude</label>
                    <input
                      id="incident-lon"
                      data-testid="incident-lon"
                      inputMode="decimal"
                      value={lon}
                      onChange={(e) => setLon(e.target.value)}
                    />
                  </div>
                </div>
                <label htmlFor="incident-location-label">Site label</label>
                <input
                  id="incident-location-label"
                  data-testid="incident-location-label"
                  value={locLabel}
                  onChange={(e) => setLocLabel(e.target.value)}
                  maxLength={80}
                />
              </fieldset>
              {startError && (
                <div className="incident-error" role="alert" data-testid="landing-error">
                  {startError}
                </div>
              )}
              <button type="submit" className="btn btn-primary" data-testid="incident-start" disabled={starting}>
                {starting ? 'Starting…' : 'Start incident'}
              </button>
            </form>
          </section>

          <section className="landing-card" aria-labelledby="join-heading">
            <h2 id="join-heading">Join an incident</h2>
            <p className="muted">Use the invite link and access code from the incident owner.</p>
            <form className="landing-form" onSubmit={(e) => void handleJoin(e)} data-testid="join-form">
              <label htmlFor="join-ref">Invite link or incident ID</label>
              <input
                id="join-ref"
                data-testid="join-ref"
                value={joinRef}
                onChange={(e) => setJoinRef(e.target.value)}
                placeholder="Paste the invite link"
              />
              <label htmlFor="join-code">Access code</label>
              <input
                id="join-code"
                data-testid="join-code"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value)}
                placeholder="10-character code"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
              />
              <label htmlFor="join-name">Your name</label>
              <input
                id="join-name"
                data-testid="join-name"
                value={joinName}
                onChange={(e) => setJoinName(e.target.value)}
                placeholder="Responder"
                maxLength={60}
              />
              <label htmlFor="join-role">Your role</label>
              <input
                id="join-role"
                data-testid="join-role"
                value={joinRole}
                onChange={(e) => setJoinRole(e.target.value)}
                placeholder="Responder"
                maxLength={40}
              />
              {joinError && (
                <div className="incident-error" role="alert" data-testid="landing-join-error">
                  {joinError}
                </div>
              )}
              <button type="submit" className="btn" data-testid="incident-join" disabled={joining}>
                {joining ? 'Joining…' : 'Join incident'}
              </button>
            </form>
            <p className="muted landing-hint">
              Opened an invite link? It goes straight to the join screen with the incident filled in.
            </p>
          </section>
        </div>

        <footer className="landing-footer muted">
          <Link to="/">Home</Link> · <a href={`${config.apiUrl}/dashboard`} target="_blank" rel="noreferrer">Control panel</a>
        </footer>
      </main>
    </div>
  );
}
