import { create } from 'zustand';
import type { IncidentEvent, IncidentState } from '@cockpit/protocol';

export type IncidentConnection =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'ended';

export interface StoredSession {
  incidentId: string;
  token: string;
  participantId: string;
  name: string;
  role: string;
}

export interface FocusRequest {
  seq: number;
  kind: 'marker' | 'participant' | 'drone' | 'incident' | 'point';
  id?: string;
  latitude?: number;
  longitude?: number;
}

export type PlaceMode =
  | { kind: 'new' }
  | { kind: 'move'; markerId: string }
  | { kind: 'incident' }
  | { kind: 'me' };

export interface PendingPoint {
  latitude: number;
  longitude: number;
}

export interface LastSentMessage {
  incidentId: string;
  payload: Record<string, unknown>;
  clientMessageId: string;
}

const SESSION_KEY = 'lir.session.v1';

export function readStoredSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (!parsed.incidentId || !parsed.token || !parsed.participantId) return null;
    return {
      incidentId: parsed.incidentId,
      token: parsed.token,
      participantId: parsed.participantId,
      name: parsed.name ?? '',
      role: parsed.role ?? '',
    };
  } catch {
    return null;
  }
}

export function writeStoredSession(session: StoredSession | null): void {
  try {
    if (!session) localStorage.removeItem(SESSION_KEY);
    else localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage can be disabled; the session still lives in memory for this tab.
  }
}

export interface IncidentStoreState {
  session: StoredSession | null;
  state: IncidentState | null;
  events: IncidentEvent[];
  connection: IncidentConnection;
  error: string | null;
  historyLoading: boolean;
  /** Server clock minus local clock; keeps participant ages honest if clocks differ. */
  clockOffset: number;
  now: number;
  placeMode: PlaceMode | null;
  pendingPoint: PendingPoint | null;
  focus: FocusRequest | null;
  selectedMarkerId: string | null;
  dismissedUrgent: string[];
  lastSent: LastSentMessage | null;
  connectedAt: number | null;

  setSession: (session: StoredSession | null) => void;
  setError: (error: string | null) => void;
  applyState: (state: IncidentState) => void;
  setConnection: (connection: IncidentConnection) => void;
  setEvents: (events: IncidentEvent[]) => void;
  setHistoryLoading: (loading: boolean) => void;
  setPlaceMode: (mode: PlaceMode | null) => void;
  setPendingPoint: (point: PendingPoint | null) => void;
  cancelPlacement: () => void;
  requestFocus: (focus: Omit<FocusRequest, 'seq'>) => void;
  selectMarker: (id: string | null) => void;
  dismissUrgent: (id: string) => void;
  setLastSent: (message: LastSentMessage | null) => void;
  markSocketConnected: () => void;
  tick: () => void;
}

const initialSession = typeof window !== 'undefined' ? readStoredSession() : null;

export const useIncidentStore = create<IncidentStoreState>((set, get) => ({
  session: initialSession,
  state: null,
  events: [],
  connection: 'idle',
  error: null,
  historyLoading: false,
  clockOffset: 0,
  now: Date.now(),
  placeMode: null,
  pendingPoint: null,
  focus: null,
  selectedMarkerId: null,
  dismissedUrgent: [],
  lastSent: null,
  connectedAt: null,

  setSession: (session) => {
    writeStoredSession(session);
    set({ session, error: null });
  },

  setError: (error) => set({ error }),

  applyState: (state) => {
    const offset = state.serverTime ? state.serverTime - Date.now() : get().clockOffset;
    const existing = get().session;
    const session: StoredSession = {
      incidentId: state.id,
      token: existing?.token ?? '',
      participantId: state.viewerId,
      name: state.participants.find((p) => p.id === state.viewerId)?.name ?? existing?.name ?? '',
      role: state.participants.find((p) => p.id === state.viewerId)?.role ?? existing?.role ?? '',
    };
    writeStoredSession(session);
    set({
      state,
      session,
      clockOffset: offset,
      now: state.serverTime || Date.now(),
      connection: state.status === 'closed' ? 'ended' : get().connection === 'ended' ? 'connected' : get().connection,
    });
  },

  setConnection: (connection) => set({ connection }),
  setEvents: (events) => set({ events, historyLoading: false }),
  setHistoryLoading: (historyLoading) => set({ historyLoading }),

  setPlaceMode: (placeMode) => set({ placeMode, pendingPoint: placeMode ? get().pendingPoint : null }),
  setPendingPoint: (pendingPoint) => set({ pendingPoint }),

  cancelPlacement: () => set({ placeMode: null, pendingPoint: null }),

  requestFocus: (focus) => {
    const seq = (get().focus?.seq ?? 0) + 1;
    set({ focus: { ...focus, seq } });
  },

  selectMarker: (selectedMarkerId) => set({ selectedMarkerId }),
  dismissUrgent: (id) => set({ dismissedUrgent: [...get().dismissedUrgent, id] }),
  setLastSent: (lastSent) => set({ lastSent }),
  markSocketConnected: () => {
    if (get().connection !== 'connected') set({ connection: 'connected' });
    set({ connectedAt: Date.now() });
  },
  tick: () => set({ now: Date.now() + get().clockOffset }),
}));

if (typeof window !== 'undefined') {
  setInterval(() => useIncidentStore.getState().tick(), 500);
}
