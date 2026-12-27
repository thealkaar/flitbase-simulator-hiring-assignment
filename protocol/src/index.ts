export const ORG_ID = 'flytbase';

export type FlightStatus = 'standby' | 'taking_off' | 'in_flight' | 'landing';

export type DroneAttribute =
  | 'heartbeat'
  | 'global_position'
  | 'attitude'
  | 'battery'
  | 'flight_status'
  | 'alerts'
  | 'video'
  | 'camera'
  | 'payload';

export type DockAttribute = 'heartbeat' | 'dock';

export type TelemetryAttribute = DroneAttribute | DockAttribute;

export const DRONE_ATTRIBUTES: DroneAttribute[] = [
  'heartbeat',
  'global_position',
  'attitude',
  'battery',
  'flight_status',
  'alerts',
  'video',
  'camera',
  'payload',
];

export const DOCK_ATTRIBUTES: DockAttribute[] = ['heartbeat', 'dock'];

export function topic(orgId: string, deviceId: string, attribute: TelemetryAttribute): string {
  return `${orgId}/${deviceId}/telemetry/${attribute}`;
}

export interface ParsedTopic {
  orgId: string;
  deviceId: string;
  attribute: TelemetryAttribute;
}

export function parseTopic(t: string): ParsedTopic | null {
  const parts = t.split('/');
  if (parts.length !== 4 || parts[2] !== 'telemetry') return null;
  return { orgId: parts[0], deviceId: parts[1], attribute: parts[3] as TelemetryAttribute };
}

export interface HeartbeatPayload {
  connected: boolean;
  system_time: number;
  device_heartbeat_timestamp: number;
}

export interface GlobalPositionPayload {
  position: {
    latitude: number;
    longitude: number;
    height: number;
    elevation: number;
    gps_satellites: number;
  };
  speed: { horizontal: number; vertical: number };
  home_position: { latitude: number; longitude: number; distance: number };
  timestamp: number;
}

export interface AttitudePayload {
  roll: number;
  pitch: number;
  yaw: number;
}

export interface BatteryPayload {
  percent: number;
  voltage: number;
  temperature: number;
  remaining_flight_time: number;
}

export interface FlightStatusPayload {
  flight_status: FlightStatus;
  mode: 'auto' | 'manual';
  in_air: boolean;
  armed: boolean;
}

export interface AlertPayload {
  level: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  timestamp: number;
}

export interface VideoPayload {
  enabled: boolean;
  url: string | null;
}

/** Where the camera is pointing, reported by the drone simulator. */
export interface CameraPayload {
  heading: number;
  tilt: number;
  fov: number;
  target: { latitude: number; longitude: number; distance: number } | null;
  timestamp: number;
}

export type DynamicFieldValue = string | number | boolean | null;

/** Open-ended telemetry: a drone may report any fields it likes here. */
export interface PayloadTelemetry {
  fields: Record<string, DynamicFieldValue>;
  timestamp: number;
}

export interface TelemetrySchemaRequest {
  fields: Record<string, DynamicFieldValue>;
}

export type DockStatus = 'closed' | 'opening' | 'open' | 'closing';

export interface DockPayload {
  status: DockStatus;
  dock_location: { latitude: number; longitude: number; altitude: number };
  weather: {
    temperature: number;
    humidity: number;
    rainfall: number;
    wind: { speed: number; direction: number };
  };
}

export type CommandType = 'takeoff' | 'land';

export interface Command {
  deviceId: string;
  type: CommandType;
}

export interface CommandAck {
  ok: boolean;
  error?: string;
}

export interface SimControl {
  action: 'start' | 'stop' | 'reset';
  speed?: number;
}

export interface VideoControl {
  action: 'start' | 'stop';
  deviceId?: string;
}

export interface DeviceInfo {
  id: string;
  type: 'drone' | 'dock';
  name: string;
  dockId?: string;
  droneId?: string;
}

export interface DroneSnapshot {
  id: string;
  status: FlightStatus;
  latitude: number;
  longitude: number;
  height: number;
  heading: number;
  battery: number;
}

export interface SimSnapshot {
  running: boolean;
  speed: number;
  tick: number;
  drones: Record<string, DroneSnapshot>;
}

export const DEVICES_TOPIC = 'devices';

export interface AddDroneRequest {
  name?: string;
  latitude?: number;
  longitude?: number;
}

export interface PublishMessage {
  topic: string;
  payload: unknown;
}

export const CLIENT_EVENTS = {
  SUBSCRIBE: 'Subscribe',
  UNSUBSCRIBE: 'Unsubscribe',
  COMMAND: 'command',
} as const;

export const SIM_EVENTS = {
  PUBLISH: 'publish',
} as const;

export type FaultKind =
  | 'socket-kick'
  | 'socket-refuse'
  | 'socket-delay'
  | 'socket-drop'
  | 'sim-offline'
  | 'video-freeze'
  | 'video-stutter'
  | 'video-degrade'
  | 'video-flicker';

