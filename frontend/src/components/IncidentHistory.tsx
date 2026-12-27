import { useMemo } from 'react';
import type { IncidentEvent, IncidentState } from '@cockpit/protocol';
import { useIncidentStore } from '../store/incident.store';

function hhmmss(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function coord(v: unknown): string {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(4) : '?';
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export function describeEvent(event: IncidentEvent, state: IncidentState | null): string {
  const p = (event.payload && typeof event.payload === 'object' ? event.payload : {}) as Record<string, unknown>;
  const names = new Map((state?.participants ?? []).map((p) => [p.id, p.name]));
  switch (event.type) {
    case 'incident.started':
      return `started incident "${text(p.name)}" at ${coord(p.latitude)}, ${coord(p.longitude)}${p.label ? ` (${text(p.label)})` : ''}`;
    case 'incident.location.updated':
      return `moved incident site to ${coord(p.latitude)}, ${coord(p.longitude)}${p.label ? ` (${text(p.label)})` : ''}`;
    case 'incident.ended': {
      const ms = Number(p.durationMs);
      const mins = Number.isFinite(ms) ? Math.round(ms / 6000) / 10 : 0;
      return `ended the incident after ${mins} min`;
    }
    case 'participant.joined':
      return p.alreadyPresent
        ? `joined as ${text(p.name)} (${text(p.role)}) — participant was already present`
        : `joined as ${text(p.name)} (${text(p.role)})`;
    case 'participant.left':
      return `left the incident`;
    case 'participant.connected':
      return `reconnected`;
    case 'participant.disconnected':
      return `disconnected`;
    case 'participant.location':
      return `shared location ${coord(p.latitude)}, ${coord(p.longitude)}`;
    case 'marker.created': {
      const m = (p.marker ?? {}) as Record<string, unknown>;
      return `added ${text(m.type) === 'area' ? 'area' : 'point'} marker "${text(m.label)}" at ${coord(m.latitude)}, ${coord(m.longitude)}${m.notes ? ` — ${text(m.notes)}` : ''}`;
    }
    case 'marker.updated':
      return `updated marker "${text(p.label)}" (${text(p.type) || 'point'}) at ${coord(p.latitude)}, ${coord(p.longitude)}${p.revision ? `, revision ${p.revision}` : ''}`;
    case 'message.sent': {
      const kind = p.kind === 'request' ? 'request' : 'message';
      const recipients = Array.isArray(p.recipientIds)
        ? (p.recipientIds as string[]).map((id) => names.get(id) ?? id).join(', ')
        : null;
      const scope = recipients ? `to ${recipients}` : 'to everyone';
      const urgent = p.priority === 'urgent' ? ' URGENT' : '';
      const attachment = p.hasAttachment ? ` [attachment${p.attachmentName ? `: ${text(p.attachmentName)}` : ''}]` : '';
      return `sent ${kind}${urgent} (${scope}): "${text(p.text)}"${attachment}`;
    }
    case 'message.delivered':
      return `received message ${text(p.messageId)}`;
    case 'request.updated':
      return `marked request ${text(p.messageId)} as ${text(p.status)}`;
    case 'simulator.event': {
      const rest = Object.entries(p)
        .filter(([k]) => k !== 'kind')
        .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
        .join(' ');
      return `simulator ${text(p.kind)}${rest ? ` (${rest})` : ''}`;
    }
    default:
      return event.type;
  }
}

export function eventLabel(type: IncidentEvent['type']): string {
  return type.replace(/[._]/g, ' ');
}

export function IncidentHistory() {
  const state = useIncidentStore((s) => s.state);
  const events = useIncidentStore((s) => s.events);
  const loading = useIncidentStore((s) => s.historyLoading);
  const sorted = useMemo(() => [...events].sort((a, b) => a.seq - b.seq), [events]);

  return (
    <section className="history" data-testid="incident-history">
      <div className="history-head">
        <h3>Timeline</h3>
        <span className="muted" data-testid="history-count">
          {loading ? 'loading…' : `${sorted.length} events`}
        </span>
      </div>
      {sorted.length === 0 && !loading && <p className="muted">No events recorded yet.</p>}
      <ol className="history-list" data-testid="history-list">
        {sorted.map((event) => {
          const actor = event.actorName ?? 'System';
          const payload = (event.payload && typeof event.payload === 'object' ? event.payload : {}) as Record<string, unknown>;
          return (
            <li
              key={event.id}
              className={`history-item history-${event.type.replace(/\./g, '-')}`}
              data-testid={`event-${event.seq}`}
              data-seq={event.seq}
              data-event-type={event.type}
              data-actor-id={event.actorId ?? ''}
              data-actor-name={actor}
              data-message-id={text(payload.messageId)}
            >
              <div className="history-meta">
                <span className="history-seq">#{event.seq}</span>
                <span className="history-type">{eventLabel(event.type)}</span>
                <time dateTime={new Date(event.timestamp).toISOString()}>{hhmmss(event.timestamp)}</time>
              </div>
              <div className="history-body">
                <strong className="history-actor" data-testid={`event-actor-${event.seq}`}>
                  {actor}
                </strong>{' '}
                <span data-testid={`event-detail-${event.seq}`}>{describeEvent(event, state)}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
