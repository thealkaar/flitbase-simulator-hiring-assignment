import { io, type Socket } from 'socket.io-client';
import type {
  IncidentEvent,
  IncidentHistory,
  IncidentMessage,
  IncidentSessionResponse,
  IncidentState,
  StartIncidentRequest,
} from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import { config } from '../config';
import { readStoredSession, useIncidentStore, writeStoredSession, type StoredSession } from '../store/incident.store';
import { bugOn, refreshFlags } from '../store/flags.store';

let socket: Socket | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let acked = new Set<string>();
let lastHistoryCount = -1;
let historyInFlight = false;
let endedHandled = false;

function newClientMessageId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `cm-${random}`;
}

function sessionFromResponse(res: IncidentSessionResponse, incidentId: string): StoredSession {
  return {
    incidentId,
    token: res.token,
    participantId: res.participant.id,
    name: res.participant.name,
    role: res.participant.role,
  };
}

function resetSessionScopedState(): void {
  acked = new Set();
  lastHistoryCount = -1;
  historyInFlight = false;
  endedHandled = false;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

export function clearIncidentSession(): void {
  disconnectIncidentSocket();
  resetSessionScopedState();
  writeStoredSession(null);
  useIncidentStore.setState({
    session: null,
    state: null,
    events: [],
    connection: 'idle',
    error: null,
    historyLoading: false,
    placeMode: null,
    pendingPoint: null,
    selectedMarkerId: null,
    dismissedUrgent: [],
    lastSent: null,
    focus: null,
  });
}

function applySession(res: IncidentSessionResponse, incidentId: string): void {
  resetSessionScopedState();
  const session = sessionFromResponse(res, incidentId);
  writeStoredSession(session);
  useIncidentStore.setState({
    session,
    error: null,
    connection: 'connecting',
    state: null,
    events: [],
    placeMode: null,
    pendingPoint: null,
    selectedMarkerId: null,
    dismissedUrgent: [],
    lastSent: null,
    focus: null,
  });
  useIncidentStore.getState().applyState(res.state);
  connectIncidentSocket(incidentId, res.token);
  void loadHistory();
}

export async function startIncident(body: StartIncidentRequest): Promise<IncidentSessionResponse> {
  const res = await apiFetch<IncidentSessionResponse>('/api/incidents', { method: 'POST', body });
  applySession(res, res.state.id);
  return res;
}

export async function joinIncident(id: string, body: { accessCode: string; name: string; role?: string }): Promise<IncidentSessionResponse> {
  const res = await apiFetch<IncidentSessionResponse>(`/api/incidents/${encodeURIComponent(id)}/join`, {
    method: 'POST',
    body,
  });
  applySession(res, id);
  return res;
}

let restoreInFlight: Promise<boolean> | null = null;

/** Restore a session from localStorage after a refresh. Returns true when a live or closed incident is available. */
export function restoreSession(): Promise<boolean> {
  if (!restoreInFlight) {
    restoreInFlight = restoreSessionInner().finally(() => {
      restoreInFlight = null;
    });
  }
  return restoreInFlight;
}

async function restoreSessionInner(): Promise<boolean> {
  const session = readStoredSession();
  if (!session) return false;
  useIncidentStore.setState({ session, connection: 'connecting', error: null });
  await refreshFlags();
  try {
    const state = await apiFetch<IncidentState>(`/api/incidents/${encodeURIComponent(session.incidentId)}`, {
      token: session.token,
    });
    useIncidentStore.getState().applyState(state);
    await loadHistory();
    if (state.status === 'open') connectIncidentSocket(session.incidentId, session.token);
    else useIncidentStore.getState().setConnection('ended');
    return true;
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 401 || status === 403 || status === 404) {
      clearIncidentSession();
      return false;
    }
    // Network is down: keep the session so the app can retry when it returns.
    useIncidentStore.getState().setConnection('reconnecting');
    useIncidentStore.getState().setError('Cannot reach the server. Retrying…');
    connectIncidentSocket(session.incidentId, session.token);
    return true;
  }
}

