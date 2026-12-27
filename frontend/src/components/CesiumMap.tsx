import { useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { FRESHNESS_LIVE_MS, FRESHNESS_STALE_MS } from '@cockpit/protocol';
import type { CameraPayload, DeviceInfo, FreshnessState, IncidentMarker } from '@cockpit/protocol';
import { config, type MapTerrain, type MapTiles } from '../config';
import { participantFreshness } from '../freshness';
import { useTelemetryStore, type TelemetryState } from '../store/telemetry.store';
import { useIncidentStore, type IncidentStoreState } from '../store/incident.store';
import { bugOn } from '../store/flags.store';
import { socketClient } from '../socket/socket-client';
import { TESTIDS } from '../testids';

const HOME_FLY_HEIGHT_M = 1500;
const PAN_MIN_HEIGHT_M = 400;
const FOCUS_HEIGHT_M = 700;

/* Cockpit palette (libs/shared/configs/colors.ts) */
const COLOR_TRACK = Cesium.Color.fromCssColorString('#6D8AD3');
const COLOR_SITE = Cesium.Color.fromCssColorString('#f16722');
const COLOR_FOV = Cesium.Color.fromCssColorString('#6d8ad3');
const COLOR_FOV_DELAYED = Cesium.Color.fromCssColorString('#fdb022');
const COLOR_FOV_STALE = Cesium.Color.fromCssColorString('#f16722');
const COLOR_FRESH_DELAYED = Cesium.Color.fromCssColorString('#fdb022');
const COLOR_FRESH_STALE = Cesium.Color.fromCssColorString('#f16722');
const COLOR_FRESH_DISCONNECTED = Cesium.Color.fromCssColorString('#8b93a7');
const COLOR_PENDING = Cesium.Color.fromCssColorString('#92a7de');

/* Cockpit map assets (apps/cockpit/public/assets), copied into public/assets. */
const DOCK_ICON = {
  onlineSelected: 'assets/docks/online-selected-dock.svg',
  onlineUnselected: 'assets/docks/online-unselected-dock.svg',
  offlineSelected: 'assets/docks/offline-selected-dock.svg',
  offlineUnselected: 'assets/docks/offline-unselected-dock.svg',
};
const DRONE_MODEL = { selected: 'assets/models/drone-model.glb', unselected: 'assets/models/unSelected-drone.glb' };
/* DEFAULT_DRONE_MODEL_STYLE in libs/shared/map devices-entities-sytles.ts */
const DRONE_MODEL_STYLE = { minimumPixelSize: 86, maximumScale: 300, scale: 1.0 };
const DOCK_SCALE_BY_DISTANCE = new Cesium.NearFarScalar(500, 0.9, 8000, 0.4);
const STALE_AFTER_MS = 5000;
/* Height reference: dotted drop line to the ground plus a height label beside the device. */
const HEIGHT_LINE_MATERIAL = new Cesium.PolylineDashMaterialProperty({
  color: Cesium.Color.WHITE.withAlpha(0.8),
  gapColor: Cesium.Color.TRANSPARENT,
  dashLength: 10,
});
const MIN_HEIGHT_LINE_M = 0.5;
/* Camera pitch for the 2D (top-down) and 3D (oblique) views. */
const PITCH_2D = -Cesium.Math.PI_OVER_TWO;
const PITCH_3D = Cesium.Math.toRadians(-45);
export type MapView = '2d' | '3d';

const INCIDENT_PREFIX = 'incident:';
const FOV_PREFIX = 'fov:';
const SITE_ID = `${INCIDENT_PREFIX}site`;
const PENDING_ID = `${INCIDENT_PREFIX}pending`;
const markerEntityId = (id: string) => `${INCIDENT_PREFIX}marker:${id}`;
const participantEntityId = (id: string) => `${INCIDENT_PREFIX}participant:${id}`;
const fovEntityId = (id: string) => `${FOV_PREFIX}${id}`;

function pinDataUrl(color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="38" viewBox="0 0 28 38"><path d="M14 1C7 1 1.5 6.5 1.5 13.3 1.5 22.8 14 37 14 37s12.5-14.2 12.5-23.7C26.5 6.5 21 1 14 1z" fill="${color}" stroke="#ffffff" stroke-width="2"/><circle cx="14" cy="13" r="5" fill="#111113"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const pinCache = new Map<string, string>();
function pin(color: string): string {
  let url = pinCache.get(color);
  if (!url) {
    url = pinDataUrl(color);
    pinCache.set(color, url);
  }
  return url;
}

/** Destination on the sphere from a start point, bearing (degrees) and distance (m). */
function geodesicDestination(lat: number, lon: number, bearingDeg: number, distM: number): { latitude: number; longitude: number } {
  const R = 6_371_000;
  const bearing = (bearingDeg * Math.PI) / 180;
  const lat1 = (lat * Math.PI) / 180;
  const lon1 = (lon * Math.PI) / 180;
  const angular = distM / R;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing));
  const lon2 =
    lon1 +
    Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2));
  return { latitude: (lat2 * 180) / Math.PI, longitude: (lon2 * 180) / Math.PI };
}

