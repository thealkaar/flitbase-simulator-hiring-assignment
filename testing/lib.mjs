import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

export const config = {
  webUrl: (process.env.QA_WEB_URL || 'http://localhost:5173').replace(/\/$/, ''),
  apiUrl: (process.env.TEST_API_URL || 'http://localhost:4000').replace(/\/$/, ''),
  artifactsDir: path.resolve(process.env.QA_ARTIFACTS_DIR || 'testing/artifacts'),
  headless: process.env.QA_HEADED !== '1',
};

const CONSOLE_NOISE = [
  /Failed to load resource/i,
  /net::ERR_/i,
  /cesium/i,
  /vibegeo/i,
  /basemaps/i,
  /googleapis/i,
];

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function prepareArtifacts() {
  await rm(config.artifactsDir, { recursive: true, force: true });
  await mkdir(config.artifactsDir, { recursive: true });
}

export async function api(pathname, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(config.apiUrl + pathname, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let parsed;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = raw;
  }
  if (!response.ok) {
    const error = new Error(`${method} ${pathname} -> ${response.status}: ${parsed?.error ?? raw}`);
    error.status = response.status;
    error.body = parsed;
    throw error;
  }
  return parsed;
}

export async function waitUntil(fn, label, timeout = 12000, interval = 150) {
  const startedAt = Date.now();
  let last = '(no value)';
  while (Date.now() - startedAt < timeout) {
    try {
      const value = await fn();
      if (value) return value;
      last = value;
    } catch (error) {
      last = error?.message ?? String(error);
    }
    await wait(interval);
  }
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  throw new Error(`Timed out after ${seconds}s waiting for ${label}; last=${typeof last === 'string' ? last : JSON.stringify(last)}`);
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export const livePages = new Set();

export async function createActorContext(browser, contextOptions = {}) {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 700 },
    ...contextOptions,
  });
  await context.addInitScript(() => {
    window.__qaHidden = true;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => window.__qaHidden === true,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (window.__qaHidden ? 'hidden' : 'visible'),
    });
    window.__qaSetHidden = (hidden) => {
      if (window.__qaHidden === hidden) return;
      window.__qaHidden = hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    let host = '';
    let protocol = '';
    try {
      const parsed = new URL(url);
      host = parsed.hostname;
      protocol = parsed.protocol;
    } catch {
      await route.continue();
      return;
    }
    if (protocol === 'http:' || protocol === 'https:') {
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
        await route.continue();
      } else {
        await route.abort();
      }
      return;
    }
    await route.continue();
  });
  return context;
}

export async function createActorOnContext(context, label) {
  const page = await context.newPage();
  livePages.add(page);
  page.on('close', () => livePages.delete(page));
  page.setDefaultTimeout(6000);
  page.setDefaultNavigationTimeout(20000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (CONSOLE_NOISE.some((pattern) => pattern.test(text))) return;
    errors.push(`console.error: ${text}`);
  });
  return {
    label,
    context,
    page,
    errors,
  };
}

export async function createActor(browser, label, contextOptions = {}) {
  const context = await createActorContext(browser, contextOptions);
  const actor = await createActorOnContext(context, label);
  return {
    ...actor,
    async close() {
      await context.close().catch(() => undefined);
    },
  };
}

export function pageOf(target) {
  return target?.page ?? target;
}

export async function front(target) {
  const page = pageOf(target);
  await Promise.all([...livePages].filter((other) => other !== page).map((other) =>
    other.evaluate(() => window.__qaSetHidden?.(true)).catch(() => undefined)));
  await page.evaluate(() => window.__qaSetHidden?.(false)).catch(() => undefined);
  await page.bringToFront();
  await wait(140);
}

export async function shot(target, slug) {
  const page = pageOf(target);
  await front(page);
  await wait(350);
  const file = path.join(config.artifactsDir, `${slug}.png`);
  await page.screenshot({ path: file, timeout: 12000 });
  return path.relative(process.cwd(), file).replace(/\\/g, '/');
}