export function disconnectIncidentSocket(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (socket) {
    socket.removeAllListeners();
    socket.io.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
}

export function connectIncidentSocket(incidentId: string, token: string): void {
  disconnectIncidentSocket();
  const store = useIncidentStore.getState();
  if (store.connection !== 'ended') useIncidentStore.getState().setConnection('connecting');
  let hadConnected = false;

  const s = io(`${config.apiUrl}/incident`, {
    auth: { incidentId, token },
    reconnection: true,
    reconnectionDelay: 800,
    reconnectionDelayMax: 4000,
  });
  socket = s;

  s.on('connect', () => {
    if (socket !== s) return;
    useIncidentStore.getState().markSocketConnected();
    useIncidentStore.getState().setError(null);
    const state = useIncidentStore.getState().state;
    if (state) scheduleAck(state);
    if (hadConnected && bugOn('reconnect-duplicate')) void resendLastMessage();
    hadConnected = true;
  });

  s.on('state', (payload: IncidentState) => {
    if (socket !== s || !payload || payload.id !== incidentId) return;
    handleState(payload);
  });

  s.on('ended', () => {
    if (socket !== s) return;
    void handleEnded(incidentId, token);
  });

  s.on('removed', () => {
    if (socket !== s) return;
    const current = useIncidentStore.getState().session;
    if (current && current.incidentId !== incidentId) return;
    clearIncidentSession();
  });

  s.on('disconnect', (reason) => {
    if (socket !== s) return;
    if (reason === 'io client disconnect') return;
    if (useIncidentStore.getState().connection === 'ended') return;
    useIncidentStore.getState().setConnection('reconnecting');
    if (reason === 'io server disconnect') {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (socket === s) s.connect();
      }, 1000);
    }
  });

  s.on('connect_error', (err: Error) => {
    if (socket !== s) return;
    if (err.message === 'unauthorized') {
      useIncidentStore.getState().setError('This session is no longer valid. Ask for the invite link again.');
      clearIncidentSession();
      return;
    }
    if (err.message === 'incident_closed') {
      void handleEnded(incidentId, token);
      return;
    }
    if (useIncidentStore.getState().connection !== 'ended') {
      useIncidentStore.getState().setConnection('reconnecting');
    }
    // Middleware rejections (e.g. socket-refuse fault) leave the socket inactive; retry ourselves.
    if (!s.active && !retryTimer) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (socket === s) s.connect();
      }, 1500);
    }
  });
}

function handleState(state: IncidentState): void {
  useIncidentStore.getState().applyState(state);
  scheduleAck(state);
  if (state.status === 'closed') {
    useIncidentStore.getState().setConnection('ended');
    disconnectIncidentSocket();
    void loadHistory();
    return;
  }
  if (state.eventCount !== lastHistoryCount && !historyInFlight) void loadHistory();
}

async function handleEnded(incidentId: string, token: string): Promise<void> {
  if (endedHandled) return;
  endedHandled = true;
  disconnectIncidentSocket();
  useIncidentStore.getState().setConnection('ended');
  try {
    const state = await apiFetch<IncidentState>(`/api/incidents/${encodeURIComponent(incidentId)}`, { token });
    useIncidentStore.getState().applyState(state);
  } catch {
    const current = useIncidentStore.getState().state;
    if (current) useIncidentStore.getState().applyState({ ...current, status: 'closed', endedAt: current.endedAt ?? Date.now() });
  }
  await loadHistory();
}

function scheduleAck(state: IncidentState): void {
  const s = socket;
  if (!s || !s.connected) return;
  const me = state.viewerId;
  const mine = state.participants.find((p) => p.id === me);
  const joinedAt = mine?.joinedAt ?? 0;
  const ids = state.messages
    .filter(
      (m) =>
        m.authorId !== me &&
        !m.deliveredTo.includes(me) &&
        (m.recipientIds === null || m.recipientIds.includes(me)) &&
        m.timestamp >= joinedAt &&
        !acked.has(m.id),
    )
    .map((m) => m.id);
  if (ids.length === 0) return;
  for (const id of ids) acked.add(id);
  s.emit('ack', { messageIds: ids });
}

async function resendLastMessage(): Promise<void> {
  const last = useIncidentStore.getState().lastSent;
  const session = useIncidentStore.getState().session;
  if (!last || !session || last.incidentId !== session.incidentId) return;
  try {
    await apiFetch<IncidentMessage>(`/api/incidents/${encodeURIComponent(last.incidentId)}/messages`, {
      method: 'POST',
      token: session.token,
      body: { ...last.payload, clientMessageId: last.clientMessageId },
    });
  } catch {
    // The real send already succeeded before the drop; this retry is best-effort.
  }
}

export async function loadHistory(): Promise<void> {
  const { session, state } = useIncidentStore.getState();
  if (!session || historyInFlight) return;
  historyInFlight = true;
  useIncidentStore.getState().setHistoryLoading(true);
  try {
    const history = await apiFetch<IncidentHistory>(`/api/incidents/${encodeURIComponent(session.incidentId)}/history`, {
      token: session.token,
    });
    lastHistoryCount = history.state.eventCount;
    useIncidentStore.getState().setEvents(history.events);
    const current = useIncidentStore.getState().state;
    if (current && history.state.revision > current.revision) useIncidentStore.getState().applyState(history.state);
  } catch (error) {
    if ((error as { status?: number }).status === 401) clearIncidentSession();
    useIncidentStore.getState().setEvents(useIncidentStore.getState().events);
  } finally {
    historyInFlight = false;
    useIncidentStore.getState().setHistoryLoading(false);
  }
}

