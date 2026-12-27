import { Router } from 'express';
import { FAULT_KINDS } from '@cockpit/protocol';
import type { AddDroneRequest, Command, DynamicFieldValue, FaultKind, FaultRequest, SimControl, VideoControl } from '@cockpit/protocol';
import type { FaultController } from './faults.js';
import type { SimClient } from './sim-client.js';
import type { VideoController } from './video.js';

export interface ControlHooks {
  /** Called for simulator / environment events worth keeping in incident history. */
  onEvent?: (kind: string, payload: Record<string, unknown>) => void;
}

export function controlRouter(sim: SimClient, video: VideoController, faults: FaultController, hooks: ControlHooks = {}): Router {
  const r = Router();
  const note = (kind: string, payload: Record<string, unknown>) => hooks.onEvent?.(kind, payload);

  const proxy = async (res: import('express').Response, fn: () => Promise<unknown>) => {
    try {
      res.json(await fn());
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  };

  r.get('/state', (_req, res) => proxy(res, () => sim.state()));

  r.post('/sim', (req, res) => {
    const body = req.body as SimControl;
    if (!['start', 'stop', 'reset'].includes(body?.action)) {
      return res.status(400).json({ error: 'action must be start, stop or reset' });
    }
    return proxy(res, async () => {
      const state = await sim.control(body);
      note('simulator.control', { action: body.action, speed: body.speed });
      return state;
    });
  });

  r.post('/command', (req, res) => {
    const body = req.body as Command;
    if (typeof body?.deviceId !== 'string' || !['takeoff', 'land'].includes(body?.type)) {
      return res.status(400).json({ error: 'deviceId and type (takeoff|land) are required' });
    }
    return proxy(res, async () => {
      const ack = await sim.command(body);
      note('drone.command', { deviceId: body.deviceId, type: body.type, ok: ack.ok, error: ack.error });
      return ack;
    });
  });

  r.post('/drones', (req, res) => {
    const body = (req.body ?? {}) as AddDroneRequest;
    return proxy(res, async () => {
      const added = await sim.addDrone(body);
      note('drone.added', { droneId: added.drone.id, name: added.drone.name });
      return added;
    });
  });

  r.delete('/drones/:id', (req, res) =>
    proxy(res, async () => {
      await video.stop(req.params.id).catch(() => undefined);
      const removed = await sim.removeDrone(req.params.id);
      note('drone.removed', { droneId: req.params.id, ok: removed.ok });
      return removed;
    })
  );

  r.post('/video', async (req, res) => {
    const body = req.body as VideoControl;
    if (!['start', 'stop'].includes(body?.action)) {
      return res.status(400).json({ error: 'action must be start or stop' });
    }
    try {
      const devices = await sim.devices();
      const targets = devices
        .filter((d) => d.type === 'drone')
        .filter((d) => !body.deviceId || d.id === body.deviceId);
      if (targets.length === 0) return res.status(404).json({ error: 'no such drone' });
      for (const d of targets) {
        if (body.action === 'start') await video.start(d.id);
        else await video.stop(d.id);
      }
      note('video.control', { action: body.action, deviceId: body.deviceId ?? 'all' });
      res.json({ ok: true, devices: targets.map((d) => ({ id: d.id, enabled: video.isEnabled(d.id) })) });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  r.get('/fault', (_req, res) => res.json({ faults: faults.list() }));

  r.post('/fault', async (req, res) => {
    const body = req.body as FaultRequest;
    if (!FAULT_KINDS.includes(body?.kind)) {
      return res.status(400).json({ error: `kind must be one of ${FAULT_KINDS.join(', ')}` });
    }
    try {
      res.json({ faults: await faults.apply(body) });
      note('fault.injected', { kind: body.kind, deviceId: body.deviceId, seconds: body.seconds, value: body.value });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  r.post('/telemetry-schema', async (req, res) => {
    const fields = req.body?.fields;
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) {
      return res.status(400).json({ error: 'fields object is required' });
    }
    return proxy(res, async () => {
      const result = await sim.setTelemetrySchema(fields as Record<string, DynamicFieldValue>);
      note('telemetry.schema', { fields: Object.keys(result.fields) });
      return result;
    });
  });

  r.delete('/fault', async (_req, res) => {
    const cleared = await faults.clear();
    note('fault.cleared', {});
    res.json({ faults: cleared });
  });
  r.delete('/fault/:kind', async (req, res) => {
    const kind = req.params.kind as FaultKind;
    if (!FAULT_KINDS.includes(kind)) return res.status(400).json({ error: 'unknown fault kind' });
    res.json({ faults: await faults.clear(kind, typeof req.query.deviceId === 'string' ? req.query.deviceId : undefined) });
  });

  return r;
}

