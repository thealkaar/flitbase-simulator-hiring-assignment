import { create } from 'zustand';
import type {
  AlertPayload,
  AttitudePayload,
  BatteryPayload,
  CameraPayload,
  DeviceInfo,
  DockPayload,
  FlightStatusPayload,
  GlobalPositionPayload,
  HeartbeatPayload,
  PayloadTelemetry,
  TelemetryAttribute,
  VideoPayload,
} from '@cockpit/protocol';

export interface DeviceData {
  heartbeat?: HeartbeatPayload;
  global_position?: GlobalPositionPayload;
  attitude?: AttitudePayload;
  battery?: BatteryPayload;
  flight_status?: FlightStatusPayload;
  video?: VideoPayload;
  dock?: DockPayload;
  camera?: CameraPayload;
  payload?: PayloadTelemetry;
  /** Any attribute the protocol does not know about is still kept and rendered generically. */
  [attribute: string]: unknown;
}

export interface RigAlert extends AlertPayload {
  id: string;
  deviceId: string;
}

export type TrackPoint = [lon: number, lat: number, asl: number];

const MAX_ALERTS = 20;
const MAX_TRACK = 2000;

let alertSeq = 0;

/** Payload timestamps are in server/simulator time; fall back to receive time when absent. */
function eventTimeOf(payload: unknown, receivedAt: number): number {
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    for (const key of ['timestamp', 'device_heartbeat_timestamp', 'system_time']) {
      const value = record[key];
      if (typeof value === 'number' && Number.isFinite(value) && value > 1_000_000_000_000) return value;
    }
  }
  return receivedAt;
}

export interface TelemetryState {
  devices: DeviceInfo[];
  selectedDeviceId: string | null;
  data: Record<string, DeviceData>;
  /** Client receive time (ms) per device attribute. */
  receivedAt: Record<string, Record<string, number>>;
  /** Source event time (ms) per device attribute: payload timestamp when present, else receive time. */
  eventTime: Record<string, Record<string, number>>;
  track: Record<string, TrackPoint[]>;
  alerts: RigAlert[];
  /** Bumped by panTo(); the map flies to the device when it sees a new seq. */
  panRequest: { deviceId: string; seq: number } | null;
  setDevices: (devices: DeviceInfo[]) => void;
  select: (deviceId: string) => void;
  panTo: (deviceId: string) => void;
  applyPayload: (deviceId: string, attribute: TelemetryAttribute, payload: unknown) => void;
  pushAlert: (deviceId: string, alert: AlertPayload) => void;
  dismissAlert: (id: string) => void;
  reset: () => void;
}

export const useTelemetryStore = create<TelemetryState>((set, get) => ({
  devices: [],
  selectedDeviceId: null,
  panRequest: null,
  data: {},
  receivedAt: {},
  eventTime: {},
  track: {},
  alerts: [],

  setDevices(devices) {
    const { selectedDeviceId: current, data, track } = get();
    const ids = new Set(devices.map((d) => d.id));
    const stillThere = current !== null && ids.has(current);
    const firstDrone = devices.find((d) => d.type === 'drone')?.id ?? devices[0]?.id ?? null;
    const prune = <T,>(rec: Record<string, T>): Record<string, T> =>
      Object.fromEntries(Object.entries(rec).filter(([id]) => ids.has(id)));
    set({ devices, selectedDeviceId: stillThere ? current : firstDrone, data: prune(data), track: prune(track) });
  },

  select(deviceId) {
    set({ selectedDeviceId: deviceId });
  },

  panTo(deviceId) {
    set({ panRequest: { deviceId, seq: (get().panRequest?.seq ?? 0) + 1 } });
  },

  applyPayload(deviceId, attribute, payload) {
    if (attribute === 'alerts') {
      get().pushAlert(deviceId, payload as AlertPayload);
      return;
    }
    const receivedAt = Date.now();
    const eventTime = eventTimeOf(payload, receivedAt);
    set((s) => {
      const next: DeviceData = { ...(s.data[deviceId] ?? {}), [attribute]: payload };
      const patch: Partial<TelemetryState> = {
        data: { ...s.data, [deviceId]: next },
        receivedAt: { ...s.receivedAt, [deviceId]: { ...(s.receivedAt[deviceId] ?? {}), [attribute]: receivedAt } },
        eventTime: { ...s.eventTime, [deviceId]: { ...(s.eventTime[deviceId] ?? {}), [attribute]: eventTime } },
      };
      if (attribute === 'global_position') {
        const p = (payload as GlobalPositionPayload).position;
        const prev = s.track[deviceId] ?? [];
        const appended = [...prev, [p.longitude, p.latitude, p.elevation] as TrackPoint];
        patch.track = { ...s.track, [deviceId]: appended.length > MAX_TRACK ? appended.slice(-MAX_TRACK) : appended };
      }
      return patch;
    });
  },

  pushAlert(deviceId, alert) {
    set((s) => {
      const entry: RigAlert = { ...alert, deviceId, id: `a-${++alertSeq}` };
      const alerts = [...s.alerts, entry];
      return { alerts: alerts.length > MAX_ALERTS ? alerts.slice(-MAX_ALERTS) : alerts };
    });
  },

  dismissAlert(id) {
    set((s) => ({ alerts: s.alerts.filter((a) => a.id !== id) }));
  },

  reset() {
    set({ devices: [], selectedDeviceId: null, data: {}, receivedAt: {}, eventTime: {}, track: {}, alerts: [], panRequest: null });
  },
}));