function requireToken(): { incidentId: string; token: string } {
  const session = useIncidentStore.getState().session;
  if (!session) throw new Error('No active incident');
  return { incidentId: session.incidentId, token: session.token };
}

export interface SendMessageInput {
  text: string;
  recipientIds?: string[] | null;
  priority?: 'normal' | 'urgent';
  markerId?: string;
  kind?: 'message' | 'request';
  target?: { latitude?: number; longitude?: number; label?: string; deviceId?: string; markerId?: string };
  attachment?: { dataUrl: string; name?: string };
}

export async function sendMessage(input: SendMessageInput): Promise<IncidentMessage> {
  const { incidentId, token } = requireToken();
  const clientMessageId = newClientMessageId();
  const payload: Record<string, unknown> = {
    ...input,
    recipientIds: input.recipientIds && input.recipientIds.length ? input.recipientIds : null,
    clientMessageId,
  };
  useIncidentStore.getState().setLastSent({ incidentId, payload, clientMessageId });
  return apiFetch<IncidentMessage>(`/api/incidents/${encodeURIComponent(incidentId)}/messages`, {
    method: 'POST',
    token,
    body: payload,
  });
}

export async function updateRequestStatus(messageId: string, status: 'open' | 'done'): Promise<IncidentMessage> {
  const { incidentId, token } = requireToken();
  return apiFetch<IncidentMessage>(`/api/incidents/${encodeURIComponent(incidentId)}/messages/${encodeURIComponent(messageId)}`, {
    method: 'PATCH',
    token,
    body: { status },
  });
}

export async function updateMyLocation(latitude: number, longitude: number): Promise<void> {
  const { incidentId, token } = requireToken();
  await apiFetch(`/api/incidents/${encodeURIComponent(incidentId)}/location`, {
    method: 'POST',
    token,
    body: { latitude, longitude },
  });
}

export async function updateIncidentLocation(body: { latitude: number; longitude: number; label?: string }): Promise<void> {
  const { incidentId, token } = requireToken();
  await apiFetch(`/api/incidents/${encodeURIComponent(incidentId)}`, { method: 'PATCH', token, body });
}

export async function addMarker(body: Record<string, unknown>): Promise<unknown> {
  const { incidentId, token } = requireToken();
  const marker = await apiFetch<{ id: string }>(`/api/incidents/${encodeURIComponent(incidentId)}/markers`, {
    method: 'POST',
    token,
    body,
  });
  useIncidentStore.getState().selectMarker(marker.id);
  useIncidentStore.getState().requestFocus({
    kind: 'marker',
    id: marker.id,
    latitude: Number(body.latitude),
    longitude: Number(body.longitude),
  });
  return marker;
}

export async function updateMarker(markerId: string, body: Record<string, unknown>): Promise<unknown> {
  const { incidentId, token } = requireToken();
  return apiFetch(`/api/incidents/${encodeURIComponent(incidentId)}/markers/${encodeURIComponent(markerId)}`, {
    method: 'PATCH',
    token,
    body,
  });
}

export async function endIncident(): Promise<void> {
  const { incidentId, token } = requireToken();
  await apiFetch(`/api/incidents/${encodeURIComponent(incidentId)}/end`, { method: 'POST', token, body: {} });
  await handleEnded(incidentId, token);
}

/** Pull the viewer's state and timeline over REST, e.g. after an action taken while the socket was down. */
export async function syncStateFromServer(): Promise<void> {
  const session = useIncidentStore.getState().session;
  if (!session) return;
  try {
    const state = await apiFetch<IncidentState>(`/api/incidents/${encodeURIComponent(session.incidentId)}`, {
      token: session.token,
    });
    useIncidentStore.getState().applyState(state);
    await loadHistory();
  } catch {
    // The socket's own retry loop will catch up when the server returns.
  }
}

export async function leaveIncident(): Promise<void> {
  const session = useIncidentStore.getState().session;
  if (session) {
    try {
      await apiFetch(`/api/incidents/${encodeURIComponent(session.incidentId)}/leave`, {
        method: 'POST',
        token: session.token,
        body: {},
      });
    } catch {
      // Leaving locally still works if the server is unreachable.
    }
  }
  clearIncidentSession();
}

export function recentEvents(): IncidentEvent[] {
  return useIncidentStore.getState().events;
}
