import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { IncidentMessage, IncidentParticipant } from '@cockpit/protocol';
import { FRESHNESS_RULES, ageText, participantFreshness } from '../freshness';
import {
  addMarker,
  endIncident,
  leaveIncident,
  sendMessage,
  syncStateFromServer,
  updateIncidentLocation,
  updateMarker,
  updateMyLocation,
  updateRequestStatus,
} from '../incident/incident-client';
import { useIncidentStore } from '../store/incident.store';
import { IncidentHistory } from './IncidentHistory';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${String(s).padStart(2, '0')}s`;
}

function parseCoord(latStr: string, lonStr: string): { latitude: number; longitude: number } | null {
  if (latStr.trim() === '' || lonStr.trim() === '') return null;
  const latitude = Number(latStr);
  const longitude = Number(lonStr);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that file'));
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode that image'));
    img.src = src;
  });
}

async function prepareAttachment(file: File): Promise<{ dataUrl: string; name: string }> {
  if (!file.type.startsWith('image/')) throw new Error('Only image attachments are supported');
  const original = await readFileAsDataUrl(file);
  if (/^data:image\/(png|jpeg|webp);base64,/.test(original) && original.length <= 1_500_000) {
    return { dataUrl: original, name: file.name };
  }
  const img = await loadImage(original);
  const maxSide = 1200;
  const scale = Math.min(1, maxSide / Math.max(img.width || maxSide, img.height || maxSide));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not process that image');
  ctx.fillStyle = '#111113';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
  if (dataUrl.length > 2_000_000) throw new Error('Image is too large even after resizing (max ~1.5 MB)');
  return { dataUrl, name: file.name.replace(/\.\w+$/, '') + '.jpg' };
}

function scopeLabel(message: IncidentMessage, participants: IncidentParticipant[]): string {
  if (!message.recipientIds) return 'Everyone';
  const names = message.recipientIds.map((id) => participants.find((p) => p.id === id)?.name ?? id);
  return `${message.recipientIds.length > 1 ? 'Group' : 'DM'} · ${names.join(', ')}`;
}

function expectedRecipients(message: IncidentMessage, participants: IncidentParticipant[]): string[] {
  if (message.recipientIds) return message.recipientIds;
  return participants.filter((p) => p.id !== message.authorId && p.joinedAt <= message.timestamp).map((p) => p.id);
}

export function IncidentPanel() {
  const navigate = useNavigate();
  const session = useIncidentStore((s) => s.session);
  const state = useIncidentStore((s) => s.state);
  const now = useIncidentStore((s) => s.now);
  const connection = useIncidentStore((s) => s.connection);
  const storeError = useIncidentStore((s) => s.error);
  const placeMode = useIncidentStore((s) => s.placeMode);
  const pendingPoint = useIncidentStore((s) => s.pendingPoint);
  const selectedMarkerId = useIncidentStore((s) => s.selectedMarkerId);
  const dismissedUrgent = useIncidentStore((s) => s.dismissedUrgent);
  const selectMarker = useIncidentStore((s) => s.selectMarker);
  const requestFocus = useIncidentStore((s) => s.requestFocus);
  const dismissUrgent = useIncidentStore((s) => s.dismissUrgent);
  const setPlaceMode = useIncidentStore((s) => s.setPlaceMode);

  const [tab, setTab] = useState<'respond' | 'timeline' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const [messageText, setMessageText] = useState('');
  const [recipients, setRecipients] = useState<string[]>([]);
  const [kind, setKind] = useState<'message' | 'request'>('message');
  const [urgent, setUrgent] = useState(false);
  const [targetMarkerId, setTargetMarkerId] = useState('');
  const [attachment, setAttachment] = useState<{ dataUrl: string; name: string } | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);

  const [markerLabel, setMarkerLabel] = useState('');
  const [markerType, setMarkerType] = useState<'point' | 'area'>('point');
  const [markerRadius, setMarkerRadius] = useState('120');
  const [markerLat, setMarkerLat] = useState('');
  const [markerLon, setMarkerLon] = useState('');
  const [editingMarkerId, setEditingMarkerId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');

  const [locLat, setLocLat] = useState('');
  const [locLon, setLocLon] = useState('');
  const [locLabel, setLocLabel] = useState('');

  const [myLat, setMyLat] = useState('');
  const [myLon, setMyLon] = useState('');
  const [sharing, setSharing] = useState(false);
  const shareTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const sharingRef = useRef(false);
  const messageInputRef = useRef<HTMLTextAreaElement>(null);
  const inviteInputRef = useRef<HTMLInputElement>(null);
  const messageEndRef = useRef<HTMLDivElement>(null);
  const prevStatus = useRef<string | undefined>(state?.status);
  const incidentId = state?.id;

  const closed = state?.status === 'closed';

  useEffect(() => {
    if (!incidentId) return;
    setLocLat(String(state?.location?.latitude ?? ''));
    setLocLon(String(state?.location?.longitude ?? ''));
    setLocLabel(state?.location?.label ?? '');
  }, [incidentId, state?.location?.updatedAt]);

  useEffect(() => {
    if (!incidentId) return;
    setMyLat(String(state?.location?.latitude ?? ''));
    setMyLon(String(state?.location?.longitude ?? ''));
  }, [incidentId]);

  useEffect(() => {
    if (state?.status === 'closed' && prevStatus.current !== 'closed') setTab('timeline');
    prevStatus.current = state?.status;
  }, [state?.status]);

  function stopShare() {
    if (shareTimer.current) {
      clearInterval(shareTimer.current);
      shareTimer.current = null;
    }
    if (sharingRef.current) {
      sharingRef.current = false;
      setSharing(false);
    }
  }

  useEffect(() => {
    if (closed) stopShare();
  }, [closed]);

  useEffect(
    () => () => {
      if (shareTimer.current) clearInterval(shareTimer.current);
      shareTimer.current = null;
      sharingRef.current = false;
    },
    [],
  );

  useEffect(() => {
    if (state?.messages.length) messageEndRef.current?.scrollIntoView({ block: 'nearest' });
  }, [state?.messages.length]);

  async function refreshIfOffline() {
    if (useIncidentStore.getState().connection !== 'connected') await syncStateFromServer();
  }

  function scrollMapIntoView() {
    document.querySelector('[data-testid="map-canvas"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function startSharing(latitude: number, longitude: number) {
    if (shareTimer.current) clearInterval(shareTimer.current);
    sharingRef.current = true;
    setSharing(true);
    updateMyLocation(latitude, longitude).catch((error) => {
      setActionError(errorMessage(error));
      stopShare();
    });
    shareTimer.current = setInterval(() => {
      void updateMyLocation(latitude, longitude).catch(() => undefined);
    }, 2000);
  }

  if (!state || !session) {
    return (
      <section className="panel incident-panel" data-testid="incident-panel" data-incident-status="loading">
        <h2>Incident</h2>
        <p className="muted">Loading incident…</p>
      </section>
    );
  }

  const viewerId = state.viewerId;
  const isOwner = state.ownerId === viewerId;
  const activeTab = tab ?? (closed ? 'timeline' : 'respond');
  const error = actionError ?? storeError;
  const me = state.participants.find((p) => p.id === viewerId);
  const others = state.participants.filter((p) => p.id !== viewerId);
  const markers = state.markers;
  const messages = state.messages;
  const requests = messages.filter((m) => m.kind === 'request');
  const openRequests = requests.filter((r) => r.status !== 'done');
  const inviteUrl = state.accessCode
    ? `${window.location.origin}/?incident=${encodeURIComponent(state.id)}&code=${encodeURIComponent(state.accessCode)}`
    : '';
  const urgentMessages = messages.filter(
    (m) =>
      m.priority === 'urgent' &&
      !dismissedUrgent.includes(m.id) &&
      (m.recipientIds === null || m.recipientIds.includes(viewerId) || m.authorId === viewerId),
  );
  const urgentMessage = urgentMessages[urgentMessages.length - 1];
  const elapsedMs = (state.endedAt ?? now) - state.startedAt;
  const editingMarker = markers.find((m) => m.id === editingMarkerId);

  async function handleCopyInvite() {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
    } catch {
      inviteInputRef.current?.select();
      try {
        document.execCommand('copy');
      } catch {
        // Selecting the text still lets the user copy manually.
      }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  async function handleSend() {
    if (closed) return;
    const bodyText = messageText.trim();
    if (!bodyText && !attachment) {
      setActionError('Write a message or attach an image first.');
      return;
    }
    setActionError(null);
    setBusy(true);
    try {
      const selectedMarker = markers.find((m) => m.id === targetMarkerId);
      await sendMessage({
        text: bodyText,
        recipientIds: recipients.length ? recipients : null,
        priority: urgent ? 'urgent' : 'normal',
        kind,
        markerId: selectedMarker?.id,
        target: selectedMarker
          ? {
              markerId: selectedMarker.id,
              latitude: selectedMarker.latitude,
              longitude: selectedMarker.longitude,
              label: selectedMarker.label,
            }
          : undefined,
        attachment: attachment ?? undefined,
      });
      setMessageText('');
      setAttachment(null);
      setUrgent(false);
      setKind('message');
      setRecipients([]);
      setTargetMarkerId('');
      await refreshIfOffline();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleAttachmentChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setActionError(null);
    setAttachmentBusy(true);
    try {
      setAttachment(await prepareAttachment(file));
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setAttachmentBusy(false);
    }
  }

  async function submitMarker(latitude: number, longitude: number) {
    if (closed) return;
    const label = markerLabel.trim() || 'Shared location';
    const radius = markerType === 'area' ? Math.min(5000, Math.max(5, Number(markerRadius) || 120)) : 0;
    setActionError(null);
    setBusy(true);
    try {
      await addMarker({
        label,
        type: markerType,
        radius,
        latitude,
        longitude,
      });
      setMarkerLabel('');
      setMarkerLat('');
      setMarkerLon('');
      setMarkerType('point');
      setMarkerRadius('120');
      setNotice(`Marker "${label}" added.`);
      await refreshIfOffline();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMarkerManual() {
    const latRaw = markerLat.trim();
    const lonRaw = markerLon.trim();
    let coords = parseCoord(latRaw, lonRaw);
    if (!coords && latRaw === '' && lonRaw === '' && state?.location) {
      coords = { latitude: state.location.latitude, longitude: state.location.longitude };
    }
    if (!coords) {
      setActionError('Enter a valid latitude and longitude, or pick the point on the map.');
      return;
    }
    await submitMarker(coords.latitude, coords.longitude);
  }

  function beginPlacement(mode: ReturnType<typeof useIncidentStore.getState>['placeMode']) {
    setActionError(null);
    setNotice(null);
    setPlaceMode(mode);
    scrollMapIntoView();
  }

  async function confirmPlacement() {
    if (!placeMode || !pendingPoint) return;
    const { latitude, longitude } = pendingPoint;
    setActionError(null);
    if (placeMode.kind === 'new') {
      setPlaceMode(null);
      await submitMarker(latitude, longitude);
      return;
    }
    if (placeMode.kind === 'move') {
      setBusy(true);
      try {
        await updateMarker(placeMode.markerId, { latitude, longitude });
        setPlaceMode(null);
        setNotice('Marker moved.');
        selectMarker(placeMode.markerId);
        requestFocus({ kind: 'marker', id: placeMode.markerId });
        await refreshIfOffline();
      } catch (e) {
        setActionError(errorMessage(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (placeMode.kind === 'incident') {
      setBusy(true);
      try {
        await updateIncidentLocation({ latitude, longitude, label: locLabel.trim() || state?.location?.label || 'Incident site' });
        setPlaceMode(null);
        setNotice('Incident site updated.');
        await refreshIfOffline();
      } catch (e) {
        setActionError(errorMessage(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (placeMode.kind === 'me') {
      setPlaceMode(null);
      setMyLat(String(latitude));
      setMyLon(String(longitude));
      startSharing(latitude, longitude);
    }
  }

  async function handleSaveIncidentLocation() {
    const coords = parseCoord(locLat, locLon);
    if (!coords) {
      setActionError('Enter a valid incident latitude and longitude.');
      return;
    }
    setActionError(null);
    setBusy(true);
    try {
      await updateIncidentLocation({ ...coords, label: locLabel.trim() || 'Incident site' });
      setNotice('Incident site updated.');
      await refreshIfOffline();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveMarkerLabel(markerId: string) {
    if (!editLabel.trim()) {
      setActionError('Marker label cannot be empty.');
      return;
    }
    setActionError(null);
    try {
      await updateMarker(markerId, { label: editLabel.trim() });
      setEditingMarkerId(null);
      await refreshIfOffline();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  }

  async function handleRequestStatus(messageId: string, status: 'open' | 'done') {
    setActionError(null);
    try {
      await updateRequestStatus(messageId, status);
      await refreshIfOffline();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  }

  async function handleShareMyLocation() {
    const coords = parseCoord(myLat, myLon);
    if (!coords) {
      setActionError('Enter a valid latitude and longitude for your location.');
      return;
    }
    setActionError(null);
    startSharing(coords.latitude, coords.longitude);
  }

  function handleUseGps() {
    if (!navigator.geolocation) {
      setActionError('This browser does not provide device location.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        setMyLat(String(latitude));
        setMyLon(String(longitude));
        startSharing(latitude, longitude);
      },
      (err) => setActionError(`Device location unavailable: ${err.message}`),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  function toggleRecipient(id: string) {
    setRecipients((current) => (current.includes(id) ? current.filter((r) => r !== id) : [...current, id]));
  }

  function focusMarker(markerId: string) {
    const marker = markers.find((m) => m.id === markerId);
    selectMarker(markerId);
    if (marker) requestFocus({ kind: 'marker', id: marker.id, latitude: marker.latitude, longitude: marker.longitude });
  }

  function focusParticipant(p: IncidentParticipant) {
    if (p.latitude === undefined || p.longitude === undefined) return;
    requestFocus({ kind: 'participant', id: p.id, latitude: p.latitude, longitude: p.longitude });
  }

  function focusMessageTarget(m: IncidentMessage) {
    if (m.target?.markerId) {
      collapseTabsToRespond();
      focusMarker(m.target.markerId);
      return;
    }
    if (m.target?.latitude !== undefined && m.target?.longitude !== undefined) {
      requestFocus({ kind: 'point', latitude: m.target.latitude, longitude: m.target.longitude });
    }
  }

  function collapseTabsToRespond() {
    setTab('respond');
  }

  async function handleEnd() {
    setActionError(null);
    setBusy(true);
    try {
      await endIncident();
      stopShare();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleLeave() {
    await leaveIncident();
    navigate('/');
  }

  function handleHome() {
    stopShare();
    leaveIncident().catch(() => undefined);
    navigate('/');
  }

  function onComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!busy) void handleSend();
    }
  }

  const composerRecipientLabel =
    recipients.length === 0
      ? 'Everyone'
      : `To ${recipients.map((id) => state.participants.find((p) => p.id === id)?.name ?? id).join(', ')}`;

  return (
    <section
      className="panel incident-panel"
      data-testid="incident-panel"
      data-incident-id={state.id}
      data-incident-status={state.status}
      data-readonly={closed ? 'true' : 'false'}
      data-connection={connection}
    >
      <div className="incident-heading">
        <div>
          <strong data-testid="incident-title">{state.name}</strong>
          <div className="incident-meta">
            <span className={`pill pill-${state.status}`} data-testid="incident-status">
              {state.status}
            </span>
            <span className="incident-age" data-testid="incident-age">
              {closed ? `Ended after ${formatDuration(elapsedMs)}` : `Running ${formatDuration(elapsedMs)}`}
            </span>
            <span className="incident-id mono" data-testid="incident-id">
              {state.id}
            </span>
          </div>
          <div className="incident-viewer muted" data-testid="incident-viewer">
            You: {me?.name ?? session.name} ({me?.role ?? session.role}){isOwner ? ' · owner' : ''}
          </div>
        </div>
        {isOwner && state.accessCode && (
          <div className="invite-box" data-testid="invite-box">
            <label className="invite-label" htmlFor="incident-access-code">
              Access code
            </label>
            <code id="incident-access-code" data-testid="incident-access" title="Share this code with responders">
              {state.accessCode}
            </code>
          </div>
        )}
      </div>

      {isOwner && inviteUrl && !closed && (
        <div className="invite-row" data-testid="incident-invite">
          <input
            ref={inviteInputRef}
            className="invite-input"
            data-testid="incident-invite-url"
            aria-label="Invite link"
            readOnly
            value={inviteUrl}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button className="btn btn-small" type="button" data-testid="incident-copy-invite" onClick={() => void handleCopyInvite()}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}

      {closed && (
        <div className="closed-banner" role="status" data-testid="incident-closed-banner">
          <strong>Incident closed</strong> — this record is read-only.
          <span className="muted"> {state.eventCount} events · ended {state.endedAt ? formatClock(state.endedAt) : '—'}</span>
        </div>
      )}

      {error && (
        <div className="incident-error" role="alert" data-testid="incident-error">
          {error}
        </div>
      )}
      {notice && <div className="incident-notice" role="status" data-testid="incident-notice">{notice}</div>}

      {urgentMessage && !closed && (
        <div className="urgent-banner" role="alert" data-testid="urgent-banner" data-message-id={urgentMessage.id}>
          <div>
            <strong>URGENT</strong> {urgentMessage.authorName}: {urgentMessage.text || '(image attachment)'}
          </div>
          <div className="urgent-actions">
            {urgentMessage.target?.markerId && (
              <button
                type="button"
                className="btn btn-small"
                data-testid="urgent-locate"
                onClick={() => focusMessageTarget(urgentMessage)}
              >
                Locate
              </button>
            )}
            <button
              type="button"
              className="btn btn-small"
              data-testid="urgent-dismiss"
              onClick={() => dismissUrgent(urgentMessage.id)}
            >
              Acknowledge
            </button>
          </div>
        </div>
      )}

      {placeMode && (
        <div className="placement-bar" data-testid="placement-bar" data-place-kind={placeMode.kind} role="status">
          <span>
            {placeMode.kind === 'new' && 'Click the map to place the new marker.'}
            {placeMode.kind === 'move' && `Click the map to move ${editingMarker?.label ?? 'the marker'}.`}
            {placeMode.kind === 'incident' && 'Click the map to set the incident site.'}
            {placeMode.kind === 'me' && 'Click the map to set your location.'}
          </span>
          {pendingPoint && (
            <code data-testid="placement-point">
              {pendingPoint.latitude.toFixed(5)}, {pendingPoint.longitude.toFixed(5)}
            </code>
          )}
          <div className="placement-actions">
            <button
              type="button"
              className="btn btn-primary btn-small"
              data-testid="place-confirm"
              disabled={!pendingPoint || busy}
              onClick={() => void confirmPlacement()}
            >
              Confirm
            </button>
            <button
              type="button"
              className="btn btn-small"
              data-testid="place-cancel"
              onClick={() => {
                setPlaceMode(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="incident-tabs" role="tablist" aria-label="Incident views">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'respond'}
          className={activeTab === 'respond' ? 'active' : undefined}
          data-testid="tab-respond"
          onClick={() => setTab('respond')}
        >
          Respond
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'timeline'}
          className={activeTab === 'timeline' ? 'active' : undefined}
          data-testid="tab-timeline"
          onClick={() => setTab('timeline')}
        >
          Timeline
        </button>
      </div>

      {activeTab === 'timeline' && <IncidentHistory />}

      {activeTab === 'respond' && (
        <div className="incident-active">
          <div className="respond-grid">
            <div className="respond-col">
              <h3>Briefing</h3>
              <div className="briefing-card" data-testid="incident-briefing">
                <div>
                  <span className="muted">Site</span>
                  <strong data-testid="briefing-site-label">{state.location?.label ?? 'Incident site'}</strong>
                  <span className="mono" data-testid="briefing-site-coords">
                    {state.location ? `${state.location.latitude.toFixed(5)}, ${state.location.longitude.toFixed(5)}` : '—'}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-small"
                  data-testid="briefing-locate"
                  onClick={() => {
                    if (state.location) {
                      requestFocus({
                        kind: 'incident',
                        latitude: state.location.latitude,
                        longitude: state.location.longitude,
                      });
                      scrollMapIntoView();
                    }
                  }}
                >
                  Locate
                </button>
              </div>
              <div className="briefing-card" data-testid="briefing-counts">
                <span>
                  <strong data-testid="participant-count">{state.participants.length}</strong> participants
                </span>
                <span>
                  <strong data-testid="marker-count">{markers.length}</strong> markers
                </span>
                <span>
                  <strong data-testid="open-request-count">{openRequests.length}</strong> open requests
                </span>
              </div>

              <h3>Participants</h3>
              <ul className="participant-list" data-testid="participant-list">
                {state.participants.map((p) => {
                  const fresh = participantFreshness(p, now);
                  const ageMs = p.locationUpdatedAt !== undefined ? now - p.locationUpdatedAt : undefined;
                  return (
                    <li
                      key={p.id}
                      className={p.status === 'disconnected' ? 'participant-offline' : ''}
                      data-testid={`participant-${p.id}`}
                      data-name={p.name}
                      data-role={p.role}
                      data-connected={p.status}
                      data-freshness={fresh}
                      data-lat={p.latitude ?? ''}
                      data-lon={p.longitude ?? ''}
                    >
                      <span className="color-dot" style={{ background: p.color }} />
                      <div className="participant-main">
                        <span className="participant-name">
                          {p.name}
                          {p.id === viewerId ? ' (you)' : ''}
                        </span>
                        <small>
                          {p.role}
                          {p.latitude !== undefined && p.longitude !== undefined
                            ? ` · ${p.latitude.toFixed(4)}, ${p.longitude.toFixed(4)}`
                            : ' · no location shared'}
                        </small>
                      </div>
                      <span
                        className={`freshness freshness-${fresh}`}
                        data-testid={`participant-freshness-${p.id}`}
                        data-freshness={fresh}
                        title={`${ageMs !== undefined ? `location ${ageText(ageMs)}` : 'no location'} · ${FRESHNESS_RULES}`}
                      >
                        {fresh}
                        {ageMs !== undefined ? ` · ${ageText(ageMs)}` : ''}
                      </span>
                      <span className="participant-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-small"
                          data-testid={`participant-locate-${p.id}`}
                          disabled={p.latitude === undefined || p.longitude === undefined}
                          onClick={() => focusParticipant(p)}
                        >
                          Locate
                        </button>
                        {!closed && p.id !== viewerId && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-small"
                            data-testid={`participant-dm-${p.id}`}
                            onClick={() => {
                              collapseTabsToRespond();
                              setRecipients((current) => (current.includes(p.id) ? current : [...current, p.id]));
                              messageInputRef.current?.focus();
                            }}
                          >
                            DM
                          </button>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>

              {!closed && (
                <div className="location-share" data-testid="my-location">
                  <h4>My location</h4>
                  <p className="muted hint">
                    Share a position or pick it on the map. While sharing, it refreshes every 2s. {FRESHNESS_RULES}.
                  </p>
                  <div className="coord-row">
                    <input
                      aria-label="My latitude"
                      placeholder="Latitude"
                      inputMode="decimal"
                      data-testid="my-location-lat"
                      value={myLat}
                      onChange={(e) => setMyLat(e.target.value)}
                    />
                    <input
                      aria-label="My longitude"
                      placeholder="Longitude"
                      inputMode="decimal"
                      data-testid="my-location-lon"
                      value={myLon}
                      onChange={(e) => setMyLon(e.target.value)}
                    />
                  </div>
                  <div className="button-row">
                    <button
                      type="button"
                      className="btn btn-small btn-primary"
                      data-testid="share-location"
                      onClick={() => void handleShareMyLocation()}
                    >
                      {sharing ? 'Update shared location' : 'Share location'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-small"
                      data-testid="my-location-place"
                      onClick={() => beginPlacement({ kind: 'me' })}
                    >
                      Pick on map
                    </button>
                    <button type="button" className="btn btn-small" data-testid="use-device-gps" onClick={handleUseGps}>
                      Use device GPS
                    </button>
                    {sharing && (
                      <button type="button" className="btn btn-small" data-testid="stop-sharing" onClick={stopShare}>
                        Stop sharing
                      </button>
                    )}
                  </div>
                  {sharing && (
                    <span className="sharing-indicator" data-testid="sharing-indicator">
                      Sharing location every 2s
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="respond-col">
              <h3>
                Markers <span className="count" data-testid="marker-count-inline">({markers.length})</span>
              </h3>
              <div className="marker-list" data-testid="marker-list">
                {markers.length === 0 && (
                  <p className="muted" data-testid="marker-empty">
                    No markers yet. Add one here or pick a point on the map.
                  </p>
                )}
                {markers.map((marker) => {
                  const isSelected = selectedMarkerId === marker.id;
                  return (
                    <div
                      key={marker.id}
                      className={`marker-item ${isSelected ? 'selected' : ''}`}
                      data-testid={`marker-${marker.id}`}
                      data-marker-id={marker.id}
                      data-lat={marker.latitude}
                      data-lon={marker.longitude}
                      data-type={marker.type}
                      data-radius={marker.radius}
                      data-revision={marker.revision}
                      role="button"
                      tabIndex={0}
                      onClick={() => focusMarker(marker.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          focusMarker(marker.id);
                        }
                      }}
                    >
                      <div className="marker-head">
                        <span className="color-dot" style={{ background: marker.color }} />
                        <strong className="marker-name">{marker.label}</strong>
                        <span className="pill">{marker.type}</span>
                        {marker.revision > 1 && (
                          <span className="pill" data-testid={`marker-revision-${marker.id}`}>
                            v{marker.revision}
                          </span>
                        )}
                      </div>
                      <small className="mono" data-testid={`marker-coords-${marker.id}`}>
                        {marker.latitude.toFixed(5)}, {marker.longitude.toFixed(5)}
                        {marker.type === 'area' ? ` · r ${marker.radius} m` : ''}
                      </small>
                      <small className="muted">
                        by {marker.authorName} · {formatClock(marker.updatedAt)}
                        {marker.notes ? ` · ${marker.notes}` : ''}
                      </small>
                      {isSelected && !closed && (
                        <div className="marker-actions" onClick={(e) => e.stopPropagation()}>
                          {editingMarkerId === marker.id ? (
                            <div className="inline-form">
                              <input
                                aria-label="Marker label"
                                data-testid={`marker-edit-label-${marker.id}`}
                                value={editLabel}
                                onChange={(e) => setEditLabel(e.target.value)}
                              />
                              <button
                                type="button"
                                className="btn btn-small btn-primary"
                                data-testid={`marker-edit-save-${marker.id}`}
                                onClick={() => void handleSaveMarkerLabel(marker.id)}
                              >
                                Save
                              </button>
                              <button type="button" className="btn btn-small" onClick={() => setEditingMarkerId(null)}>
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="btn btn-small"
                                data-testid={`marker-edit-${marker.id}`}
                                onClick={() => {
                                  setEditingMarkerId(marker.id);
                                  setEditLabel(marker.label);
                                }}
                              >
                                Edit label
                              </button>
                              <button
                                type="button"
                                className="btn btn-small"
                                data-testid={`marker-move-${marker.id}`}
                                onClick={() => beginPlacement({ kind: 'move', markerId: marker.id })}
                              >
                                Move on map
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {!closed && (
                <div className="marker-form" data-testid="marker-form">
                  <input
                    aria-label="Marker label"
                    placeholder="Marker label"
                    data-testid="marker-label"
                    value={markerLabel}
                    onChange={(e) => setMarkerLabel(e.target.value)}
                  />
                  <div className="coord-row">
                    <select
                      aria-label="Marker type"
                      data-testid="marker-type"
                      value={markerType}
                      onChange={(e) => setMarkerType(e.target.value === 'area' ? 'area' : 'point')}
                    >
                      <option value="point">Point</option>
                      <option value="area">Area</option>
                    </select>
                    {markerType === 'area' && (
                      <input
                        aria-label="Area radius in metres"
                        type="number"
                        min={5}
                        max={5000}
                        placeholder="Radius (m)"
                        data-testid="marker-radius"
                        value={markerRadius}
                        onChange={(e) => setMarkerRadius(e.target.value)}
                      />
                    )}
                  </div>
                  <div className="coord-row">
                    <input
                      aria-label="Marker latitude"
                      placeholder="Latitude (optional)"
                      inputMode="decimal"
                      data-testid="marker-lat"
                      value={markerLat}
                      onChange={(e) => setMarkerLat(e.target.value)}
                    />
                    <input
                      aria-label="Marker longitude"
                      placeholder="Longitude (optional)"
                      inputMode="decimal"
                      data-testid="marker-lon"
                      value={markerLon}
                      onChange={(e) => setMarkerLon(e.target.value)}
                    />
                  </div>
                  <div className="button-row">
                    <button
                      type="button"
                      className="btn btn-small btn-primary"
                      data-testid="marker-add"
                      disabled={busy}
                      onClick={() => void handleAddMarkerManual()}
                    >
                      Add marker
                    </button>
                    <button
                      type="button"
                      className="btn btn-small"
                      data-testid="marker-pick"
                      onClick={() => beginPlacement({ kind: 'new' })}
                    >
                      Pick on map
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <h3>
            Requests{' '}
            <span className="pill" data-testid="open-request-pill">
              {openRequests.length} open
            </span>
          </h3>
          <ul className="request-list" data-testid="request-list">
            {requests.length === 0 && (
              <li className="muted" data-testid="request-empty">
                No requests yet. Choose “Request” in the composer to ask for help.
              </li>
            )}
            {requests.map((req) => (
              <li
                key={req.id}
                className={`request-item request-${req.status ?? 'open'} ${req.priority === 'urgent' ? 'urgent' : ''}`}
                data-testid={`request-${req.id}`}
                data-request-id={req.id}
                data-status={req.status ?? 'open'}
                data-priority={req.priority}
                data-author-id={req.authorId}
              >
                <div className="request-main">
                  <strong>{req.text || '(see attachment)'}</strong>
                  {req.priority === 'urgent' && <span className="pill pill-urgent">URGENT</span>}
                  <small className="muted">
                    {req.authorName} · {scopeLabel(req, state.participants)} · {formatClock(req.timestamp)}
                    {req.target?.label ? ` · target ${req.target.label}` : ''}
                  </small>
                  {req.attachment && (
                    <img
                      className="message-attachment"
                      src={req.attachment.dataUrl}
                      alt={req.attachment.name ?? 'Attachment'}
                      data-testid={`request-attachment-${req.id}`}
                    />
                  )}
                </div>
                <div className="request-actions">
                  <span className={`pill request-status`} data-testid={`request-status-${req.id}`}>
                    {req.status ?? 'open'}
                  </span>
                  {req.status === 'done' && req.handledBy && (
                    <small className="muted" data-testid={`request-handled-by-${req.id}`}>
                      by {state.participants.find((p) => p.id === req.handledBy)?.name ?? req.handledBy}
                    </small>
                  )}
                  {!closed && req.status !== 'done' && (
                    <button
                      type="button"
                      className="btn btn-small btn-primary"
                      data-testid={`request-handle-${req.id}`}
                      onClick={() => void handleRequestStatus(req.id, 'done')}
                    >
                      Mark handled
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>

          <h3>
            Messages <span className="count">({messages.length})</span>
          </h3>
          <div className="message-list" data-testid="message-list" aria-live="polite">
            {messages.length === 0 && (
              <p className="muted" data-testid="message-empty">
                No messages yet. Share what you see.
              </p>
            )}
            {messages.map((m) => {
              const isMine = m.authorId === viewerId;
              const delivered = m.deliveredTo;
              const expected = expectedRecipients(m, state.participants);
              const deliveredCount = delivered.filter((id) => expected.includes(id)).length;
              const targetLabel = m.target?.label ?? (m.markerId ? markers.find((mk) => mk.id === m.markerId)?.label : undefined);
              return (
                <div
                  key={m.id}
                  className={`message ${isMine ? 'mine' : ''} ${m.kind === 'request' ? 'message-request' : ''} ${m.priority === 'urgent' ? 'message-urgent' : ''}`}
                  data-testid={`message-${m.id}`}
                  data-message-id={m.id}
                  data-kind={m.kind}
                  data-priority={m.priority}
                  data-author-id={m.authorId}
                  data-author-name={m.authorName}
                  data-recipient-ids={m.recipientIds ? m.recipientIds.join(',') : ''}
                  data-status={m.status ?? ''}
                  data-marker-id={m.markerId ?? ''}
                >
                  <div className="message-head">
                    <strong className="message-author">{m.authorName}</strong>
                    <span className={`pill message-scope ${m.recipientIds ? 'scope-dm' : ''}`} data-testid={`message-scope-${m.id}`}>
                      {scopeLabel(m, state.participants)}
                    </span>
                    {m.kind === 'request' && <span className="pill">{m.status ?? 'open'} request</span>}
                    {m.priority === 'urgent' && <span className="pill pill-urgent">URGENT</span>}
                    <time className="muted" dateTime={new Date(m.timestamp).toISOString()} title={new Date(m.timestamp).toLocaleString()}>
                      {formatClock(m.timestamp)}
                    </time>
                  </div>
                  {m.text && <div className="message-text">{m.text}</div>}
                  {m.attachment && (
                    <img
                      className="message-attachment"
                      src={m.attachment.dataUrl}
                      alt={m.attachment.name ?? 'Attachment'}
                      data-testid={`message-attachment-${m.id}`}
                    />
                  )}
                  {(targetLabel || m.target?.latitude !== undefined) && (
                    <button
                      type="button"
                      className="message-target"
                      data-testid={`message-target-${m.id}`}
                      onClick={() => focusMessageTarget(m)}
                    >
                      Target: {targetLabel ?? `${m.target?.latitude?.toFixed(4)}, ${m.target?.longitude?.toFixed(4)}`}
                    </button>
                  )}
                  {isMine && (
                    <div
                      className="message-delivery"
                      data-testid={`message-delivery-${m.id}`}
                      data-delivered-count={deliveredCount}
                      data-expected-count={expected.length}
                      data-delivered-to={delivered.join(',')}
                    >
                      {deliveredCount === 0
                        ? `Sent · waiting for delivery (0/${expected.length})`
                        : `Delivered to ${deliveredCount}/${expected.length}: ${delivered
                            .map((id) => state.participants.find((p) => p.id === id)?.name ?? id)
                            .join(', ')}`}
                    </div>
                  )}
                </div>
              );
            })}
            <div ref={messageEndRef} />
          </div>

          {!closed && (
            <div className="composer" data-testid="composer">
              <div className="composer-row recipients" data-testid="composer-recipient-row">
                <button
                  type="button"
                  className={`chip ${recipients.length === 0 ? 'active' : ''}`}
                  aria-pressed={recipients.length === 0}
                  data-testid="recipient-everyone"
                  onClick={() => setRecipients([])}
                >
                  Everyone
                </button>
                {others.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`chip ${recipients.includes(p.id) ? 'active' : ''}`}
                    aria-pressed={recipients.includes(p.id)}
                    data-testid={`recipient-${p.id}`}
                    data-name={p.name}
                    onClick={() => toggleRecipient(p.id)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
              <div className="composer-context" data-testid="composer-recipients" data-recipient-ids={recipients.join(',')}>
                Sending to: <strong>{composerRecipientLabel}</strong>
              </div>
              <div className="composer-row options">
                <label>
                  <span className="sr-only">Message kind</span>
                  <select data-testid="message-kind" value={kind} onChange={(e) => setKind(e.target.value === 'request' ? 'request' : 'message')}>
                    <option value="message">Message</option>
                    <option value="request">Request</option>
                  </select>
                </label>
                <button
                  type="button"
                  className={`chip urgent-toggle ${urgent ? 'active urgent' : ''}`}
                  aria-pressed={urgent}
                  data-testid="message-urgent"
                  onClick={() => setUrgent((v) => !v)}
                >
                  Urgent
                </button>
                <label className="marker-target-select">
                  <span className="sr-only">Attach to marker</span>
                  <select data-testid="message-marker" value={targetMarkerId} onChange={(e) => setTargetMarkerId(e.target.value)}>
                    <option value="">No marker context</option>
                    {markers.map((mk) => (
                      <option key={mk.id} value={mk.id}>
                        {mk.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {attachment && (
                <div className="attachment-preview" data-testid="attachment-preview">
                  <img src={attachment.dataUrl} alt={attachment.name} />
                  <span>{attachment.name}</span>
                  <button type="button" className="btn btn-small" data-testid="attachment-clear" onClick={() => setAttachment(null)}>
                    Remove
                  </button>
                </div>
              )}
              <textarea
                ref={messageInputRef}
                className="message-input"
                aria-label="Message"
                placeholder={recipients.length ? 'Direct message…' : 'Message everyone…'}
                rows={2}
                data-testid="message-input"
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                onKeyDown={onComposerKeyDown}
              />
              <div className="composer-row send-row">
                <label className="file-label btn btn-small">
                  {attachmentBusy ? 'Preparing…' : 'Attach image'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/*"
                    data-testid="message-attachment-input"
                    onChange={(e) => void handleAttachmentChange(e)}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-primary btn-small"
                  data-testid="message-send"
                  disabled={busy || attachmentBusy}
                  onClick={() => void handleSend()}
                >
                  {busy ? 'Sending…' : 'Send'}
                </button>
              </div>
              <p className="muted hint">Enter sends · Shift+Enter adds a line. {FRESHNESS_RULES}.</p>
            </div>
          )}
        </div>
      )}

      <div className="incident-footer">
        {!closed && isOwner && (
          <button
            type="button"
            className="btn btn-danger btn-small"
            data-testid="incident-end"
            disabled={busy}
            onClick={() => void handleEnd()}
          >
            End incident
          </button>
        )}
        {!closed && !isOwner && (
          <button type="button" className="btn btn-small" data-testid="incident-leave" onClick={() => void handleLeave()}>
            Leave incident
          </button>
        )}
        {closed && (
          <button type="button" className="btn btn-small" data-testid="incident-home" onClick={handleHome}>
            Back to home
          </button>
        )}
        {!closed && (
          <span className="muted incident-conn" data-testid="incident-connection">
            {connection === 'connected' ? 'Live' : connection}
          </span>
        )}
      </div>
    </section>
  );
}
