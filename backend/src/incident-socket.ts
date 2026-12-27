import type { Server, Socket } from 'socket.io';
import type { IncidentStore } from './incidents.js';

export interface IncidentSocketDeps {
  store: IncidentStore;
  refused: () => boolean;
}

export interface IncidentCoordinator {
  publishState: (incidentId: string, actorId?: string) => void;
  endIncident: (incidentId: string) => void;
  disconnectParticipant: (incidentId: string, participantId: string) => void;
}

interface SocketData {
  incidentId?: string;
  participantId?: string;
}

/**
 * Dedicated namespace for incident participants. Every socket is bound to one
 * participant of one incident, receives only the state that participant may see,
 * and is the source of truth for connected/disconnected presence.
 */
export function attachIncidentSocket(io: Server, deps: IncidentSocketDeps): IncidentCoordinator {
  const { store } = deps;
  const ns = io.of('/incident');
  const socketsByParticipant = new Map<string, Set<Socket>>();
  const key = (incidentId: string, participantId: string) => `${incidentId}:${participantId}`;

  ns.use((socket, next) => {
    if (deps.refused()) return next(new Error('unavailable'));
    const auth = (socket.handshake.auth ?? {}) as { incidentId?: unknown; token?: unknown };
    if (typeof auth.incidentId !== 'string' || typeof auth.token !== 'string') {
      return next(new Error('unauthorized'));
    }
    const handle = store.tryAuth(auth.incidentId, auth.token);
    if (!handle) return next(new Error('unauthorized'));
    if (handle.incident.status === 'closed') return next(new Error('incident_closed'));
    const data = socket.data as SocketData;
    data.incidentId = auth.incidentId;
    data.participantId = handle.participant.id;
    next();
  });

  ns.on('connection', (socket: Socket) => {
    const data = socket.data as SocketData;
    const incidentId = data.incidentId!;
    const participantId = data.participantId!;
    const k = key(incidentId, participantId);
    let set = socketsByParticipant.get(k);
    if (!set) {
      set = new Set();
      socketsByParticipant.set(k, set);
    }
    set.add(socket);

    const changed = store.markConnected(incidentId, participantId);
    const state = store.getStateForParticipant(incidentId, participantId);
    if (state) socket.emit('state', state);
    if (changed) publishState(incidentId, undefined);

    socket.on('ack', (payload: unknown) => {
      const ids = Array.isArray((payload as { messageIds?: unknown })?.messageIds)
        ? ((payload as { messageIds: unknown[] }).messageIds.map(String).slice(0, 100))
        : [];
      if (ids.length === 0) return;
      if (store.ackMessages(incidentId, participantId, ids)) {
        publishState(incidentId, undefined);
      }
    });

    socket.on('disconnect', () => {
      const current = socketsByParticipant.get(k);
      current?.delete(socket);
      if (current && current.size === 0) {
        socketsByParticipant.delete(k);
        if (store.markDisconnected(incidentId, participantId)) {
          publishState(incidentId, undefined);
        }
      }
    });
  });

  function socketsFor(incidentId: string): Array<{ participantId: string; socket: Socket }> {
    const out: Array<{ participantId: string; socket: Socket }> = [];
    for (const [k, set] of socketsByParticipant) {
      if (!k.startsWith(`${incidentId}:`)) continue;
      const participantId = k.slice(incidentId.length + 1);
      for (const socket of set) out.push({ participantId, socket });
    }
    return out;
  }

  function publishState(incidentId: string, actorId?: string): void {
    const incident = store.get(incidentId);
    if (!incident) return;
    const dropOthers = Boolean(actorId) && store.hasBug('dropped-broadcast');
    const cache = new Map<string, ReturnType<IncidentStore['buildState']>>();
    for (const { participantId, socket } of socketsFor(incidentId)) {
      if (dropOthers && participantId !== actorId) continue;
      let state = cache.get(participantId);
      if (!state) {
        const built = store.getStateForParticipant(incidentId, participantId);
        if (!built) continue;
        state = built;
        cache.set(participantId, state);
      }
      socket.emit('state', state);
    }
  }

  function endIncident(incidentId: string): void {
    for (const { socket } of socketsFor(incidentId)) {
      socket.emit('ended', { incidentId });
    }
    setTimeout(() => {
      for (const { socket } of socketsFor(incidentId)) socket.disconnect(true);
    }, 200);
  }

  function disconnectParticipant(incidentId: string, participantId: string): void {
    const set = socketsByParticipant.get(key(incidentId, participantId));
    if (!set) return;
    for (const socket of [...set]) {
      socket.emit('removed');
      socket.disconnect(true);
    }
  }

  return { publishState, endIncident, disconnectParticipant };
}
