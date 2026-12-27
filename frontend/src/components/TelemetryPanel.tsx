import { useEffect, useState } from 'react';
import type { CameraPayload, FreshnessState, PayloadTelemetry } from '@cockpit/protocol';
import { FRESHNESS_LABELS, FRESHNESS_RULES, ageText, telemetryFreshness } from '../freshness';
import { useNow } from '../hooks/useNow';
import { socketClient, type SocketStatus } from '../socket/socket-client';
import { useFlagsStore } from '../store/flags.store';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';

const WIND_DIRS = ['N/A', 'calm', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const LOW_BATTERY_PERCENT = 20;
const KNOWN_ATTRS = new Set(['heartbeat', 'global_position', 'attitude', 'battery', 'flight_status', 'alerts', 'video', 'camera', 'payload']);
const SEVERITY: Record<FreshnessState, number> = { live: 0, delayed: 1, stale: 2, unavailable: 3, disconnected: 4 };

function fmt(v: number | undefined, unit: string, digits = 1): string {
  return v === undefined || Number.isNaN(v) ? '—' : `${v.toFixed(digits)} ${unit}`;
}

function windLabel(dir: number | undefined): string {
  if (dir === undefined) return '';
  return WIND_DIRS[dir + 1] ?? '';
}

function displayValue(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(2);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v).slice(0, 80);
  } catch {
    return String(v);
  }
}

function FreshnessChip({ state, ageMs, testid }: { state: FreshnessState; ageMs?: number; testid?: string }) {
  return (
    <span
      className={`freshness freshness-${state}`}
      data-testid={testid}
      data-freshness={state}
      title={`${FRESHNESS_LABELS[state]}${ageMs !== undefined && Number.isFinite(ageMs) ? ` · ${ageText(ageMs)}` : ''} (${FRESHNESS_RULES})`}
    >
      {state}
      {ageMs !== undefined && Number.isFinite(ageMs) ? ` · ${ageText(ageMs)}` : ''}
    </span>
  );
}