function dockIcon(online: boolean, selected: boolean): string {
  if (online) return selected ? DOCK_ICON.onlineSelected : DOCK_ICON.onlineUnselected;
  return selected ? DOCK_ICON.offlineSelected : DOCK_ICON.offlineUnselected;
}

function droneOrientation(lon: number, lat: number, alt: number, headingDeg: number): Cesium.Quaternion {
  const position = Cesium.Cartesian3.fromDegrees(lon, lat, alt);
  const hpr = new Cesium.HeadingPitchRoll(Cesium.Math.toRadians(headingDeg), 0, 0);
  return Cesium.Transforms.headingPitchRollQuaternion(position, hpr);
}

function createImageryProvider(kind: MapTiles): Cesium.UrlTemplateImageryProvider {
  if (kind === 'osm') {
    return new Cesium.UrlTemplateImageryProvider({
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      credit: '© OpenStreetMap contributors',
    });
  }
  return new Cesium.UrlTemplateImageryProvider({
    url: 'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    credit: 'Google',
  });
}

async function applyTerrain(viewer: Cesium.Viewer, kind: MapTerrain): Promise<void> {
  if (kind !== 'world') return;
  try {
    if (config.ionToken) Cesium.Ion.defaultAccessToken = config.ionToken;
    const terrain = await Cesium.createWorldTerrainAsync();
    if (viewer.isDestroyed()) return;
    viewer.scene.terrainProvider = terrain;
    viewer.scene.globe.depthTestAgainstTerrain = true;
    viewer.scene.requestRender();
  } catch (e) {
    // Keep the flat ellipsoid so the map still works offline or without Cesium ion access.
    console.warn('[map] Cesium World Terrain unavailable, using flat terrain', e);
  }
}

/** Ground height (m, ellipsoid) under a point, from the loaded globe tiles; remembers the last value per key. */
function groundHeight(viewer: Cesium.Viewer, cache: Map<string, number>, key: string, lon: number, lat: number): number {
  const h = viewer.scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
  if (h !== undefined && Number.isFinite(h)) cache.set(key, h);
  return cache.get(key) ?? 0;
}

/** Viewer options mirrored from the monorepo's cesium-map-service defaults. */
function viewerOptions(): Cesium.Viewer.ConstructorOptions {
  return {
    animation: false,
    timeline: false,
    homeButton: false,
    infoBox: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    fullscreenButton: false,
    shouldAnimate: false,
    sceneMode: Cesium.SceneMode.SCENE3D,
    selectionIndicator: false,
    useBrowserRecommendedResolution: true,
    baseLayerPicker: false,
    requestRenderMode: true,
    maximumRenderTimeChange: Infinity,
    scene3DOnly: true,
    showRenderLoopErrors: false,
    targetFrameRate: 30,
    geocoder: false,
    orderIndependentTranslucency: false,
    msaaSamples: 1,
    skyAtmosphere: false,
    skyBox: false,
    shadows: false,
    contextOptions: {
      allowTextureFilterAnisotropic: false,
      webgl: { powerPreference: 'high-performance', alpha: false, failIfMajorPerformanceCaveat: false },
    },
    baseLayer: new Cesium.ImageryLayer(createImageryProvider(config.mapTiles)),
  };
}

function tuneScene(viewer: Cesium.Viewer): void {
  const { scene } = viewer;
  scene.terrainProvider = new Cesium.EllipsoidTerrainProvider();
  scene.globe.tileCacheSize = 1000;
  scene.globe.maximumScreenSpaceError = 2;
  scene.highDynamicRange = false;
  scene.fog.enabled = false;
  scene.globe.enableLighting = false;
  scene.globe.showGroundAtmosphere = false;
  if (scene.sun) scene.sun.show = false;
  if (scene.moon) scene.moon.show = false;
  const ctrl = scene.screenSpaceCameraController;
  ctrl.minimumZoomDistance = 20;
  ctrl.maximumZoomDistance = 50000;
  ctrl.enableLook = false;
}

const trackId = (id: string) => `track:${id}`;
const heightLineId = (id: string) => `hline:${id}`;
const heightLabelId = (id: string) => `hlabel:${id}`;
const DERIVED_PREFIXES = ['track:', 'hline:', 'hlabel:'];

/** Device id an entity belongs to (strips track/height-line/height-label prefixes). */
function ownerId(entityId: string): string {
  const prefix = DERIVED_PREFIXES.find((p) => entityId.startsWith(p));
  return prefix ? entityId.slice(prefix.length) : entityId;
}

