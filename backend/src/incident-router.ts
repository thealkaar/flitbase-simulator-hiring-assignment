import { Router, type Request, type Response } from 'express';
import type { IncidentStore } from './incidents.js';
import type { IncidentCoordinator } from './incident-socket.js';

function tokenFrom(req: Request): string | undefined {
  const header = req.get('authorization') ?? '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim() || undefined;
  return undefined;
}

function sendError(res: Response, error: unknown): void {
  const status = (error as Error & { status?: number }).status ?? 400;
  res.status(status).json({ error: (error as Error).message });
}

export function incidentRouter(store: IncidentStore, coordinator: IncidentCoordinator): Router {
  const r = Router();

  r.post('/api/incidents', (req, res) => {
    try {
      const { incident, participant, token } = store.start({
        name: req.body?.name,
        ownerName: req.body?.ownerName,
        role: req.body?.role,
        latitude: req.body?.latitude === undefined ? undefined : Number(req.body.latitude),
        longitude: req.body?.longitude === undefined ? undefined : Number(req.body.longitude),
        locationLabel: req.body?.locationLabel,
      });
      coordinator.publishState(incident.id, participant.id);
      res.status(201).json({ token, participant, state: store.buildState(incident, participant.id) });
    } catch (error) {
      sendError(res, error);
    }
  });

  r.post('/api/incidents/:id/join', (req, res) => {
    try {
      const { incident, participant, token } = store.join(
        req.params.id,
        String(req.body?.accessCode ?? req.body?.code ?? ''),
        String(req.body?.name ?? ''),
        req.body?.role === undefined ? undefined : String(req.body.role),
      );
      coordinator.publishState(incident.id, participant.id);
      res.status(201).json({ token, participant, state: store.buildState(incident, participant.id) });
    } catch (error) {
      sendError(res, error);
    }
  });

  r.get('/api/incidents/:id', (req, res) => {
    try {
      res.json(store.getState(req.params.id, tokenFrom(req)));
    } catch (error) {
      sendError(res, error);
    }
  });

  r.get('/api/incidents/:id/history', (req, res) => {
    try {
      res.json(store.getHistory(req.params.id, tokenFrom(req)));
    } catch (error) {
      sendError(res, error);
    }
  });

  r.patch('/api/incidents/:id', (req, res) => {
    try {
      const { incident, participant } = store.authenticate(req.params.id, tokenFrom(req));
      store.updateIncidentLocation(req.params.id, tokenFrom(req), req.body ?? {});
      coordinator.publishState(incident.id, participant.id);
      res.json(store.buildState(incident, participant.id));
    } catch (error) {
      sendError(res, error);
    }
  });

  r.post('/api/incidents/:id/leave', (req, res) => {
    try {
      const { incident, participant } = store.authenticate(req.params.id, tokenFrom(req));
      const left = store.leave(req.params.id, tokenFrom(req));
      coordinator.publishState(incident.id, undefined);
      coordinator.disconnectParticipant(incident.id, participant.id);
      res.json(left);
    } catch (error) {
      sendError(res, error);
    }
  });

  r.post('/api/incidents/:id/location', (req, res) => {
    try {
      const { incident, participant } = store.authenticate(req.params.id, tokenFrom(req));
      const updated = store.updateLocation(
        req.params.id,
        tokenFrom(req),
        Number(req.body?.latitude),
        Number(req.body?.longitude),
      );
      coordinator.publishState(incident.id, participant.id);
      res.json(updated);
    } catch (error) {
      sendError(res, error);
    }
  });

  r.post('/api/incidents/:id/markers', (req, res) => {
    try {
      const { incident, participant } = store.authenticate(req.params.id, tokenFrom(req));
      const marker = store.addMarker(incident.id, tokenFrom(req), req.body ?? {});
      coordinator.publishState(incident.id, participant.id);
      res.status(201).json(marker);
    } catch (error) {
      sendError(res, error);
    }
  });

  r.patch('/api/incidents/:id/markers/:markerId', (req, res) => {
    try {
      const { incident, participant } = store.authenticate(req.params.id, tokenFrom(req));
      const marker = store.updateMarker(incident.id, tokenFrom(req), req.params.markerId, req.body ?? {});
      coordinator.publishState(incident.id, participant.id);
      res.json(marker);
    } catch (error) {
      sendError(res, error);
    }
  });

  r.post('/api/incidents/:id/messages', (req, res) => {
    try {
      const { incident, participant } = store.authenticate(req.params.id, tokenFrom(req));
      const message = store.addMessage(incident.id, tokenFrom(req), req.body ?? {});
      coordinator.publishState(incident.id, participant.id);
      res.status(201).json(message);
    } catch (error) {
      sendError(res, error);
    }
  });

  r.patch('/api/incidents/:id/messages/:messageId', (req, res) => {
    try {
      const { incident, participant } = store.authenticate(req.params.id, tokenFrom(req));
      const status = req.body?.status === 'done' ? 'done' : 'open';
      const message = store.updateMessageStatus(incident.id, tokenFrom(req), req.params.messageId, status);
      coordinator.publishState(incident.id, participant.id);
      res.json(message);
    } catch (error) {
      sendError(res, error);
    }
  });

  r.post('/api/incidents/:id/end', (req, res) => {
    try {
      const { incident, participant } = store.authenticate(req.params.id, tokenFrom(req));
      store.end(incident.id, tokenFrom(req));
      const state = store.getStateForParticipant(incident.id, participant.id);
      coordinator.endIncident(incident.id);
      res.json({ ok: true, state });
    } catch (error) {
      sendError(res, error);
    }
  });

  /* ---------------- development switches for mutation testing -------------- */
  r.get('/api/product-flags', (_req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.json({ bugs: store.getBugs() });
  });

  r.get('/api/bugs', (_req, res) => res.json({ bugs: store.getBugs(), available: store.allBugNames() }));
  r.post('/api/bugs/:name', (req, res) => {
    store.setBug(req.params.name, req.body?.enabled !== false);
    res.json({ bugs: store.getBugs(), available: store.allBugNames() });
  });
  r.delete('/api/bugs', (_req, res) => {
    store.clearBugs();
    res.json({ bugs: [] });
  });

  return r;
}