export function TelemetryPanel() {
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const devices = useTelemetryStore((s) => s.devices);
  const data = useTelemetryStore((s) => s.data);
  const eventTime = useTelemetryStore((s) => s.eventTime);
  const bugs = useFlagsStore((s) => s.bugs);
  const liveEverythingBug = bugs.includes('stale-telemetry-live');
  const [socketStatus, setSocketStatus] = useState<SocketStatus>(socketClient.status);
  useEffect(() => socketClient.onStatus(setSocketStatus), []);
  const now = useNow(500);

  const device = devices.find((d) => d.id === selected);
  const droneId = device?.type === 'drone' ? device.id : device?.droneId;
  const dockId = device?.type === 'dock' ? device.id : device?.dockId;
  const drone = droneId ? data[droneId] : undefined;
  const dock = dockId ? data[dockId]?.dock : undefined;
  const pos = drone?.global_position;
  const wind = dock?.weather.wind;
  const status = drone?.flight_status?.flight_status ?? 'unknown';
  const connected = socketStatus === 'connected';

  const fresh = (deviceId: string | undefined, attr: string): { state: FreshnessState; age?: number } => {
    if (!deviceId) return { state: 'unavailable' };
    const t = eventTime[deviceId]?.[attr];
    const age = t === undefined ? undefined : now - t;
    return { state: telemetryFreshness(t, now, connected, liveEverythingBug), age };
  };

  const keyFreshness = ['global_position', 'battery', 'flight_status'].map((attr) => fresh(droneId, attr).state);
  let overall: FreshnessState;
  if (liveEverythingBug && drone && Object.keys(drone).length > 0) overall = 'live';
  else if (keyFreshness.every((s) => s === 'unavailable')) overall = 'unavailable';
  else overall = keyFreshness.reduce((worst, s) => (SEVERITY[s] > SEVERITY[worst] ? s : worst), 'live');

  const rows: Array<{
    label: string;
    value: string;
    testid: string;
    fresh: { state: FreshnessState; age?: number };
  }> = [
    { label: 'Battery', value: fmt(drone?.battery?.percent, '%', 0), testid: TESTIDS.telemetryBattery, fresh: fresh(droneId, 'battery') },
    { label: 'Altitude RLT', value: fmt(pos?.position.height, 'm'), testid: TESTIDS.telemetryAltRlt, fresh: fresh(droneId, 'global_position') },
    { label: 'Altitude AGL', value: fmt(pos?.position.height, 'm'), testid: TESTIDS.telemetryAltAgl, fresh: fresh(droneId, 'global_position') },
    { label: 'Altitude ASL', value: fmt(pos?.position.elevation, 'm'), testid: TESTIDS.telemetryAltAsl, fresh: fresh(droneId, 'global_position') },
    { label: 'H-Speed', value: fmt(pos?.speed.horizontal, 'm/s'), testid: TESTIDS.telemetryHSpeed, fresh: fresh(droneId, 'global_position') },
    { label: 'V-Speed', value: fmt(pos?.speed.vertical, 'm/s'), testid: TESTIDS.telemetryVSpeed, fresh: fresh(droneId, 'global_position') },
    { label: 'Heading', value: fmt(drone?.attitude?.yaw, '°', 0), testid: TESTIDS.telemetryHeading, fresh: fresh(droneId, 'attitude') },
    {
      label: 'Wind',
      value: wind ? `${windLabel(wind.direction)} ${wind.speed.toFixed(1)} m/s` : '—',
      testid: TESTIDS.telemetryWind,
      fresh: fresh(dockId, 'dock'),
    },
    { label: 'Dist. from home', value: fmt(pos?.home_position.distance, 'm', 0), testid: TESTIDS.telemetryHomeDistance, fresh: fresh(droneId, 'global_position') },
  ];

  const camera = drone?.camera as CameraPayload | undefined;
  const cameraFresh = fresh(droneId, 'camera');
  const payload = drone?.payload as PayloadTelemetry | undefined;
  const payloadFresh = fresh(droneId, 'payload');
  const payloadFields = payload && typeof payload === 'object' && payload.fields ? payload.fields : {};
  const unknownAttrs = drone
    ? Object.entries(drone).filter(([key]) => !KNOWN_ATTRS.has(key))
    : [];

  const battery = drone?.battery?.percent;
  const inAir = drone?.flight_status?.in_air === true || status === 'taking_off' || status === 'in_flight' || status === 'landing';
  const lowBattery = battery !== undefined && inAir && battery <= LOW_BATTERY_PERCENT;

  return (
    <section className="panel drone-detail" data-testid="drone-detail" data-drone-id={droneId ?? ''}>
      <h2 className="panel-title">
        <span>Drone Detail{device ? ` — ${device.name}` : ''}</span>
        <span className={`pill pill-${status}`} data-testid={TESTIDS.statusFlight}>
          {status}
        </span>
      </h2>
      <div className="drone-detail-top">
        <div className="drone-overall-freshness">
          <span className="muted">Telemetry</span>
          <FreshnessChip state={overall} testid="drone-freshness" />
        </div>
        <span className="muted drone-rules" title={FRESHNESS_RULES}>{FRESHNESS_RULES}</span>
      </div>

      {lowBattery && (
        <div className="drone-warning" data-testid="drone-warning-low-battery" role="status">
          <strong>Low battery — return to dock soon.</strong>{' '}
          <span data-testid="drone-warning-low-battery-value">{battery?.toFixed(1)}% remaining</span>{' '}
          <FreshnessChip state={fresh(droneId, 'battery').state} ageMs={fresh(droneId, 'battery').age} />
        </div>
      )}
      {!lowBattery && battery !== undefined && battery <= 35 && inAir && (
        <div className="drone-notice" data-testid="drone-warning-battery">
          Battery at {battery.toFixed(0)}% — plan the return.
        </div>
      )}
      {!device && <p className="muted">Select a drone to see its telemetry.</p>}

      {device && (
        <>
          <h3>Position</h3>
          <div className="drone-position" data-testid="drone-position">
            <div>
              <span className="muted">Latitude</span>
              <strong data-testid="drone-lat">{pos ? pos.position.latitude.toFixed(5) : '—'}</strong>
            </div>
            <div>
              <span className="muted">Longitude</span>
              <strong data-testid="drone-lon">{pos ? pos.position.longitude.toFixed(5) : '—'}</strong>
            </div>
            <div>
              <span className="muted">Camera</span>
              <strong data-testid="drone-camera">
                {camera ? `${Math.round(camera.heading)}° · ${Math.round(camera.fov)}° FOV` : '—'}
              </strong>
            </div>
          </div>
          <div className="position-freshness">
            <FreshnessChip state={fresh(droneId, 'global_position').state} ageMs={fresh(droneId, 'global_position').age} testid="drone-position-freshness" />
            {camera?.target && (
              <span className="muted" data-testid="drone-camera-target">
                looking at {camera.target.latitude.toFixed(5)}, {camera.target.longitude.toFixed(5)}
              </span>
            )}
          </div>

          <h3>Telemetry</h3>
          <dl className="telemetry">
            {rows.map((r) => (
              <div key={r.testid} className="telemetry-row">
                <dt>{r.label}</dt>
                <dd data-testid={r.testid}>{r.value}</dd>
                <FreshnessChip state={r.fresh.state} ageMs={r.fresh.age} testid={`${r.testid}-freshness`} />
              </div>
            ))}
          </dl>

          <div className="telemetry-extra" data-testid="dynamic-telemetry">
            <h3>
              Reported fields
              <FreshnessChip state={payloadFresh.state} ageMs={payloadFresh.age} testid="payload-freshness" />
            </h3>
            {Object.keys(payloadFields).length === 0 && unknownAttrs.length === 0 && (
              <p className="muted" data-testid="dynamic-telemetry-empty">No additional fields reported.</p>
            )}
            <dl className="telemetry">
              {Object.entries(payloadFields).map(([key, value]) => (
                <div key={key} className="telemetry-row" data-testid={`dynamic-field-${key}`} data-key={key}>
                  <dt>{key.replace(/_/g, ' ')}</dt>
                  <dd>{displayValue(value)}</dd>
                </div>
              ))}
              {unknownAttrs.map(([key, value]) => {
                const fields =
                  value && typeof value === 'object' && 'fields' in (value as Record<string, unknown>)
                    ? (value as { fields?: Record<string, unknown> }).fields
                    : undefined;
                if (fields && typeof fields === 'object') {
                  return Object.entries(fields).map(([fieldKey, fieldValue]) => (
                    <div key={`${key}-${fieldKey}`} className="telemetry-row" data-testid={`dynamic-field-${fieldKey}`} data-key={fieldKey}>
                      <dt>{fieldKey.replace(/_/g, ' ')}</dt>
                      <dd>{displayValue(fieldValue)}</dd>
                    </div>
                  ));
                }
                return (
                  <div key={key} className="telemetry-row" data-testid={`dynamic-field-${key}`} data-key={key}>
                    <dt>{key.replace(/_/g, ' ')}</dt>
                    <dd>{displayValue(value)}</dd>
                  </div>
                );
              })}
            </dl>
          </div>
        </>
      )}
    </section>
  );
}