function formatHeight(m: number): string {
  return `${Math.round(m)} m`;
}

/** Freshness of a device's position for map labels. Mirrors the telemetry panel, including the stale-telemetry-live bug. */
function deviceFreshness(deviceId: string): FreshnessState {
  const tel = useTelemetryStore.getState();
  const t = tel.eventTime[deviceId]?.global_position;
  if (t === undefined) return 'unavailable';
  if (bugOn('stale-telemetry-live')) return 'live';
  if (socketClient.status !== 'connected') return 'disconnected';
  const age = Date.now() - t;
  if (age <= FRESHNESS_LIVE_MS) return 'live';
  if (age <= FRESHNESS_STALE_MS) return 'delayed';
  return 'stale';
}

function freshnessLabelColor(state: FreshnessState): Cesium.Color {
  if (state === 'delayed') return COLOR_FRESH_DELAYED;
  if (state === 'stale') return COLOR_FRESH_STALE;
  if (state === 'disconnected') return COLOR_FRESH_DISCONNECTED;
  if (state === 'unavailable') return Cesium.Color.WHITE.withAlpha(0.6);
  return Cesium.Color.WHITE;
}

/** Dotted line from `top` straight down to `groundH`, plus a height label beside `top`. Hidden when on the ground. */
function syncHeightReference(
  viewer: Cesium.Viewer,
  deviceId: string,
  lon: number,
  lat: number,
  topH: number,
  groundH: number,
  labelText: string,
): void {
  const line = viewer.entities.getOrCreateEntity(heightLineId(deviceId));
  if (!line.polyline) {
    line.polyline = new Cesium.PolylineGraphics({ width: 1.5, material: HEIGHT_LINE_MATERIAL, arcType: Cesium.ArcType.NONE });
  }
  line.polyline.positions = new Cesium.ConstantProperty(Cesium.Cartesian3.fromDegreesArrayHeights([lon, lat, topH, lon, lat, groundH]));
  line.show = topH - groundH > MIN_HEIGHT_LINE_M;

  const label = viewer.entities.getOrCreateEntity(heightLabelId(deviceId));
  if (!label.label) {
    label.label = new Cesium.LabelGraphics({
      font: '12px Inter, sans-serif',
      fillColor: Cesium.Color.WHITE,
      showBackground: true,
      backgroundColor: Cesium.Color.fromCssColorString('#1e1e20').withAlpha(0.8),
      backgroundPadding: new Cesium.Cartesian2(6, 3),
      horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
      verticalOrigin: Cesium.VerticalOrigin.CENTER,
      pixelOffset: new Cesium.Cartesian2(30, 0),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
  }
  label.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(lon, lat, topH));
  label.label.text = new Cesium.ConstantProperty(labelText);
}

function panToDevice(viewer: Cesium.Viewer, state: TelemetryState, lastSeq: { current: number }, ground: Map<string, number>): void {
  const req = state.panRequest;
  if (!req || req.seq === lastSeq.current) return;
  lastSeq.current = req.seq;
  const dd = state.data[req.deviceId];
  const pos = dd?.global_position?.position;
  const dock = dd?.dock?.dock_location;
  const target = pos
    ? { lon: pos.longitude, lat: pos.latitude }
    : dock
      ? { lon: dock.longitude, lat: dock.latitude }
      : null;
  if (!target) return;
  const groundH = groundHeight(viewer, ground, `pan:${req.deviceId}`, target.lon, target.lat);
  const height = Math.max(viewer.camera.positionCartographic.height, groundH + PAN_MIN_HEIGHT_M);
  viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(target.lon, target.lat, height),
    orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
    duration: 0.8,
  });
}

