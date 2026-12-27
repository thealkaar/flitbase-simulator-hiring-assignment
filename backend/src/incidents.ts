import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PRODUCT_BUGS } from '@cockpit/protocol';
import type {
  DynamicFieldValue,
  IncidentAttachment,
  IncidentEvent,
  IncidentEventType,
  IncidentHistory,
  IncidentMarker,
  IncidentMessage,
  IncidentParticipant,
  IncidentState,
  IncidentTarget,
  MarkerType,
  MessageKind,
  MessagePriority,
  ProductBug,
  StartIncidentRequest,
} from '@cockpit/protocol';

export interface InternalEvent extends IncidentEvent {
  /** null = everyone in the incident; otherwise only these participant ids may read it. */
  audience: string[] | null;
}

export interface InternalMessage extends IncidentMessage {
  clientMessageId?: string;
}

export interface InternalIncident {
  id: string;
  accessCode: string;
  name: string;
  status: 'open' | 'closed';
  ownerId: string;
  ownerName: string;
  startedAt: number;
  endedAt?: number;
  updatedAt: number;
  revision: number;
  location?: { latitude: number; longitude: number; label: string; updatedAt: number };
  participants: IncidentParticipant[];
  markers: IncidentMarker[];
  messages: InternalMessage[];
  events: InternalEvent[];
  tokenHashes: Record<string, string>;
  nextSeq: number;
  lastEventTs: number;
  locationEvents: Record<string, { latitude: number; longitude: number; at: number }>;
}

export interface Handle {
  incident: InternalIncident;
  participant: IncidentParticipant;
}

type StoredIncident = Omit<InternalIncident, 'participants'> & {
  participants: IncidentParticipant[];
};

const COLORS = ['#6d8ad3', '#1eae6d', '#f16722', '#fdb022', '#b388ff', '#4dd0e1', '#ff7aa2', '#aed581'];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_HOME = { latitude: 18.5613, longitude: 73.6944 };
const MAX_ATTACHMENT_CHARS = 2_000_000;

