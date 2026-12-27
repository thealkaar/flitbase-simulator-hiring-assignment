import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { restoreSession } from '../incident/incident-client';
import { readStoredSession, useIncidentStore } from '../store/incident.store';
import { CockpitPage } from './CockpitPage';

export function IncidentGate() {
  const navigate = useNavigate();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const stored = useIncidentStore.getState().session ?? readStoredSession();
    if (!stored) {
      navigate('/', { replace: true });
      return;
    }
    const snapshot = useIncidentStore.getState();
    if (snapshot.state && snapshot.session && snapshot.state.id === stored.incidentId) {
      setReady(true);
      return;
    }
    void restoreSession().then((ok) => {
      if (cancelled) return;
      if (ok) setReady(true);
      else navigate('/', { replace: true });
    });
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  if (!ready) {
    return (
      <div className="gate-loading" data-testid="incident-gate-loading">
        <div className="gate-card">
          <div className="brand">FlytBase · Live Incident Response</div>
          <p className="muted">Opening your incident…</p>
        </div>
      </div>
    );
  }
  return <CockpitPage />;
}