function selector(testid) {
  return `[data-testid="${String(testid).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
}

export async function has(page, testid) {
  return page.evaluate((s) => Boolean(document.querySelector(s)), selector(testid));
}

export async function count(page, testid) {
  return page.evaluate((s) => document.querySelectorAll(s).length, selector(testid));
}

export async function countSelector(page, css) {
  return page.evaluate((s) => document.querySelectorAll(s).length, css);
}

export async function text(page, testid) {
  return page.evaluate((s) => {
    const element = document.querySelector(s);
    return element ? (element.textContent ?? '').trim() : '';
  }, selector(testid));
}

export async function value(page, testid) {
  return page.evaluate((s) => {
    const element = document.querySelector(s);
    return element && 'value' in element ? String(element.value) : '';
  }, selector(testid));
}

export async function attr(page, testid, name) {
  return page.evaluate(([s, n]) => {
    const element = document.querySelector(s);
    return element ? element.getAttribute(n) : null;
  }, [selector(testid), name]);
}

export async function waitFor(page, testid, label = testid, timeout = 10000) {
  await waitUntil(() => has(page, testid), `element ${label}`, timeout);
}

export async function tap(page, testid, label = testid) {
  await waitUntil(() => has(page, testid), `element ${label}`, 10000);
  await page.evaluate((s) => {
    const element = document.querySelector(s);
    if (!element) throw new Error('missing element');
    element.click();
  }, selector(testid));
  await wait(40);
}

export async function fill(page, testid, nextValue, label = testid) {
  await waitUntil(() => has(page, testid), `field ${label}`, 10000);
  await page.evaluate(([s, next]) => {
    const element = document.querySelector(s);
    if (!element) throw new Error('missing field');
    const proto =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : element instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(element, next);
    else element.value = next;
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  }, [selector(testid), String(nextValue)]);
  await wait(35);
}

export async function mapReady(page, timeout = 25000) {
  await waitUntil(() => page.evaluate(() => window.__cockpitDebug?.ready === true), 'Cesium map ready', timeout);
}

export async function mapCenter(page) {
  return page.evaluate(() => (window.__cockpitDebug?.mapCenter ? window.__cockpitDebug.mapCenter() : null));
}

export async function clickMap(page, fx = 0.68, fy = 0.36) {
  const box = await page.evaluate(([fxValue, fyValue]) => {
    const element = document.querySelector('[data-testid="map-canvas"]');
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return {
      x: rect.left + rect.width * fxValue,
      y: rect.top + rect.height * fyValue,
      width: rect.width,
      height: rect.height,
    };
  }, [fx, fy]);
  if (!box || box.width < 40 || box.height < 40) throw new Error(`map canvas has no usable box: ${JSON.stringify(box)}`);
  await page.mouse.click(box.x, box.y);
}

export async function waitConnected(page, timeout = 12000) {
  await waitUntil(async () => (await text(page, 'incident-connection')) === 'Live', 'incident socket Live', timeout);
}

export async function storedSession(page) {
  return page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem('lir.session.v1') || 'null');
    } catch {
      return null;
    }
  });
}

export async function startIncident(actor, options = {}) {
  const page = pageOf(actor);
  const incidentName = options.name || 'QA Warehouse Fire';
  const ownerName = options.ownerName || 'Commander Maya';
  await page.goto(`${config.webUrl}/`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, 'landing-page', 'landing page', 12000);
  await fill(page, 'incident-name', incidentName);
  await fill(page, 'owner-name', ownerName);
  if (options.role !== undefined) await fill(page, 'owner-role', options.role);
  if (options.latitude !== undefined) await fill(page, 'incident-lat', options.latitude);
  if (options.longitude !== undefined) await fill(page, 'incident-lon', options.longitude);
  if (options.locationLabel !== undefined) await fill(page, 'incident-location-label', options.locationLabel);
  await tap(page, 'incident-start', 'start incident');
  await waitUntil(async () => (await text(page, 'incident-title')) === incidentName, 'incident title after start', 12000);
  await waitConnected(page);
  const inviteUrl = await value(page, 'incident-invite-url');
  const parsed = new URL(inviteUrl);
  const id = parsed.searchParams.get('incident');
  const code = parsed.searchParams.get('code');
  return {
    id,
    code,
    inviteUrl,
    name: incidentName,
    ownerName,
  };
}

export async function joinViaInvite(actor, invite, options = {}) {
  const page = pageOf(actor);
  const inviteUrl = typeof invite === 'string' ? invite : invite.inviteUrl;
  const name = options.name || 'Alex Responder';
  await page.goto(inviteUrl, { waitUntil: 'domcontentloaded' });
  await waitFor(page, 'join-page', 'join page', 12000);
  await fill(page, 'join-name', name);
  if (options.role !== undefined) await fill(page, 'join-role', options.role);
  await tap(page, 'incident-join', 'join incident');
  await waitUntil(async () => (await has(page, 'incident-title')), `incident page after ${name} join`, 12000);
  await waitConnected(page);
  return storedSession(page);
}

export async function getParticipants(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="participant-list"] > li[data-testid^="participant-"]')].map((element) => ({
      id: (element.getAttribute('data-testid') || '').replace(/^participant-/, ''),
      name: element.getAttribute('data-name') || '',
      role: element.getAttribute('data-role') || '',
      connected: element.getAttribute('data-connected') || '',
      freshness: element.getAttribute('data-freshness') || '',
      lat: element.getAttribute('data-lat') || '',
      lon: element.getAttribute('data-lon') || '',
      text: (element.textContent || '').trim(),
    })),
  );
}

export async function getMarkers(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="marker-list"] .marker-item[data-marker-id]')].map((element) => ({
      id: element.getAttribute('data-marker-id') || '',
      testid: element.getAttribute('data-testid') || '',
      label: (element.querySelector('.marker-name')?.textContent || '').trim(),
      lat: Number(element.getAttribute('data-lat')),
      lon: Number(element.getAttribute('data-lon')),
      type: element.getAttribute('data-type') || '',
      revision: Number(element.getAttribute('data-revision')),
      coordsText: (element.querySelector('[data-testid^="marker-coords-"]')?.textContent || '').trim(),
      text: (element.textContent || '').trim(),
    })),
  );
}

export async function getMessages(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="message-list"] .message[data-message-id]')].map((element) => {
      const img = element.querySelector('img.message-attachment');
      const deliveryEl = element.querySelector('[data-testid^="message-delivery-"]');
      return {
        id: element.getAttribute('data-message-id') || '',
        authorName: element.getAttribute('data-author-name') || '',
        authorId: element.getAttribute('data-author-id') || '',
        kind: element.getAttribute('data-kind') || '',
        priority: element.getAttribute('data-priority') || '',
        recipientIds: element.getAttribute('data-recipient-ids') || '',
        status: element.getAttribute('data-status') || '',
        markerId: element.getAttribute('data-marker-id') || '',
        text: (element.querySelector('.message-text')?.textContent || '').trim(),
        scope: (element.querySelector('[data-testid^="message-scope-"]')?.textContent || '').trim(),
        target: (element.querySelector('[data-testid^="message-target-"]')?.textContent || '').trim(),
        attachment: img
          ? {
              src: img.getAttribute('src') || '',
              alt: img.getAttribute('alt') || '',
              width: img.naturalWidth,
              complete: img.complete,
            }
          : null,
        delivery: deliveryEl
          ? {
              deliveredCount: Number(deliveryEl.getAttribute('data-delivered-count')),
              expectedCount: Number(deliveryEl.getAttribute('data-expected-count')),
              deliveredTo: deliveryEl.getAttribute('data-delivered-to') || '',
              text: (deliveryEl.textContent || '').trim(),
            }
          : null,
      };
    }),
  );
}

export async function getRequests(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="request-list"] > li[data-request-id]')].map((element) => ({
      id: element.getAttribute('data-request-id') || '',
      status: element.getAttribute('data-status') || '',
      priority: element.getAttribute('data-priority') || '',
      authorId: element.getAttribute('data-author-id') || '',
      text: (element.querySelector('strong')?.textContent || '').trim(),
      handledByText: (element.querySelector('[data-testid^="request-handled-by-"]')?.textContent || '').trim(),
      raw: (element.textContent || '').trim(),
    })),
  );
}

export async function getEvents(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="history-list"] > li[data-seq]')].map((element) => ({
      seq: Number(element.getAttribute('data-seq')),
      type: element.getAttribute('data-event-type') || '',
      actorId: element.getAttribute('data-actor-id') || '',
      actorName: element.getAttribute('data-actor-name') || '',
      messageId: element.getAttribute('data-message-id') || '',
      detail: (element.querySelector('[data-testid^="event-detail-"]')?.textContent || '').trim(),
      raw: (element.textContent || '').trim(),
    })),
  );
}

export async function getVideo(page) {
  return page.evaluate(() => {
    const tile = document.querySelector('[data-testid="video-tile"]');
    const player = document.querySelector('[data-testid="video-player"]');
    const stateEl = document.querySelector('[data-testid="video-state"]');
    if (!tile || !player) return tile ? { tileId: tile.getAttribute('data-device-id'), player: null } : null;
    const isVideo = player.tagName === 'VIDEO';
    return {
      tileId: tile.getAttribute('data-device-id') || '',
      tileName: tile.getAttribute('data-device-name') || '',
      label: (tile.querySelector('[data-testid="video-device-label"]')?.textContent || '').trim(),
      tileFreshness: stateEl?.getAttribute('data-freshness') || '',
      stateText: (stateEl?.textContent || '').trim(),
      tag: player.tagName,
      state: player.getAttribute('data-state') || '',
      playingUrl: player.getAttribute('data-playing-url') || '',
      targetUrl: player.getAttribute('data-target-url') || '',
      freshness: player.getAttribute('data-freshness') || '',
      frameAge: player.getAttribute('data-last-frame-age') || '',
      currentTime: isVideo ? Number(player.currentTime.toFixed(2)) : null,
      videoWidth: isVideo ? player.videoWidth : null,
      readyState: isVideo ? player.readyState : null,
      paused: isVideo ? player.paused : null,
      ageText: (tile.querySelector('[data-testid="video-age"]')?.textContent || '').trim(),
    };
  });
}

export async function waitMessage(page, messageText, timeout = 10000) {
  return waitUntil(async () => {
    const messages = await getMessages(page);
    return messages.find((message) => message.text === messageText);
  }, `message "${messageText}"`, timeout);
}

export async function waitParticipant(page, name, timeout = 10000) {
  return waitUntil(async () => {
    const participants = await getParticipants(page);
    return participants.find((participant) => participant.name === name);
  }, `participant ${name}`, timeout);
}

export async function addMarkerViaUi(page, { label, lat, lon, type = 'point', radius }) {
  await fill(page, 'marker-label', label);
  if (lat !== undefined) await fill(page, 'marker-lat', lat);
  if (lon !== undefined) await fill(page, 'marker-lon', lon);
  if (type === 'area') {
    await fill(page, 'marker-type', 'area');
    if (radius !== undefined) await fill(page, 'marker-radius', radius);
  }
  await tap(page, 'marker-add', 'add marker');
  return waitUntil(async () => {
    const markers = await getMarkers(page);
    return markers.find((marker) => marker.label === label);
  }, `marker "${label}" in marker list`, 10000);
}