function syncEntities(
  viewer: Cesium.Viewer,
  state: TelemetryState,
  flownHome: { current: boolean },
  ground: Map<string, number>,
): void {
  const byId = new Map<string, DeviceInfo>(state.devices.map((d) => [d.id, d]));

  for (const device of state.devices) {
    const dd = state.data[device.id];

    if (device.type === 'dock') {
      const loc = dd?.dock?.dock_location;
      if (!loc) continue;
      const entity = viewer.entities.getOrCreateEntity(device.id);
      // Docks stand on the ground; their reported altitude is shown in the height label.
      const dockGround = groundHeight(viewer, ground, device.id, loc.longitude, loc.latitude);
      entity.position = new Cesium.ConstantPositionProperty(
        Cesium.Cartesian3.fromDegrees(loc.longitude, loc.latitude, dockGround),
      );
      syncHeightReference(viewer, device.id, loc.longitude, loc.latitude, dockGround, dockGround, `${formatHeight(loc.altitude)} ASL`);
      const online = Date.now() - (dd?.heartbeat?.device_heartbeat_timestamp ?? 0) < STALE_AFTER_MS;
      const dockSelected = byId.get(device.droneId ?? '')?.id === state.selectedDeviceId;
      if (!entity.billboard) {
        entity.billboard = new Cesium.BillboardGraphics({
          width: 44,
          height: 44,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          scaleByDistance: DOCK_SCALE_BY_DISTANCE,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
        entity.label = new Cesium.LabelGraphics({
          text: device.name,
          font: '13px Inter, sans-serif',
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: Cesium.VerticalOrigin.TOP,
          pixelOffset: new Cesium.Cartesian2(0, 24),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
      }
      entity.billboard!.image = new Cesium.ConstantProperty(dockIcon(online, dockSelected));
      if (!flownHome.current) {
        flownHome.current = true;
        viewer.camera.flyTo({
          destination: Cesium.Cartesian3.fromDegrees(loc.longitude, loc.latitude, dockGround + HOME_FLY_HEIGHT_M),
          duration: 1.5,
        });
      }
      continue;
    }

    const pos = dd?.global_position?.position;
    if (!pos) continue;
    const selected = state.selectedDeviceId === device.id;
    const status = dd?.flight_status?.flight_status ?? '';
    const heading = dd?.attitude?.yaw ?? 0;
    // Heights are drawn relative to the ground at the take-off point: take-off ASL maps to that ground.
    const home = dd?.global_position?.home_position;
    const homeGround = home ? groundHeight(viewer, ground, `home:${device.id}`, home.longitude, home.latitude) : 0;
    const offset = homeGround - (pos.elevation - pos.height);
    const droneH = pos.elevation + offset;
    const groundBelow = groundHeight(viewer, ground, `below:${device.id}`, pos.longitude, pos.latitude);
    const entity = viewer.entities.getOrCreateEntity(device.id);
    entity.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(pos.longitude, pos.latitude, droneH));
    entity.orientation = new Cesium.ConstantProperty(droneOrientation(pos.longitude, pos.latitude, droneH, heading));
    syncHeightReference(viewer, device.id, pos.longitude, pos.latitude, droneH, groundBelow, formatHeight(pos.height));
    if (!entity.model) {
      entity.model = new Cesium.ModelGraphics({
        scale: DRONE_MODEL_STYLE.scale,
        minimumPixelSize: DRONE_MODEL_STYLE.minimumPixelSize,
        maximumScale: DRONE_MODEL_STYLE.maximumScale,
        heightReference: Cesium.HeightReference.NONE,
      });
      entity.label = new Cesium.LabelGraphics({
        font: '13px Inter, sans-serif',
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 2,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: Cesium.VerticalOrigin.TOP,
        pixelOffset: new Cesium.Cartesian2(0, 28),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    }
    entity.model!.uri = new Cesium.ConstantProperty(selected ? DRONE_MODEL.selected : DRONE_MODEL.unselected);
    const fresh = deviceFreshness(device.id);
    const suffix = fresh === 'live' ? '' : ` · ${fresh}`;
    entity.label!.text = new Cesium.ConstantProperty(`${device.name} ${status}${suffix}`.trim());
    entity.label!.fillColor = new Cesium.ConstantProperty(freshnessLabelColor(fresh));

    const track = state.track[device.id];
    if (track && track.length >= 2) {
      const line = viewer.entities.getOrCreateEntity(trackId(device.id));
      const positions = Cesium.Cartesian3.fromDegreesArrayHeights(track.flatMap(([lon, lat, asl]) => [lon, lat, asl + offset]));
      if (!line.polyline) {
        line.polyline = new Cesium.PolylineGraphics({ width: 2, material: COLOR_TRACK });
      }
      line.polyline.positions = new Cesium.ConstantProperty(positions);
    }
  }

  for (const entity of viewer.entities.values.slice()) {
    const id = String(entity.id);
    if (id.startsWith(INCIDENT_PREFIX) || id.startsWith(FOV_PREFIX)) continue;
    if (!byId.has(ownerId(id))) viewer.entities.remove(entity);
  }

  viewer.scene.requestRender();
}

/* ----------------------------- incident layer ---------------------------- */

const GRID_LABEL_FONT = '12px Inter, sans-serif';

function labelGraphics(
  text: string,
  options: { color?: Cesium.Color; offsetY?: number; verticalOrigin?: Cesium.VerticalOrigin; background?: boolean } = {},
): Cesium.LabelGraphics {
  return new Cesium.LabelGraphics({
    text,
    font: GRID_LABEL_FONT,
    fillColor: options.color ?? Cesium.Color.WHITE,
    outlineColor: Cesium.Color.BLACK,
    outlineWidth: 2,
    style: Cesium.LabelStyle.FILL_AND_OUTLINE,
    verticalOrigin: options.verticalOrigin ?? Cesium.VerticalOrigin.BOTTOM,
    pixelOffset: new Cesium.Cartesian2(0, options.offsetY ?? -14),
    showBackground: options.background ?? false,
    backgroundColor: Cesium.Color.fromCssColorString('#111113').withAlpha(0.82),
    backgroundPadding: new Cesium.Cartesian2(6, 3),
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
  });
}

function syncIncidentLayer(viewer: Cesium.Viewer, inc: IncidentStoreState, tel: TelemetryState): void {
  const keep = new Set<string>();
  const incident = inc.state;
  const now = inc.now;

  if (incident?.location) {
    const loc = incident.location;
    const entity = viewer.entities.getOrCreateEntity(SITE_ID);
    keep.add(SITE_ID);
    entity.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(loc.longitude, loc.latitude, 0));
    entity.point = new Cesium.PointGraphics({
      pixelSize: 14,
      color: COLOR_SITE,
      outlineColor: Cesium.Color.WHITE,
      outlineWidth: 2,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    entity.billboard = undefined;
    entity.polygon = undefined;
    entity.label = labelGraphics(`Incident site · ${loc.label}`, {
      color: Cesium.Color.WHITE,
      offsetY: -16,
      background: true,
    });
  }

  for (const marker of incident?.markers ?? []) {
    const id = markerEntityId(marker.id);
    keep.add(id);
    const entity = viewer.entities.getOrCreateEntity(id);
    const selected = inc.selectedMarkerId === marker.id;
    entity.position = new Cesium.ConstantPositionProperty(
      Cesium.Cartesian3.fromDegrees(marker.longitude, marker.latitude, 0),
    );
    entity.point = undefined;
    entity.billboard = new Cesium.BillboardGraphics({
      image: pin(marker.color),
      width: selected ? 34 : 28,
      height: selected ? 46 : 38,
      verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    entity.label = labelGraphics(`${marker.type === 'area' ? 'Area' : 'Marker'} · ${marker.label}`, {
      color: selected ? COLOR_PENDING : Cesium.Color.WHITE,
      offsetY: selected ? -48 : -42,
      background: selected,
    });
    if (marker.type === 'area') {
      const color = Cesium.Color.fromCssColorString(marker.color);
      entity.ellipse = new Cesium.EllipseGraphics({
        semiMajorAxis: marker.radius,
        semiMinorAxis: marker.radius,
        material: color.withAlpha(selected ? 0.28 : 0.18),
        outline: true,
        outlineColor: color.withAlpha(0.9),
        outlineWidth: 2,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        height: 0,
      });
    } else {
      entity.ellipse = undefined;
    }
  }

  for (const p of incident?.participants ?? []) {
    if (p.latitude === undefined || p.longitude === undefined) continue;
    const id = participantEntityId(p.id);
    keep.add(id);
    const entity = viewer.entities.getOrCreateEntity(id);
    const fresh = participantFreshness(p, now);
    const color = Cesium.Color.fromCssColorString(
      fresh === 'live' ? p.color : fresh === 'delayed' ? '#fdb022' : fresh === 'stale' ? '#f16722' : '#8b93a7',
    );
    const isMe = p.id === incident?.viewerId;
    entity.position = new Cesium.ConstantPositionProperty(
      Cesium.Cartesian3.fromDegrees(p.longitude, p.latitude, 0),
    );
    entity.billboard = undefined;
    entity.polygon = undefined;
    entity.point = new Cesium.PointGraphics({
      pixelSize: isMe ? 12 : 10,
      color,
      outlineColor: fresh === 'live' ? Cesium.Color.WHITE : color,
      outlineWidth: fresh === 'live' ? 2 : 1,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    entity.label = labelGraphics(
      `Team · ${p.name}${isMe ? ' (you)' : ''}${fresh === 'live' ? '' : ` · ${fresh}`}`,
      {
        color,
        offsetY: 10,
        verticalOrigin: Cesium.VerticalOrigin.TOP,
        background: fresh !== 'live',
      },
    );
  }

  if (inc.pendingPoint) {
    const { latitude, longitude } = inc.pendingPoint;
    keep.add(PENDING_ID);
    const entity = viewer.entities.getOrCreateEntity(PENDING_ID);
    entity.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(longitude, latitude, 0));
    entity.billboard = undefined;
    entity.polygon = undefined;
    entity.ellipse = undefined;
    entity.point = new Cesium.PointGraphics({
      pixelSize: 14,
      color: COLOR_PENDING,
      outlineColor: Cesium.Color.WHITE,
      outlineWidth: 3,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    entity.label = labelGraphics(`Selected · ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`, {
      color: Cesium.Color.WHITE,
      offsetY: -16,
      background: true,
    });
  }

  // Drone camera field of view (selected drone is brighter).
  for (const device of tel.devices) {
    if (device.type !== 'drone') continue;
    const dd = tel.data[device.id];
    const pos = dd?.global_position?.position;
    const camera = dd?.camera as CameraPayload | undefined;
    if (!pos || !camera) continue;
    const id = fovEntityId(device.id);
    keep.add(id);
    const entity = viewer.entities.getOrCreateEntity(id);
    const selected = tel.selectedDeviceId === device.id;
    const radius = camera.target?.distance && camera.target.distance > 4 ? Math.min(2000, camera.target.distance) : 35;
    const fov = Math.min(170, Math.max(5, camera.fov || 60));
    const coords: number[] = [pos.longitude, pos.latitude];
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const bearing = camera.heading - fov / 2 + (fov * i) / steps;
      const dest = geodesicDestination(pos.latitude, pos.longitude, bearing, radius);
      coords.push(dest.longitude, dest.latitude);
    }
    const fresh = deviceFreshness(device.id);
    const color = fresh === 'delayed' ? COLOR_FOV_DELAYED : fresh === 'stale' || fresh === 'disconnected' ? COLOR_FOV_STALE : COLOR_FOV;
    entity.position = undefined;
    entity.label = undefined;
    entity.point = undefined;
    entity.billboard = undefined;
    entity.ellipse = undefined;
    entity.polygon = new Cesium.PolygonGraphics({
      hierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(coords)),
      material: color.withAlpha(selected ? 0.22 : 0.1),
      outline: true,
      outlineColor: color.withAlpha(selected ? 0.9 : 0.5),
      outlineWidth: 2,
    });
  }

  for (const entity of viewer.entities.values.slice()) {
    const id = String(entity.id);
    if ((id.startsWith(INCIDENT_PREFIX) || id.startsWith(FOV_PREFIX)) && !keep.has(id)) viewer.entities.remove(entity);
  }
  viewer.scene.requestRender();
}

function flyToPoint(viewer: Cesium.Viewer, ground: Map<string, number>, lat: number, lon: number, key: string): void {
  const groundH = groundHeight(viewer, ground, `focus:${key}`, lon, lat);
  const currentHeight = viewer.camera.positionCartographic.height;
  const height = Math.max(groundH + FOCUS_HEIGHT_M, Math.min(currentHeight, 2500));
  viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(lon, lat, height),
    orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
    duration: 0.7,
  });
}

function applyFocus(
  viewer: Cesium.Viewer,
  inc: IncidentStoreState,
  tel: TelemetryState,
  ground: Map<string, number>,
  lastSeq: { current: number },
): void {
  const focus = inc.focus;
  if (!focus || focus.seq === lastSeq.current) return;
  lastSeq.current = focus.seq;
  let target: { latitude: number; longitude: number; key: string } | null = null;
  if (typeof focus.latitude === 'number' && typeof focus.longitude === 'number') {
    target = { latitude: focus.latitude, longitude: focus.longitude, key: String(focus.seq) };
  } else if (focus.kind === 'marker' && focus.id) {
    const marker = inc.state?.markers.find((m) => m.id === focus.id);
    if (marker) target = { latitude: marker.latitude, longitude: marker.longitude, key: marker.id };
  } else if (focus.kind === 'participant' && focus.id) {
    const p = inc.state?.participants.find((x) => x.id === focus.id);
    if (p?.latitude !== undefined && p.longitude !== undefined) target = { latitude: p.latitude, longitude: p.longitude, key: p.id };
  } else if (focus.kind === 'incident') {
    const loc = inc.state?.location;
    if (loc) target = { latitude: loc.latitude, longitude: loc.longitude, key: 'site' };
  } else if (focus.kind === 'drone' && focus.id) {
    const pos = tel.data[focus.id]?.global_position?.position;
    if (pos) target = { latitude: pos.latitude, longitude: pos.longitude, key: focus.id };
  }
  if (target) flyToPoint(viewer, ground, target.latitude, target.longitude, target.key);
}

function pickedEntityId(picked: unknown): string | null {
  const value = (picked as { id?: unknown } | undefined)?.id;
  if (typeof value === 'string') return value;
  if (value instanceof Cesium.Entity) return String(value.id);
  if (value && typeof value === 'object' && 'id' in (value as Record<string, unknown>)) {
    return String((value as { id: unknown }).id);
  }
  return null;
}

/** Orbit the camera around the point at the centre of the screen to a top-down (2D) or oblique (3D) pitch. */
function setView(viewer: Cesium.Viewer, view: MapView): void {
  const { scene, camera } = viewer;
  const canvas = scene.canvas;
  const centre = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2);
  const target =
    scene.globe.pick(camera.getPickRay(centre)!, scene) ?? camera.pickEllipsoid(centre, scene.globe.ellipsoid);
  scene.screenSpaceCameraController.enableTilt = view === '3d';
  if (!target) return;
  const range = Math.max(Cesium.Cartesian3.distance(camera.positionWC, target), 200);
  camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 0), {
    offset: new Cesium.HeadingPitchRange(camera.heading, view === '2d' ? PITCH_2D : PITCH_3D, range),
    duration: 0.8,
  });
}

interface DebugEntity {
  id: string;
  type: string;
  label: string | null;
  position: { latitude: number; longitude: number; height: number } | null;
  [key: string]: unknown;
}

function buildDebugEntities(viewer: Cesium.Viewer): DebugEntity[] {
  const time = Cesium.JulianDate.now();
  const tel = useTelemetryStore.getState();
  const inc = useIncidentStore.getState();
  const now = inc.now;
  const out: DebugEntity[] = [];
  for (const entity of viewer.entities.values) {
    const id = String(entity.id);
    const item: DebugEntity = { id, type: 'entity', label: null, position: null };
    try {
      const label = entity.label?.text?.getValue(time);
      if (typeof label === 'string') item.label = label;
    } catch {
      item.label = null;
    }
    const cart = entity.position?.getValue(time);
    if (cart) {
      const c = Cesium.Cartographic.fromCartesian(cart);
      item.position = {
        latitude: Cesium.Math.toDegrees(c.latitude),
        longitude: Cesium.Math.toDegrees(c.longitude),
        height: c.height,
      };
    }
    if (id === SITE_ID) {
      item.type = 'incident-site';
      item.label = inc.state?.location?.label ?? '';
    } else if (id.startsWith(`${INCIDENT_PREFIX}marker:`)) {
      const markerId = id.slice(`${INCIDENT_PREFIX}marker:`.length);
      const marker: IncidentMarker | undefined = inc.state?.markers.find((m) => m.id === markerId);
      item.type = 'marker';
      item.markerId = markerId;
      item.markerType = marker?.type ?? null;
      item.radius = marker?.radius ?? null;
      item.revision = marker?.revision ?? null;
      item.markerLabel = marker?.label ?? null;
      item.updatedAt = marker?.updatedAt ?? null;
    } else if (id.startsWith(`${INCIDENT_PREFIX}participant:`)) {
      const participantId = id.slice(`${INCIDENT_PREFIX}participant:`.length);
      const p = inc.state?.participants.find((x) => x.id === participantId);
      item.type = 'participant';
      item.participantId = participantId;
      item.name = p?.name ?? null;
      item.freshness = p ? participantFreshness(p, now) : null;
    } else if (id === PENDING_ID) {
      item.type = 'pending';
    } else if (id.startsWith(FOV_PREFIX)) {
      item.type = 'fov';
      item.droneId = id.slice(FOV_PREFIX.length);
      const hierarchy = entity.polygon?.hierarchy?.getValue(time) as Cesium.PolygonHierarchy | undefined;
      const positions = hierarchy?.positions ?? [];
      if (positions.length > 0) {
        let lat = 0;
        let lon = 0;
        for (const p of positions) {
          const c = Cesium.Cartographic.fromCartesian(p);
          lat += Cesium.Math.toDegrees(c.latitude);
          lon += Cesium.Math.toDegrees(c.longitude);
        }
        item.position = { latitude: lat / positions.length, longitude: lon / positions.length, height: 0 };
        item.vertexCount = positions.length;
      }
    } else if (id.startsWith('track:')) {
      item.type = 'track';
      item.deviceId = id.slice('track:'.length);
    } else if (id.startsWith('hline:')) {
      item.type = 'height-line';
      item.deviceId = id.slice('hline:'.length);
    } else if (id.startsWith('hlabel:')) {
      item.type = 'height-label';
      item.deviceId = id.slice('hlabel:'.length);
      item.heightLabel = item.label;
    } else {
      const device = tel.devices.find((d) => d.id === id);
      if (device) {
        item.type = device.type;
        item.deviceId = device.id;
        item.deviceName = device.name;
        item.freshness = device.type === 'drone' ? deviceFreshness(device.id) : null;
      }
    }
    out.push(item);
  }
  return out;
}

export function CesiumMap() {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const [view, setViewState] = useState<MapView>('3d');

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const viewer = new Cesium.Viewer(container, viewerOptions());
    viewerRef.current = viewer;
    tuneScene(viewer);
    void applyTerrain(viewer, config.mapTerrain);
    const ground = new Map<string, number>();
    const flownHome = { current: false };
    const lastPanSeq = { current: 0 };
    const lastFocusSeq = { current: 0 };

    const syncAll = () => {
      const tel = useTelemetryStore.getState();
      const inc = useIncidentStore.getState();
      syncEntities(viewer, tel, flownHome, ground);
      syncIncidentLayer(viewer, inc, tel);
      panToDevice(viewer, tel, lastPanSeq, ground);
      applyFocus(viewer, inc, tel, ground, lastFocusSeq);
    };

    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSync = () => {
      if (syncTimer !== null || document.hidden) return;
      syncTimer = setTimeout(() => {
        syncTimer = null;
        if (!document.hidden) syncAll();
      }, 100);
    };
    const onVisibility = () => {
      if (!document.hidden) scheduleSync();
    };
    document.addEventListener('visibilitychange', onVisibility);

    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      const inc = useIncidentStore.getState();
      if (inc.placeMode) {
        const ray = viewer.camera.getPickRay(movement.position);
        const cart =
          (ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined) ??
          viewer.camera.pickEllipsoid(movement.position, viewer.scene.globe.ellipsoid);
        if (!cart) return;
        const carto = Cesium.Cartographic.fromCartesian(cart);
        inc.setPendingPoint({
          latitude: Cesium.Math.toDegrees(carto.latitude),
          longitude: Cesium.Math.toDegrees(carto.longitude),
        });
        return;
      }
      const picked = viewer.scene.pick(movement.position);
      const entityId = pickedEntityId(picked);
      if (!entityId) return;
      if (entityId.startsWith(INCIDENT_PREFIX) || entityId.startsWith(FOV_PREFIX)) {
        if (entityId.startsWith(`${INCIDENT_PREFIX}marker:`)) {
          const markerId = entityId.slice(`${INCIDENT_PREFIX}marker:`.length);
          useIncidentStore.getState().selectMarker(markerId);
        }
        return;
      }
      const deviceId = ownerId(entityId);
      if (entityId.startsWith('track:')) return;
      const { devices, select } = useTelemetryStore.getState();
      if (devices.some((d) => d.id === deviceId && d.type === 'drone')) select(deviceId);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    const unsubscribeTelemetry = useTelemetryStore.subscribe(() => {
      scheduleSync();
    });
    let seenIncident = {
      state: undefined as unknown,
      placeMode: undefined as unknown,
      pendingPoint: undefined as unknown,
      selectedMarkerId: undefined as unknown,
      focusSeq: 0,
    };
    const unsubscribeIncident = useIncidentStore.subscribe((inc) => {
      const focusSeq = inc.focus?.seq ?? 0;
      if (
        inc.state === seenIncident.state &&
        inc.placeMode === seenIncident.placeMode &&
        inc.pendingPoint === seenIncident.pendingPoint &&
        inc.selectedMarkerId === seenIncident.selectedMarkerId &&
        focusSeq === seenIncident.focusSeq
      ) {
        return;
      }
      seenIncident = {
        state: inc.state,
        placeMode: inc.placeMode,
        pendingPoint: inc.pendingPoint,
        selectedMarkerId: inc.selectedMarkerId,
        focusSeq,
      };
      scheduleSync();
    });
    // Freshness labels age even when no new telemetry arrives; hidden tabs skip rendering work.
    const ageTimer = setInterval(() => {
      if (!document.hidden) syncAll();
    }, 1000);
    if (!document.hidden) syncAll();

    const debugApi = {
      mapEntities: () => buildDebugEntities(viewer),
      mapCenter: () => {
        const c = viewer.camera.positionCartographic;
        return {
          latitude: Cesium.Math.toDegrees(c.latitude),
          longitude: Cesium.Math.toDegrees(c.longitude),
          height: c.height,
          headingDeg: Cesium.Math.toDegrees(viewer.camera.heading),
          pitchDeg: Cesium.Math.toDegrees(viewer.camera.pitch),
        };
      },
      mapSize: () => ({ width: viewer.scene.canvas.clientWidth, height: viewer.scene.canvas.clientHeight }),
      ready: true,
    };
    (window as unknown as { __cockpitDebug?: typeof debugApi }).__cockpitDebug = debugApi;

    return () => {
      clearInterval(ageTimer);
      if (syncTimer !== null) clearTimeout(syncTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubscribeTelemetry();
      unsubscribeIncident();
      delete (window as unknown as { __cockpitDebug?: typeof debugApi }).__cockpitDebug;
      handler.destroy();
      viewerRef.current = null;
      viewer.destroy();
    };
  }, []);

  const choose = (next: MapView) => {
    const viewer = viewerRef.current;
    if (!viewer || next === view) return;
    setViewState(next);
    setView(viewer, next);
  };

  return (
    <>
      <div
        ref={containerRef}
        className="map-container"
        data-testid={TESTIDS.mapCanvas}
        role="application"
        aria-label="Incident map"
      />
      <div className="map-view-toggle" role="group" aria-label="Map view" data-testid={TESTIDS.mapViewToggle}>
        {(['2d', '3d'] as const).map((v) => (
          <button
            key={v}
            type="button"
            className={v === view ? 'active' : undefined}
            aria-pressed={v === view}
            data-testid={v === '2d' ? TESTIDS.mapView2d : TESTIDS.mapView3d}
            onClick={() => choose(v)}
          >
            {v.toUpperCase()}
          </button>
        ))}
      </div>
    </>
  );
}