export const FAULT_KINDS: FaultKind[] = [
  'socket-kick',
  'socket-refuse',
  'socket-delay',
  'socket-drop',
  'sim-offline',
  'video-freeze',
  'video-stutter',
  'video-degrade',
  'video-flicker',
];

export interface FaultRequest {
  kind: FaultKind;
  /** Video faults only: one drone, or every drone when omitted. */
  deviceId?: string;
  /** How long the fault stays active. Omitted = until cleared (kick is instantaneous). */
  seconds?: number;
  /** socket-delay: milliseconds; socket-drop: percent 0..100; video-flicker: restart period in seconds. */
  value?: number;
}

export interface ActiveFault {
  kind: FaultKind;
  deviceId?: string;
  /** Epoch ms when it clears itself, or null when it stays until cleared. */
  until: number | null;
  value?: number;
}

/* ------------------------------------------------------------------ */
/* Live Incident Response                                              */
/* ------------------------------------------------------------------ */

/** Freshness thresholds, shared so every surface agrees. */
export const FRESHNESS_LIVE_MS = 3500;
export const FRESHNESS_STALE_MS = 8000;

export type FreshnessState = 'live' | 'delayed' | 'stale' | 'disconnected' | 'unavailable';

export type IncidentStatus = 'open' | 'closed';
export type ParticipantStatus = 'connected' | 'disconnected';
export type MessagePriority = 'normal' | 'urgent';

export interface IncidentLocation {
  latitude: number;
  longitude: number;
  label: string;
  updatedAt: number;
}

export interface IncidentParticipant {
  id: string;
  name: string;
  role: string;
  color: string;
  status: ParticipantStatus;
  latitude?: number;
  longitude?: number;
  locationUpdatedAt?: number;
  joinedAt: number;
  leftAt?: number;
  lastSeenAt?: number;
  connectedAt?: number;
}

export type MarkerType = 'point' | 'area';

export interface IncidentMarker {
  id: string;
  type: MarkerType;
  label: string;
  notes?: string;
  latitude: number;
  longitude: number;
  radius: number;
  color: string;
  authorId: string;
  authorName: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
}

export interface IncidentAttachment {
  id: string;
  mime: string;
  name?: string;
  dataUrl: string;
  createdAt: number;
}

export interface IncidentTarget {
  latitude?: number;
  longitude?: number;
  label?: string;
  deviceId?: string;
  markerId?: string;
}

export type MessageKind = 'message' | 'request';

export interface IncidentMessage {
  id: string;
  kind: MessageKind;
  authorId: string;
  authorName: string;
  authorRole: string;
  text: string;
  priority: MessagePriority;
  /** null = everyone in the incident; otherwise explicit participant ids. */
  recipientIds: string[] | null;
  markerId?: string;
  target?: IncidentTarget;
  attachment?: IncidentAttachment;
  status?: 'open' | 'done';
  handledBy?: string;
  handledAt?: number;
  timestamp: number;
  deliveredTo: string[];
  clientMessageId?: string;
}

export type IncidentEventType =
  | 'incident.started'
  | 'incident.location.updated'
  | 'incident.ended'
  | 'participant.joined'
  | 'participant.left'
  | 'participant.connected'
  | 'participant.disconnected'
  | 'participant.location'
  | 'marker.created'
  | 'marker.updated'
  | 'message.sent'
  | 'message.delivered'
  | 'request.updated'
  | 'simulator.event';

export interface IncidentEvent {
  id: string;
  seq: number;
  type: IncidentEventType;
  timestamp: number;
  actorId?: string;
  actorName?: string;
  payload: unknown;
}

/** Viewer-scoped incident picture. Never contains other people's DMs or secrets. */
export interface IncidentState {
  id: string;
  name: string;
  status: IncidentStatus;
  ownerId: string;
  ownerName: string;
  /** Present only for the owner. */
  accessCode?: string;
  startedAt: number;
  endedAt?: number;
  updatedAt: number;
  revision: number;
  location?: IncidentLocation;
  participants: IncidentParticipant[];
  markers: IncidentMarker[];
  messages: IncidentMessage[];
  viewerId: string;
  eventCount: number;
  serverTime: number;
}

export interface IncidentHistory {
  state: IncidentState;
  events: IncidentEvent[];
  generatedAt: number;
}

export interface IncidentSessionResponse {
  token: string;
  participant: IncidentParticipant;
  state: IncidentState;
}

export interface StartIncidentRequest {
  name?: string;
  ownerName?: string;
  role?: string;
  latitude?: number;
  longitude?: number;
  locationLabel?: string;
}

export interface JoinIncidentRequest {
  accessCode?: string;
  name?: string;
  role?: string;
}

/** Product defects that can be switched on for mutation testing. */
export const PRODUCT_BUGS = [
  'duplicate-join',
  'stale-marker',
  'video-wrong-stream',
  'frozen-video-live',
  'stale-telemetry-live',
  'dropped-broadcast',
  'reconnect-duplicate',
  'dm-leak',
  'audit-misattribution',
] as const;

export type ProductBug = (typeof PRODUCT_BUGS)[number];
