import { useEffect, useState } from 'react';
import { FRESHNESS_LABELS, FRESHNESS_RULES, telemetryFreshness } from '../freshness';
import { useNow } from '../hooks/useNow';
import { socketClient, type SocketStatus } from '../socket/socket-client';
import { useFlagsStore } from '../store/flags.store';
import { useTelemetryStore } from '../store/telemetry.store';
import type { DeviceInfo } from '@cockpit/protocol';
import { deviceRowTestId } from '../testids';

/** One row per drone, with its dock folded in: this is what an operator thinks of as "a site". */
export function DeviceList() {
  const devices = useTelemetryStore((s) => s.devices);
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const select = useTelemetryStore((s) => s.select);
  const panTo = useTelemetryStore((s) => s.panTo);
  const data = useTelemetryStore((s) => s.data);
  const eventTime = useTelemetryStore((s) => s.eventTime);
  const liveBug = useFlagsStore((s) => s.bugs.includes('stale-telemetry-live'));
  const [socketStatus, setSocketStatus] = useState<SocketStatus>(socketClient.status);
  useEffect(() => socketClient.onStatus(setSocketStatus), []);
  const now = useNow(500);
  const docks = new Map<string, DeviceInfo>(devices.filter((d) => d.type === 'dock').map((d) => [d.id, d]));
  const drones = devices.filter((d) => d.type === 'drone');

  return (
    <section className="panel">
      <h2>Devices</h2>
      <ul className="device-list">
        {drones.map((drone) => {
          const dock = drone.dockId ? docks.get(drone.dockId) : undefined;
          const dd = data[drone.id];
          const dockData = dock ? data[dock.id] : undefined;
          const flight = dd?.flight_status?.flight_status;
          const dockStatus = dockData?.dock?.status;
          const fresh = telemetryFreshness(
            eventTime[drone.id]?.global_position,
            now,
            socketStatus === 'connected',
            liveBug,
          );
          return (
            <li
              key={drone.id}
              data-testid={deviceRowTestId(drone.id)}
              data-device-id={drone.id}
              data-selected={selected === drone.id ? 'true' : 'false'}
              data-freshness={fresh}
              className={`device-row ${selected === drone.id ? 'selected' : ''}`}
              role="button"
              tabIndex={0}
              aria-pressed={selected === drone.id}
              onClick={() => {
                select(drone.id);
                panTo(drone.id);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  select(drone.id);
                  panTo(drone.id);
                }
              }}
            >
              <div className="device-main">
                <span className="device-name">{drone.name}</span>
                {dock && <span className="device-sub">{dock.name}</span>}
              </div>
              <div className="device-pills">
                <span
                  className={`freshness freshness-${fresh} device-freshness`}
                  data-testid={`device-freshness-${drone.id}`}
                  data-freshness={fresh}
                  title={`Telemetry ${FRESHNESS_LABELS[fresh]} · ${FRESHNESS_RULES}`}
                >
                  <span className="freshness-dot" aria-hidden="true" />
                  {fresh}
                </span>
                {dock && <span className={`pill pill-${dockStatus ?? 'unknown'}`}>dock {dockStatus ?? '—'}</span>}
                <span className={`pill pill-${flight ?? 'unknown'}`}>{flight ?? '—'}</span>
              </div>
            </li>
          );
        })}
        {drones.length === 0 && <li className="muted">No drones yet — add one from the control dashboard</li>}
      </ul>
    </section>
  );
}