function httpError(message: string, status: number): Error & { status: number } {
  const error = new Error(message) as Error & { status: number };
  error.status = status;
  return error;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function newToken(): string {
  return randomBytes(24).toString('base64url');
}

function newAccessCode(): string {
  const bytes = randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

function cleanString(value: unknown, max = 120): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function distanceApproxM(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const dLat = (b.latitude - a.latitude) * 111_320;
  const dLon = (b.longitude - a.longitude) * 111_320 * Math.cos(((a.latitude + b.latitude) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLon);
}

function validCoord(latitude: unknown, longitude: unknown): boolean {
  return (
    typeof latitude === 'number' &&
    typeof longitude === 'number' &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180
  );
}

export class IncidentStore {
  private incidents = new Map<string, InternalIncident>();
  private bugs = new Set<string>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly dataFile?: string;
  now: () => number = () => Date.now();

  constructor(dataFile?: string) {
    this.dataFile = dataFile;
    if (dataFile) this.load();
  }

  /* ----------------------------- bug switches ----------------------------- */

  getBugs(): string[] {
    return [...this.bugs];
  }

  hasBug(name: ProductBug | string): boolean {
    return this.bugs.has(name);
  }

  setBug(name: string, enabled: boolean): void {
    if (enabled) this.bugs.add(name);
    else this.bugs.delete(name);
  }

  clearBugs(): void {
    this.bugs.clear();
  }

  allBugNames(): readonly string[] {
    return PRODUCT_BUGS;
  }

  /* ------------------------------ persistence ----------------------------- */

  flush(): void {
    if (!this.dataFile) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      mkdirSync(dirname(this.dataFile), { recursive: true });
      const payload = JSON.stringify({ version: 1, incidents: [...this.incidents.values()] }, null, 2);
      const tmp = `${this.dataFile}.tmp`;
      writeFileSync(tmp, payload, 'utf8');
      renameSync(tmp, this.dataFile);
    } catch (error) {
      console.warn('[incidents] failed to persist:', (error as Error).message);
    }
  }

  private scheduleSave(): void {
    if (!this.dataFile || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 120);
    this.saveTimer.unref?.();
  }

  private load(): void {
    if (!this.dataFile || !existsSync(this.dataFile)) return;
    try {
      const raw = JSON.parse(readFileSync(this.dataFile, 'utf8')) as { incidents?: StoredIncident[] };
      for (const inc of raw.incidents ?? []) {
        if (!inc?.id) continue;
        inc.participants = (inc.participants ?? []).map((p) => ({
          ...p,
          status: 'disconnected',
          connectedAt: undefined,
        }));
        inc.tokenHashes ??= {};
        inc.locationEvents ??= {};
        inc.nextSeq ??= inc.events?.length ?? 0;
        inc.lastEventTs ??= inc.events?.at(-1)?.timestamp ?? inc.startedAt;
        inc.revision ??= 0;
        inc.updatedAt ??= inc.startedAt;
        this.incidents.set(inc.id, inc as InternalIncident);
      }
    } catch (error) {
      console.warn('[incidents] failed to load persisted data:', (error as Error).message);
    }
  }

  /* ------------------------------- lifecycle ------------------------------ */

  start(req: StartIncidentRequest): { incident: InternalIncident; participant: IncidentParticipant; token: string } {
    const now = this.now();
    const name = cleanString(req.name, 80) || 'Untitled incident';
    const ownerName = cleanString(req.ownerName, 60) || 'Incident commander';
    const ownerRole = cleanString(req.role, 40) || 'Incident commander';
    const location =
      validCoord(req.latitude, req.longitude)
        ? { latitude: req.latitude as number, longitude: req.longitude as number }
        : DEFAULT_HOME;
    const id = `inc-${randomBytes(6).toString('hex')}`;
    const ownerId = `p-${randomBytes(5).toString('hex')}`;
    const token = newToken();
    const owner: IncidentParticipant = {
      id: ownerId,
      name: ownerName,
      role: ownerRole,
      color: COLORS[0],
      status: 'connected',
      joinedAt: now,
      lastSeenAt: now,
      connectedAt: now,
    };
    const incident: InternalIncident = {
      id,
      accessCode: newAccessCode(),
      name,
      status: 'open',
      ownerId,
      ownerName,
      startedAt: now,
      updatedAt: now,
      revision: 0,
      location: {
        latitude: location.latitude,
        longitude: location.longitude,
        label: cleanString(req.locationLabel, 80) || 'Incident site',
        updatedAt: now,
      },
      participants: [owner],
      markers: [],
      messages: [],
      events: [],
      tokenHashes: { [ownerId]: hashToken(token) },
      nextSeq: 0,
      lastEventTs: now,
      locationEvents: {},
    };
    this.addEvent(incident, 'incident.started', ownerId, ownerName, {
      name,
      latitude: location.latitude,
      longitude: location.longitude,
      label: incident.location?.label,
    });
    incident.revision++;
    this.incidents.set(id, incident);
    this.persist();
    return { incident, participant: owner, token };
  }

  join(
    id: string,
    accessCode: string,
    name: string,
    role?: string,
  ): { incident: InternalIncident; participant: IncidentParticipant; token: string } {
    const incident = this.requireIncident(id);
    this.requireOpen(incident);
    if (cleanString(accessCode, 40).toUpperCase() !== incident.accessCode) {
      throw httpError('invalid incident access code', 403);
    }
    const cleanName = cleanString(name, 60);
    if (!cleanName) throw httpError('participant name is required', 400);
    const cleanRole = cleanString(role, 40) || 'Responder';
    const existing = incident.participants.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());
    const token = newToken();
    if (existing && !this.hasBug('duplicate-join')) {
      const wasDisconnected = existing.status === 'disconnected';
      existing.status = 'connected';
      existing.leftAt = undefined;
      existing.lastSeenAt = this.now();
      existing.connectedAt = this.now();
      incident.tokenHashes[existing.id] = hashToken(token);
      this.addEvent(incident, 'participant.joined', existing.id, existing.name, {
        name: existing.name,
        role: existing.role,
        alreadyPresent: !wasDisconnected,
      });
      incident.updatedAt = this.now();
      incident.revision++;
      this.persist();
      return { incident, participant: existing, token };
    }
    const participant: IncidentParticipant = {
      id: `p-${randomBytes(5).toString('hex')}`,
      name: cleanName,
      role: cleanRole,
      color: COLORS[incident.participants.length % COLORS.length],
      status: 'connected',
      joinedAt: this.now(),
      lastSeenAt: this.now(),
      connectedAt: this.now(),
    };
    incident.participants.push(participant);
    incident.tokenHashes[participant.id] = hashToken(token);
    this.addEvent(incident, 'participant.joined', participant.id, participant.name, {
      name: participant.name,
      role: participant.role,
    });
    incident.updatedAt = this.now();
    incident.revision++;
    this.persist();
    return { incident, participant, token };
  }

  leave(id: string, token: string | undefined): IncidentParticipant {
    const { incident, participant } = this.authenticate(id, token);
    this.requireOpen(incident);
    if (participant.status !== 'disconnected') {
      participant.status = 'disconnected';
      participant.leftAt = this.now();
      participant.lastSeenAt = this.now();
      this.addEvent(incident, 'participant.left', participant.id, participant.name, { name: participant.name });
      this.touch(incident);
    }
    return participant;
  }

  end(id: string, token: string | undefined): InternalIncident {
    const { incident, participant } = this.authenticate(id, token);
    if (incident.ownerId !== participant.id) throw httpError('only the incident owner can end it', 403);
    if (incident.status === 'closed') return incident;
    const now = this.now();
    incident.status = 'closed';
    incident.endedAt = now;
    this.addEvent(incident, 'incident.ended', participant.id, participant.name, {
      durationMs: now - incident.startedAt,
    });
    this.touch(incident);
    return incident;
  }

  updateIncidentLocation(id: string, token: string | undefined, body: { latitude?: unknown; longitude?: unknown; label?: unknown }): InternalIncident {
    const { incident, participant } = this.authenticate(id, token);
    this.requireOpen(incident);
    if (incident.ownerId !== participant.id) throw httpError('only the incident owner can move the incident location', 403);
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    if (!validCoord(latitude, longitude)) throw httpError('valid latitude and longitude are required', 400);
    const label = cleanString(body.label, 80) || incident.location?.label || 'Incident site';
    incident.location = { latitude, longitude, label, updatedAt: this.now() };
    this.addEvent(incident, 'incident.location.updated', participant.id, participant.name, {
      latitude,
      longitude,
      label,
    });
    this.touch(incident);
    return incident;
  }

  /* -------------------------------- presence ------------------------------ */

  markConnected(id: string, participantId: string): boolean {
    const incident = this.incidents.get(id);
    if (!incident || incident.status === 'closed') return false;
    const participant = incident.participants.find((p) => p.id === participantId);
    if (!participant) return false;
    const wasDisconnected = participant.status === 'disconnected';
    participant.status = 'connected';
    participant.lastSeenAt = this.now();
    participant.connectedAt = this.now();
    if (wasDisconnected) {
      participant.leftAt = undefined;
      this.addEvent(incident, 'participant.connected', participantId, participant.name, { name: participant.name });
      this.touch(incident);
      return true;
    }
    return false;
  }

  markDisconnected(id: string, participantId: string): boolean {
    const incident = this.incidents.get(id);
    if (!incident || incident.status === 'closed') return false;
    const participant = incident.participants.find((p) => p.id === participantId);
    if (!participant) return false;
    if (participant.status !== 'disconnected') {
      participant.status = 'disconnected';
      participant.lastSeenAt = this.now();
      this.addEvent(incident, 'participant.disconnected', participantId, participant.name, { name: participant.name });
      this.touch(incident);
      return true;
    }
    return false;
  }

  /* -------------------------------- location ------------------------------ */

  updateLocation(id: string, token: string | undefined, latitude: number, longitude: number): IncidentParticipant {
    const { incident, participant } = this.authenticate(id, token);
    this.requireOpen(incident);
    if (!validCoord(latitude, longitude)) throw httpError('valid latitude and longitude are required', 400);
    const now = this.now();
    participant.latitude = latitude;
    participant.longitude = longitude;
    participant.locationUpdatedAt = now;
    participant.lastSeenAt = now;
    const last = incident.locationEvents[participant.id];
    const moved = last ? distanceApproxM(last, { latitude, longitude }) > 12 : true;
    if (!last || moved || now - last.at > 10_000) {
      incident.locationEvents[participant.id] = { latitude, longitude, at: now };
      this.addEvent(incident, 'participant.location', participant.id, participant.name, {
        name: participant.name,
        latitude,
        longitude,
      });
    }
    this.touch(incident);
    return participant;
  }

  /* --------------------------------- markers ------------------------------ */

  addMarker(id: string, token: string | undefined, body: Record<string, unknown>): IncidentMarker {
    const { incident, participant } = this.authenticate(id, token);
    this.requireOpen(incident);
    const label = cleanString(body.label, 80);
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    if (!label || !validCoord(latitude, longitude)) {
      throw httpError('marker label and coordinates are required', 400);
    }
    const type: MarkerType = body.type === 'area' ? 'area' : 'point';
    const radius = type === 'area' ? Math.min(5000, Math.max(5, Number(body.radius) || 120)) : 0;
    const color = this.pickColor(body.color, participant.color);
    const now = this.now();
    const marker: IncidentMarker = {
      id: `m-${randomBytes(5).toString('hex')}`,
      type,
      label,
      notes: cleanString(body.notes, 300) || undefined,
      latitude,
      longitude,
      radius,
      color,
      authorId: participant.id,
      authorName: participant.name,
      createdAt: now,
      updatedAt: now,
      revision: 1,
    };
    incident.markers.push(marker);
    this.addEvent(incident, 'marker.created', participant.id, participant.name, { marker });
    this.touch(incident);
    return marker;
  }

  updateMarker(id: string, token: string | undefined, markerId: string, body: Record<string, unknown>): IncidentMarker {
    const { incident, participant } = this.authenticate(id, token);
    this.requireOpen(incident);
    const marker = incident.markers.find((m) => m.id === markerId);
    if (!marker) throw httpError('marker not found', 404);
    if (typeof body.label === 'string') {
      const label = cleanString(body.label, 80);
      if (!label) throw httpError('marker label cannot be empty', 400);
      marker.label = label;
    }
    if (typeof body.notes === 'string') marker.notes = cleanString(body.notes, 300) || undefined;
    const wantsMove = body.latitude !== undefined || body.longitude !== undefined;
    if (wantsMove) {
      const latitude = Number(body.latitude ?? marker.latitude);
      const longitude = Number(body.longitude ?? marker.longitude);
      if (!validCoord(latitude, longitude)) throw httpError('valid latitude and longitude are required', 400);
      // Stale-marker mutation: acknowledges the move but keeps the old position.
      if (!this.hasBug('stale-marker')) {
        marker.latitude = latitude;
        marker.longitude = longitude;
      }
    }
    if (body.type === 'area' || body.type === 'point') marker.type = body.type;
    if (body.radius !== undefined) {
      const radius = Number(body.radius);
      if (!Number.isFinite(radius)) throw httpError('radius must be a number', 400);
      marker.radius = Math.min(5000, Math.max(5, radius));
    }
    if (typeof body.color === 'string') marker.color = this.pickColor(body.color, marker.color);
    if (marker.type === 'point') marker.radius = 0;
    marker.updatedAt = this.now();
    marker.revision++;
    this.addEvent(incident, 'marker.updated', participant.id, participant.name, {
      markerId: marker.id,
      label: marker.label,
      latitude: marker.latitude,
      longitude: marker.longitude,
      radius: marker.radius,
      type: marker.type,
      revision: marker.revision,
    });
    this.touch(incident);
    return marker;
  }

  /* -------------------------------- messages ------------------------------ */

  addMessage(id: string, token: string | undefined, body: Record<string, unknown>): IncidentMessage {
    const { incident, participant } = this.authenticate(id, token);
    this.requireOpen(incident);
    const clientMessageId = body.clientMessageId === undefined ? undefined : cleanString(body.clientMessageId, 80);
    if (clientMessageId) {
      const existing = incident.messages.find(
        (m) => m.clientMessageId === clientMessageId && m.authorId === participant.id,
      );
      // Reconnect-duplicate mutation: retries are not idempotent and create a second message.
      if (existing && !this.hasBug('reconnect-duplicate')) return existing;
    }
    const text = cleanString(body.text, 1000);
    const attachment = this.parseAttachment(body.attachment);
    if (!text && !attachment) throw httpError('message text or an attachment is required', 400);

    const kind: MessageKind = body.kind === 'request' ? 'request' : 'message';
    const priority: MessagePriority = body.priority === 'urgent' ? 'urgent' : 'normal';
    let recipientIds: string[] | null = null;
    if (Array.isArray(body.recipientIds)) {
      const valid = [...new Set(body.recipientIds.map(String))].filter(
        (rid) => rid !== participant.id && incident.participants.some((p) => p.id === rid),
      );
      if (body.recipientIds.length > 0 && valid.length === 0) throw httpError('no valid message recipients', 400);
      if (valid.length > 0) recipientIds = valid;
    }
    const markerId =
      typeof body.markerId === 'string' && incident.markers.some((m) => m.id === body.markerId) ? body.markerId : undefined;
    const target = this.parseTarget(body.target, markerId);
    const now = this.now();
    const message: InternalMessage = {
      id: `msg-${randomBytes(6).toString('hex')}`,
      kind,
      authorId: participant.id,
      authorName: participant.name,
      authorRole: participant.role,
      text,
      priority,
      recipientIds,
      markerId,
      target,
      attachment,
      status: kind === 'request' ? 'open' : undefined,
      timestamp: now,
      deliveredTo: [],
      clientMessageId,
    };
    incident.messages.push(message);
    const audience = recipientIds ? [...new Set([participant.id, ...recipientIds])] : null;
    // Audit-misattribution mutation: the event is attributed to the incident owner.
    const misattribute = this.hasBug('audit-misattribution');
    const eventActorId = misattribute ? incident.ownerId : participant.id;
    const eventActorName = misattribute ? incident.ownerName : participant.name;
    this.addEvent(
      incident,
      'message.sent',
      eventActorId,
      eventActorName,
      {
        messageId: message.id,
        kind,
        text: message.text,
        priority,
        recipientIds,
        markerId,
        target,
        authorId: participant.id,
        authorName: participant.name,
        hasAttachment: Boolean(attachment),
        attachmentName: attachment?.name,
      },
      audience,
    );
    this.touch(incident);
    return this.publicMessage(message);
  }

  updateMessageStatus(
    id: string,
    token: string | undefined,
    messageId: string,
    status: 'open' | 'done',
  ): IncidentMessage {
    const { incident, participant } = this.authenticate(id, token);
    this.requireOpen(incident);
    const message = incident.messages.find((m) => m.id === messageId);
    if (!message) throw httpError('message not found', 404);
    if (message.kind !== 'request') throw httpError('only requests have a status', 400);
    if (status !== 'open' && status !== 'done') throw httpError('status must be open or done', 400);
    message.status = status;
    message.handledBy = status === 'done' ? participant.id : undefined;
    message.handledAt = status === 'done' ? this.now() : undefined;
    this.addEvent(
      incident,
      'request.updated',
      participant.id,
      participant.name,
      { messageId, status, handledBy: participant.id, handledByName: participant.name },
      message.recipientIds ? [...new Set([message.authorId, ...message.recipientIds])] : null,
    );
    this.touch(incident);
    return this.publicMessage(message);
  }

  ackMessages(id: string, participantId: string, messageIds: string[]): boolean {
    const incident = this.incidents.get(id);
    if (!incident || incident.status === 'closed') return false;
    const participant = incident.participants.find((p) => p.id === participantId);
    if (!participant) return false;
    let changed = false;
    for (const messageId of messageIds) {
      const message = incident.messages.find((m) => m.id === messageId);
      if (!message) continue;
      if (message.authorId === participant.id) continue;
      if (message.deliveredTo.includes(participant.id)) continue;
      if (message.recipientIds && !message.recipientIds.includes(participant.id)) continue;
      if (message.timestamp < participant.joinedAt) continue;
      message.deliveredTo.push(participant.id);
      changed = true;
      this.addEvent(
        incident,
        'message.delivered',
        participant.id,
        participant.name,
        { messageId: message.id, participantId: participant.id, name: participant.name },
        message.recipientIds ? [...new Set([message.authorId, ...message.recipientIds])] : null,
      );
    }
    if (changed) this.touch(incident);
    return changed;
  }

  recordSystemEvent(kind: string, payload: Record<string, unknown>): string[] {
    const touched: string[] = [];
    for (const incident of this.incidents.values()) {
      if (incident.status !== 'open') continue;
      this.addEvent(incident, 'simulator.event', undefined, 'Simulator', { kind, ...payload });
      this.touch(incident);
      touched.push(incident.id);
    }
    return touched;
  }

  /* --------------------------------- read --------------------------------- */

  tryAuth(id: string, token: string | undefined): Handle | null {
    if (!token) return null;
    const incident = this.incidents.get(id);
    if (!incident) return null;
    const hash = hashToken(token);
    for (const participant of incident.participants) {
      if (incident.tokenHashes[participant.id] === hash) return { incident, participant };
    }
    return null;
  }

  authenticate(id: string, token: string | undefined): Handle {
    const handle = this.tryAuth(id, token);
    if (!handle) throw httpError('invalid or missing incident session', 401);
    return handle;
  }

  get(id: string): InternalIncident | undefined {
    return this.incidents.get(id);
  }

  list(): InternalIncident[] {
    return [...this.incidents.values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  getState(id: string, token: string | undefined): IncidentState {
    const { incident, participant } = this.authenticate(id, token);
    return this.buildState(incident, participant.id);
  }

  getStateForParticipant(id: string, participantId: string): IncidentState | null {
    const incident = this.incidents.get(id);
    if (!incident || !incident.participants.some((p) => p.id === participantId)) return null;
    return this.buildState(incident, participantId);
  }

  getHistory(id: string, token: string | undefined): IncidentHistory {
    const { incident, participant } = this.authenticate(id, token);
    const state = this.buildState(incident, participant.id);
    const events = this.visibleEvents(incident, participant.id).map(({ audience: _audience, ...event }) => event);
    return { state, events, generatedAt: this.now() };
  }

  buildState(incident: InternalIncident, viewerId: string): IncidentState {
    const messages = this.visibleMessages(incident, viewerId).map((m) => this.publicMessage(m));
    const events = this.visibleEvents(incident, viewerId);
    const isOwner = incident.ownerId === viewerId;
    return {
      id: incident.id,
      name: incident.name,
      status: incident.status,
      ownerId: incident.ownerId,
      ownerName: incident.ownerName,
      accessCode: isOwner ? incident.accessCode : undefined,
      startedAt: incident.startedAt,
      endedAt: incident.endedAt,
      updatedAt: incident.updatedAt,
      revision: incident.revision,
      location: incident.location ? { ...incident.location } : undefined,
      participants: incident.participants.map((p) => ({ ...p })),
      markers: incident.markers.map((m) => ({ ...m })),
      messages,
      viewerId,
      eventCount: events.length,
      serverTime: this.now(),
    };
  }

  private visibleMessages(incident: InternalIncident, viewerId: string): InternalMessage[] {
    if (this.hasBug('dm-leak')) return incident.messages;
    return incident.messages.filter(
      (m) => !m.recipientIds || m.authorId === viewerId || m.recipientIds.includes(viewerId),
    );
  }

  private visibleEvents(incident: InternalIncident, viewerId: string): InternalEvent[] {
    return incident.events.filter(
      (e) => !e.audience || e.audience.includes(viewerId) || e.actorId === viewerId,
    );
  }

  private publicMessage(message: InternalMessage): IncidentMessage {
    const { clientMessageId: _clientMessageId, ...rest } = message;
    return {
      ...rest,
      recipientIds: message.recipientIds ? [...message.recipientIds] : null,
      deliveredTo: [...message.deliveredTo],
      timestamp: message.timestamp,
    };
  }

  /* -------------------------------- helpers ------------------------------- */

  private requireIncident(id: string): InternalIncident {
    const incident = this.incidents.get(id);
    if (!incident) throw httpError('incident not found', 404);
    return incident;
  }

  private requireOpen(incident: InternalIncident): void {
    if (incident.status !== 'open') throw httpError('incident is closed; the record is read-only', 409);
  }

  private touch(incident: InternalIncident): void {
    incident.updatedAt = this.now();
    incident.revision++;
    this.persist();
  }

  private persist(): void {
    this.scheduleSave();
  }

  private pickColor(value: unknown, fallback: string): string {
    if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) return value;
    return fallback;
  }

  private parseAttachment(value: unknown): IncidentAttachment | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const v = value as Record<string, unknown>;
    const dataUrl = String(v.dataUrl ?? '');
    const match = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(dataUrl);
    if (!match) throw httpError('attachment must be a png, jpeg or webp image', 400);
    if (dataUrl.length > MAX_ATTACHMENT_CHARS) throw httpError('attachment is too large (max ~1.5 MB)', 413);
    return {
      id: `att-${randomBytes(5).toString('hex')}`,
      mime: match[1],
      name: cleanString(v.name, 80) || undefined,
      dataUrl,
      createdAt: this.now(),
    };
  }

  private parseTarget(value: unknown, markerId?: string): IncidentTarget | undefined {
    const out: IncidentTarget = {};
    if (markerId) out.markerId = markerId;
    if (value && typeof value === 'object') {
      const v = value as Record<string, unknown>;
      const lat = Number(v.latitude);
      const lon = Number(v.longitude);
      if (validCoord(lat, lon)) {
        out.latitude = lat;
        out.longitude = lon;
      }
      const label = cleanString(v.label, 80);
      if (label) out.label = label;
      if (typeof v.deviceId === 'string') out.deviceId = cleanString(v.deviceId, 40);
      if (typeof v.markerId === 'string') out.markerId = cleanString(v.markerId, 40);
    }
    return Object.keys(out).length ? out : undefined;
  }

  private addEvent(
    incident: InternalIncident,
    type: IncidentEventType,
    actorId: string | undefined,
    actorName: string | undefined,
    payload: unknown,
    audience: string[] | null = null,
    timestamp = this.now(),
  ): void {
    const seq = ++incident.nextSeq;
    // Timestamps never go backwards in the record.
    const ts = Math.max(timestamp, incident.lastEventTs);
    incident.lastEventTs = ts;
    incident.events.push({
      id: `ev-${seq}`,
      seq,
      type,
      timestamp: ts,
      actorId,
      actorName,
      payload,
      audience,
    });
  }
}

export type { DynamicFieldValue };

