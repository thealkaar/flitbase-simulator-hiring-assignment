import { chromium } from 'playwright';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  config,
  prepareArtifacts,
  api,
  wait,
  waitUntil,
  assert,
  createActorContext,
  createActorOnContext,
  front,
  shot,
  has,
  count,
  text,
  value,
  attr,
  waitFor,
  tap,
  fill,
  mapReady,
  mapCenter,
  clickMap,
  startIncident,
  joinViaInvite,
  getParticipants,
  getMarkers,
  getMessages,
  getRequests,
  getEvents,
  getVideo,
  waitMessage,
  waitParticipant,
  addMarkerViaUi,
} from './lib.mjs';

const VIDEO_TIMEOUT = 32000;
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const tests = [];

function test(definition) {
  tests.push(definition);
}

async function pngBuffer(page) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#e11d48';
    ctx.fillRect(0, 0, 8, 8);
    return canvas.toDataURL('image/png');
  });
  assert(dataUrl && dataUrl.startsWith('data:image/png;base64,'), 'browser generated a PNG fixture');
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

async function sendMessage(page, messageText) {
  await fill(page, 'message-input', messageText);
  await tap(page, 'message-send', 'send message');
}

async function messageOccurrences(page, messageText) {
  const messages = await getMessages(page);
  return messages.filter((message) => message.text === messageText).length;
}

async function waitDelivery(page, messageText, expectedCount, timeout = 10000) {
  return waitUntil(async () => {
    const message = (await getMessages(page)).find((item) => item.text === messageText);
    if (!message?.delivery) return null;
    return message.delivery.deliveredCount === expectedCount &&
      message.delivery.expectedCount === expectedCount
      ? message.delivery
      : null;
  }, `delivery ${expectedCount}/${expectedCount} for "${messageText}"`, timeout);
}

async function startVideo(body = { action: 'start' }) {
  await api('/api/control/video', { method: 'POST', body });
  await wait(2200);
}

async function stopVideo() {
  await api('/api/control/video', { method: 'POST', body: { action: 'stop' } }).catch(() => undefined);
}

async function waitLiveVideo(page, deviceId, timeout = VIDEO_TIMEOUT) {
  return waitUntil(async () => {
    const video = await getVideo(page);
    if (!video || video.tag !== 'VIDEO') return null;
    return video.tileId === deviceId &&
      video.state === 'playing' &&
      video.freshness === 'live' &&
      video.tileFreshness === 'live' &&
      video.playingUrl.includes(`/${deviceId}/whep`) &&
      video.currentTime > 0.2 &&
      video.videoWidth > 0 &&
      video.paused === false
      ? video
      : null;
  }, `${deviceId} live video frames`, timeout, 350);
}

/* -------------------------------------------------------------------------- */
/* Level 1: lifecycle, access, telemetry                                       */
/* -------------------------------------------------------------------------- */

test({
  name: 'Incident start, invite and guest join',
  level: 'Level 1',
  category: 'End-to-end workflow',
  tags: ['lifecycle', 'realtime', 'location'],
  async run({ actor, shot: saveShot }) {
    const owner = await actor('Owner');
    const info = await startIncident(owner, {
      name: 'QA Warehouse Fire',
      ownerName: 'Commander Maya',
      role: 'Incident commander',
      locationLabel: 'Pier 9',
    });
    assert(info.id && info.code && info.inviteUrl.includes('/?incident='), 'owner invite URL contains incident id and code');
    assert((await text(owner.page, 'incident-access')) === info.code, 'owner sees the access code from the invite');
    assert((await text(owner.page, 'incident-title')) === info.name, 'owner sees incident title');
    assert((await text(owner.page, 'incident-status')) === 'open', 'new incident is open');
    assert((await text(owner.page, 'briefing-site-label')) === 'Pier 9', 'owner sees incident site label');
    const ownerRows = await getParticipants(owner.page);
    assert(ownerRows.length === 1 && ownerRows[0].name === 'Commander Maya' && ownerRows[0].text.includes('(you)'),
      `owner is listed as the only participant initially: ${JSON.stringify(ownerRows)}`);

    const guest = await actor('Guest');
    const guestSession = await joinViaInvite(guest, info.inviteUrl, { name: 'Alex Responder', role: 'Field responder' });
    assert(guestSession?.participantId, 'guest session stored in browser storage');
    await waitParticipant(owner.page, 'Alex Responder');
    const rows = await getParticipants(owner.page);
    assert(rows.length === 2, `owner sees two participants after guest joins, got ${rows.length}`);
    assert((await text(guest.page, 'incident-title')) === info.name, 'guest sees the same incident title');
    assert((await text(guest.page, 'incident-status')) === 'open', 'guest sees the open status');
    assert((await text(guest.page, 'briefing-site-label')) === 'Pier 9', 'guest sees the incident site label');

    const guestBody = await guest.page.evaluate(() => document.body.innerText);
    assert(!guestBody.includes(info.code), 'guest page does not expose the owner access code');
    assert((await count(guest.page, 'incident-invite')) === 0, 'guest does not get the owner invite box');

    await front(guest);
    await fill(guest.page, 'my-location-lat', '18.5621');
    await fill(guest.page, 'my-location-lon', '73.6962');
    await tap(guest.page, 'share-location', 'share location');
    await waitUntil(async () => (await text(guest.page, 'sharing-indicator')).includes('Sharing'), 'guest sharing indicator', 6000);

    await front(owner);
    const shared = await waitUntil(async () => {
      const participant = (await getParticipants(owner.page)).find((item) => item.name === 'Alex Responder');
      return participant?.lat ? participant : null;
    }, 'guest location visible to owner', 8000);
    assert(Math.abs(Number(shared.lat) - 18.5621) < 0.002, `shared latitude propagated: ${shared.lat}`);
    assert(Math.abs(Number(shared.lon) - 73.6962) < 0.002, `shared longitude propagated: ${shared.lon}`);
    await waitUntil(async () => {
      const participant = (await getParticipants(owner.page)).find((item) => item.name === 'Alex Responder');
      return participant?.freshness === 'live';
    }, 'shared location freshness live', 6000);
    await saveShot(owner, 'owner-cockpit');

    return {
      incidentId: info.id,
      inviteUrl: info.inviteUrl,
      participants: rows.map((row) => row.name),
      sharedLocation: { lat: shared.lat, lon: shared.lon, freshness: shared.freshness },
    };
  },
});

test({
  name: 'Landing and invite validation errors',
  level: 'Level 1',
  category: 'Access and security',
  tags: ['validation', 'access'],
  async run({ actor }) {
    const anonymous = await actor('Anonymous');
    await anonymous.page.goto(`${config.webUrl}/`, { waitUntil: 'domcontentloaded' });
    await waitFor(anonymous.page, 'landing-page');
    await fill(anonymous.page, 'join-ref', 'inc-does-not-exist');
    await fill(anonymous.page, 'join-code', 'BADCODE123');
    await fill(anonymous.page, 'join-name', 'Intruder');
    await tap(anonymous.page, 'incident-join');
    const landingError = await waitUntil(() => text(anonymous.page, 'landing-join-error'), 'landing join error', 8000);
    assert(landingError.length > 0, 'invalid incident reference shows an error');
    assert(await has(anonymous.page, 'landing-page'), 'anonymous user stays on the landing page');

    const owner = await actor('Owner');
    const info = await startIncident(owner, { name: 'QA Validation Incident', ownerName: 'Commander Maya' });
    const badGuest = await actor('BadGuest', { isolated: true });
    await badGuest.page.goto(`${config.webUrl}/join?incident=${encodeURIComponent(info.id)}`, { waitUntil: 'domcontentloaded' });
    await waitFor(badGuest.page, 'join-page');
    await fill(badGuest.page, 'join-code', 'WRONGCODE1');
    await fill(badGuest.page, 'join-name', 'Wrong Code Guest');
    await tap(badGuest.page, 'incident-join');
    const error = await waitUntil(() => text(badGuest.page, 'join-error'), 'wrong access code error', 8000);
    assert(error.length > 0, 'wrong access code shows an error');
    assert((await count(badGuest.page, 'incident-panel')) === 0, 'wrong code does not enter the incident');
    const session = await badGuest.page.evaluate(() => localStorage.getItem('lir.session.v1'));
    assert(session === null, 'wrong code does not store a session');
    const ownerRows = await getParticipants(owner.page);
    assert(ownerRows.length === 1, `failed join does not add a participant, got ${ownerRows.length}`);
    return { landingError, inviteError: error, participants: ownerRows.length };
  },
});

test({
  name: 'Telemetry live freshness and dynamic schema fields',
  level: 'Level 1',
  category: 'Telemetry and freshness',
  tags: ['telemetry', 'freshness'],
  async run({ actor }) {
    const owner = await actor('Owner');
    await startIncident(owner, { name: 'QA Telemetry Incident', ownerName: 'Commander Maya' });
    await front(owner);
    await tap(owner.page, 'device-row-drone-1', 'select drone-1');
    await waitUntil(async () => (await attr(owner.page, 'drone-detail', 'data-drone-id')) === 'drone-1', 'drone-1 detail selected');
    await waitUntil(async () => (await text(owner.page, 'telemetry-battery')).includes('%'), 'battery populated', 10000);
    const battery = await text(owner.page, 'telemetry-battery');
    const altitude = await text(owner.page, 'telemetry-alt-rlt');
    const heading = await text(owner.page, 'telemetry-heading');
    assert(altitude.includes('m'), `altitude populated: ${altitude}`);
    assert(heading.length > 0, 'heading populated');
    await waitUntil(async () => (await attr(owner.page, 'drone-freshness', 'data-freshness')) === 'live', 'live telemetry freshness', 10000);
    await waitUntil(async () => (await attr(owner.page, 'device-freshness-drone-1', 'data-freshness')) === 'live', 'live device list freshness', 8000);

    const video = await waitUntil(async () => {
      const current = await getVideo(owner.page);
      return current && current.state === 'off' && current.freshness === 'unavailable' ? current : null;
    }, 'video-off unavailable state', 8000);
    assert(video.targetUrl === '', 'no video URL while video source is stopped');

    await api('/api/control/telemetry-schema', {
      method: 'POST',
      body: { fields: { gas_reading: 42, wind_gust: 7.5, sensor_ok: true } },
    });
    try {
      await waitUntil(async () => (await text(owner.page, 'dynamic-field-gas_reading')).includes('42'), 'dynamic gas field', 12000);
      assert((await text(owner.page, 'dynamic-field-wind_gust')).includes('7.5'), 'dynamic wind_gust field value');
      assert((await text(owner.page, 'dynamic-field-sensor_ok')).toLowerCase().includes('yes'), 'dynamic boolean field value');
      assert(!(await has(owner.page, 'dynamic-telemetry-empty')), 'empty dynamic telemetry placeholder hidden');
      const payloadFreshness = await attr(owner.page, 'payload-freshness', 'data-freshness');
      assert(payloadFreshness === 'live', `dynamic payload fields are live, got ${payloadFreshness}`);
    } finally {
      await api('/api/control/telemetry-schema', { method: 'POST', body: { fields: {} } }).catch(() => undefined);
    }
    await waitUntil(() => has(owner.page, 'dynamic-telemetry-empty'), 'dynamic telemetry reset to empty', 12000).catch(() => undefined);
    return { battery, altitude, heading, dynamicFields: ['gas_reading', 'wind_gust', 'sensor_ok'] };
  },
});

/* -------------------------------------------------------------------------- */
/* Level 2 / 3: multi-user and real-time                                       */
/* -------------------------------------------------------------------------- */

test({
  name: 'Duplicate-name join reuses the same participant',
  level: 'Level 3',
  category: 'Real-time and multi-user',
  tags: ['join', 'duplicate-join'],
  async run({ actor }) {
    const owner = await actor('Owner');
    const info = await startIncident(owner, { name: 'QA Rejoin Incident', ownerName: 'Commander Maya' });
    const first = await actor('AlexOne');
    const firstSession = await joinViaInvite(first, info.inviteUrl, { name: 'Alex Rivera', role: 'Responder' });
    await waitParticipant(owner.page, 'Alex Rivera');

    const second = await actor('AlexTwo');
    const secondSession = await joinViaInvite(second, info.inviteUrl, { name: 'Alex Rivera', role: 'Responder' });
    await wait(600);
    await front(owner);
    const rows = await getParticipants(owner.page);
    const alexRows = rows.filter((row) => row.name === 'Alex Rivera');
    assert(alexRows.length === 1, `same name joins once in participant list, got ${alexRows.length}`);
    assert(rows.length === 2, `participant count stays 2 after same-name rejoin, got ${rows.length}`);
    assert(firstSession?.participantId === secondSession?.participantId, 'rejoin reuses the existing participant id');
    assert((await text(second.page, 'incident-title')) === info.name, 'rejoin client enters the same incident');
    return { participantCount: rows.length, alexRows: alexRows.length, participantId: firstSession?.participantId };
  },
});

test({
  name: 'Shared markers sync, rename and move',
  level: 'Level 2',
  category: 'Map and geospatial',
  tags: ['markers', 'map', 'realtime'],
  async run({ actor, shot: saveShot }) {
    const owner = await actor('Owner');
    const info = await startIncident(owner, { name: 'QA Marker Incident', ownerName: 'Commander Maya' });
    const guest = await actor('Guest');
    await joinViaInvite(guest, info.inviteUrl, { name: 'Alex Responder', role: 'Field responder' });
    await waitParticipant(owner.page, 'Alex Responder');
    await front(owner);
    await mapReady(owner.page);

    const created = await addMarkerViaUi(owner.page, { label: 'North tank', lat: 18.5615, lon: 73.6945 });
    assert(created.revision === 1, `new marker revision 1, got ${created.revision}`);
    const guestSeesCreated = await waitUntil(async () => (await getMarkers(guest.page)).find((marker) => marker.id === created.id), 'guest sees new marker', 10000);
    assert(guestSeesCreated.label === 'North tank', 'guest sees marker label');
    assert(Math.abs(guestSeesCreated.lat - 18.5615) < 0.0001 && Math.abs(guestSeesCreated.lon - 73.6945) < 0.0001, 'guest sees initial marker coordinates');

    await front(guest);
    await tap(guest.page, `marker-${created.id}`, 'select marker');
    await waitFor(guest.page, `marker-edit-${created.id}`, 'marker edit button');
    await tap(guest.page, `marker-edit-${created.id}`, 'edit marker label');
    await fill(guest.page, `marker-edit-label-${created.id}`, 'North tank confirmed');
    await tap(guest.page, `marker-edit-save-${created.id}`, 'save marker label');
    const ownerRenamed = await waitUntil(async () => {
      const marker = (await getMarkers(owner.page)).find((item) => item.id === created.id);
      return marker?.label === 'North tank confirmed' && marker.revision === 2 ? marker : null;
    }, 'owner sees marker rename revision 2', 10000);
    await waitUntil(async () => {
      const marker = (await getMarkers(guest.page)).find((item) => item.id === created.id);
      return marker?.revision === 2;
    }, 'guest marker revision 2', 6000);

    await mapReady(guest.page, 25000);
    await front(guest);
    await wait(350);
    await tap(guest.page, `marker-move-${created.id}`, 'move marker on map');
    await waitUntil(async () => (await attr(guest.page, 'placement-bar', 'data-place-kind')) === 'move', 'placement bar for move', 6000);
    await wait(350);
    await clickMap(guest.page, 0.68, 0.36);
    const pendingText = await waitUntil(() => text(guest.page, 'placement-point'), 'map click sets pending point', 8000);
    const pending = pendingText.split(',').map((part) => Number(part.trim()));
    assert(pending.length === 2 && pending.every(Number.isFinite), `pending point parsed: ${pendingText}`);
    assert(Math.abs(pending[0] - ownerRenamed.lat) > 0.00005 || Math.abs(pending[1] - ownerRenamed.lon) > 0.00005,
      `map click picked a new point distinct from old marker (${pendingText})`);
    await tap(guest.page, 'place-confirm', 'confirm marker move');

    const moved = await waitUntil(async () => {
      const marker = (await getMarkers(owner.page)).find((item) => item.id === created.id);
      return marker?.revision === 3 ? marker : null;
    }, 'owner sees moved marker revision 3', 10000);
    assert(Math.abs(moved.lat - pending[0]) < 0.004 && Math.abs(moved.lon - pending[1]) < 0.004,
      `moved marker coordinates match placement (${moved.lat}, ${moved.lon}) vs (${pending[0]}, ${pending[1]})`);
    assert(Math.abs(moved.lat - 18.5615) > 0.00005 || Math.abs(moved.lon - 73.6945) > 0.00005, 'marker moved away from initial position');
    assert(moved.label === 'North tank confirmed', 'rename survives the move');
    const guestMoved = await waitUntil(async () => {
      const marker = (await getMarkers(guest.page)).find((item) => item.id === created.id);
      return marker?.revision === 3 ? marker : null;
    }, 'guest sees moved marker revision 3', 8000);
    assert(Math.abs(guestMoved.lat - pending[0]) < 0.004, 'guest sees moved model state');

    await front(owner);
    const debugMarker = await waitUntil(async () => {
      const entities = await owner.page.evaluate(() => window.__cockpitDebug?.mapEntities?.() ?? []);
      return entities.find((entity) => entity.type === 'marker' && entity.markerId === created.id && entity.revision === 3);
    }, 'owner map entity revision 3', 8000);
    assert(Math.abs(debugMarker.position.latitude - pending[0]) < 0.004, 'Cesium map entity uses moved latitude');
    await saveShot(owner, 'markers-owner');

    return {
      markerId: created.id,
      initial: { lat: created.lat, lon: created.lon, revision: created.revision },
      final: { lat: moved.lat, lon: moved.lon, revision: moved.revision, label: moved.label },
      pending: { lat: pending[0], lon: pending[1] },
    };
  },
});

test({
  name: 'Broadcast message with marker context, attachment and delivery acks',
  level: 'Level 2',
  category: 'Real-time and multi-user',
  tags: ['messages', 'attachments', 'acks', 'realtime'],
  async run({ actor, shot: saveShot }) {
    const owner = await actor('Owner');
    const info = await startIncident(owner, { name: 'QA Message Incident', ownerName: 'Commander Maya' });
    const guest = await actor('Guest');
    const guestSession = await joinViaInvite(guest, info.inviteUrl, { name: 'Alex Responder', role: 'Field responder' });
    const observer = await actor('Observer');
    await joinViaInvite(observer, info.inviteUrl, { name: 'Blair Observer', role: 'Observer' });
    await waitUntil(async () => (await getParticipants(owner.page)).length === 3, 'owner sees three participants', 10000);
    await front(owner);
    const marker = await addMarkerViaUi(owner.page, { label: 'Rally Point', lat: 18.5618, lon: 73.6951 });
    await waitUntil(async () => (await getMarkers(guest.page)).some((item) => item.id === marker.id), 'guest sees marker for context', 8000);

    await front(guest);
    const png = await pngBuffer(guest.page);
    await fill(guest.page, 'message-marker', marker.id);
    await guest.page.locator('[data-testid="message-attachment-input"]').setInputFiles({
      name: 'evidence.png',
      mimeType: 'image/png',
      buffer: png,
    });
    await waitUntil(() => has(guest.page, 'attachment-preview'), 'attachment preview', 8000);
    const messageText = 'Evidence photo at the rally point';
    await sendMessage(guest.page, messageText);
    const own = await waitMessage(guest.page, messageText);
    assert(own.authorName === 'Alex Responder', `guest authored message: ${own.authorName}`);
    assert(own.markerId === marker.id, `message carries marker id: ${own.markerId}`);
    assert(own.target.includes('Rally Point'), `message shows marker context: ${own.target}`);
    assert(own.scope === 'Everyone', `broadcast scope Everyone, got ${own.scope}`);
    assert(own.attachment?.src.startsWith('data:image/png;base64,'), 'attachment stored as PNG data URL');
    assert(own.attachment?.width > 0, `attachment image renders with width: ${own.attachment?.width}`);

    const ownerMessage = await waitMessage(owner.page, messageText, 10000);
    assert(ownerMessage.authorName === 'Alex Responder', 'owner sees author attribution live');
    assert(ownerMessage.markerId === marker.id && ownerMessage.target.includes('Rally Point'), 'owner sees marker context');
    await waitUntil(async () => {
      const item = (await getMessages(owner.page)).find((message) => message.id === ownerMessage.id);
      return item?.attachment?.complete && item.attachment.width > 0;
    }, 'owner attachment image loaded', 6000);

    const observerMessage = await waitMessage(observer.page, messageText, 10000);
    assert(observerMessage.authorName === 'Alex Responder', 'observer sees author attribution live');
    assert(observerMessage.attachment?.width > 0, 'observer sees loaded attachment');

    const participants = await getParticipants(guest.page);
    const expectedIds = participants.filter((participant) => participant.id !== guestSession.participantId).map((participant) => participant.id);
    assert(expectedIds.length === 2, `two expected recipients, got ${expectedIds.length}`);
    const delivery = await waitDelivery(guest.page, messageText, 2, 12000);
    for (const id of expectedIds) {
      assert(delivery.deliveredTo.includes(id), `delivery receipt includes participant ${id}: ${delivery.deliveredTo}`);
    }
    assert((await messageOccurrences(owner.page, messageText)) === 1, 'owner sees exactly one broadcast copy');
    assert((await messageOccurrences(observer.page, messageText)) === 1, 'observer sees exactly one broadcast copy');
    await saveShot(owner, 'message-broadcast-owner');

    return {
      messageId: own.id,
      markerId: marker.id,
      attachmentWidth: ownerMessage.attachment?.width,
      delivery,
      recipientIds: expectedIds,
    };
  },
});

test({
  name: 'Direct messages stay private',
  level: 'Level 3',
  category: 'Access and security',
  tags: ['messages', 'dm', 'privacy', 'dm-leak'],
  async run({ actor }) {
    const owner = await actor('Owner');
    const info = await startIncident(owner, { name: 'QA DM Incident', ownerName: 'Commander Maya' });
    const guest = await actor('Guest');
    const guestSession = await joinViaInvite(guest, info.inviteUrl, { name: 'Alex Responder', role: 'Field responder' });
    const observer = await actor('Observer');
    await joinViaInvite(observer, info.inviteUrl, { name: 'Blair Observer', role: 'Observer' });
    await waitUntil(async () => (await getParticipants(owner.page)).length === 3, 'owner sees three participants', 10000);

    await front(guest);
    const participants = await getParticipants(guest.page);
    const ownerRow = participants.find((participant) => participant.name === 'Commander Maya');
    const observerRow = participants.find((participant) => participant.name === 'Blair Observer');
    assert(ownerRow && observerRow, 'guest sees owner and observer participants');
    const beforeObserverCount = (await getMessages(observer.page)).length;

    await tap(guest.page, `participant-dm-${ownerRow.id}`, 'DM owner');
    await waitUntil(async () => (await attr(guest.page, 'composer-recipients', 'data-recipient-ids')) === ownerRow.id,
      'composer targets only the owner', 6000);
    assert((await attr(guest.page, 'recipient-everyone', 'aria-pressed')) === 'false', 'DM mode is not broadcast');
    const dmText = 'Private medic note 7741';
    await sendMessage(guest.page, dmText);
    const own = await waitMessage(guest.page, dmText);
    assert(own.recipientIds === ownerRow.id, `message recipient ids only owner: ${own.recipientIds}`);
    assert(!own.recipientIds.includes(observerRow.id), 'DM excludes observer');
    assert(own.scope.includes('DM'), `DM scope label shown: ${own.scope}`);

    const ownerSees = await waitMessage(owner.page, dmText, 10000);
    assert(ownerSees.recipientIds === ownerRow.id, 'owner sees the DM');
    const delivery = await waitDelivery(guest.page, dmText, 1, 10000);
    assert(delivery.deliveredTo.includes(ownerRow.id), 'DM delivery receipt is for owner only');
    assert(!delivery.deliveredTo.includes(observerRow.id), 'DM delivery receipt excludes observer');

    await wait(1400);
    const observerMessages = await getMessages(observer.page);
    assert(!observerMessages.some((message) => message.text === dmText), 'observer never receives the DM message');
    assert(observerMessages.length === beforeObserverCount, `observer message count unchanged: ${observerMessages.length} vs ${beforeObserverCount}`);
    const observerBody = await observer.page.evaluate(() => document.body.innerText);
    assert(!observerBody.includes(dmText), 'observer DOM does not contain DM text');
    return { dmText, ownerId: ownerRow.id, observerId: observerRow.id, delivery, guestAuthorId: guestSession?.participantId };
  },
});

test({
  name: 'Urgent request handling lifecycle',
  level: 'Level 2',
  category: 'Real-time and multi-user',
  tags: ['requests', 'urgent', 'realtime'],
  async run({ actor }) {
    const owner = await actor('Owner');
    const info = await startIncident(owner, { name: 'QA Request Incident', ownerName: 'Commander Maya' });
    const guest = await actor('Guest');
    await joinViaInvite(guest, info.inviteUrl, { name: 'Alex Responder', role: 'Field responder' });
    await waitParticipant(owner.page, 'Alex Responder');
    await front(owner);
    const marker = await addMarkerViaUi(owner.page, { label: 'LZ Alpha', lat: 18.5622, lon: 73.6956 });
    await waitUntil(async () => (await getMarkers(guest.page)).some((item) => item.id === marker.id), 'guest sees LZ marker', 8000);

    await fill(owner.page, 'message-kind', 'request');
    await waitUntil(async () => (await attr(owner.page, 'message-kind', 'value')) === 'request' || (await value(owner.page, 'message-kind')) === 'request', 'composer set to request');
    await tap(owner.page, 'message-urgent', 'mark urgent');
    await waitUntil(async () => (await attr(owner.page, 'message-urgent', 'aria-pressed')) === 'true', 'urgent toggle active');
    await fill(owner.page, 'message-marker', marker.id);
    const reqText = 'Need medic at LZ Alpha';
    await sendMessage(owner.page, reqText);
    const req = await waitUntil(async () => (await getRequests(owner.page)).find((item) => item.text === reqText), 'request row on owner', 10000);
    assert(req.priority === 'urgent' && req.status === 'open', `request urgent/open on owner: ${JSON.stringify(req)}`);
    assert((await text(owner.page, 'open-request-pill')).startsWith('1'), 'owner sees one open request');

    const guestRequest = await waitUntil(async () => (await getRequests(guest.page)).find((item) => item.text === reqText), 'request row on guest', 10000);
    assert(guestRequest.status === 'open' && guestRequest.priority === 'urgent', 'guest sees urgent open request');
    await waitUntil(() => has(guest.page, 'urgent-banner'), 'guest urgent banner', 10000);
    const bannerText = await text(guest.page, 'urgent-banner');
    assert(bannerText.includes('URGENT') && bannerText.includes(reqText), `urgent banner names request: ${bannerText}`);

    await front(guest);
    if (await has(guest.page, 'urgent-locate')) await tap(guest.page, 'urgent-locate', 'locate urgent target');
    await tap(guest.page, `request-handle-${guestRequest.id}`, 'mark request handled');
    const doneOwner = await waitUntil(async () => {
      const item = (await getRequests(owner.page)).find((entry) => entry.id === guestRequest.id);
      return item?.status === 'done' ? item : null;
    }, 'owner sees request done', 10000);
    assert(doneOwner.handledByText.includes('Alex Responder'), `handled-by shows guest: ${doneOwner.handledByText}`);
    assert((await text(owner.page, `request-status-${guestRequest.id}`)).trim() === 'done', 'owner request status pill done');
    await waitUntil(async () => (await text(owner.page, 'open-request-pill')).startsWith('0'), 'owner open request count decremented', 6000);
    if (await has(guest.page, 'urgent-banner')) {
      await front(guest);
      await tap(guest.page, 'urgent-dismiss', 'acknowledge urgent banner');
      await waitUntil(async () => !(await has(guest.page, 'urgent-banner')), 'guest urgent banner clears on acknowledge', 6000);
    }
    const doneGuest = (await getRequests(guest.page)).find((entry) => entry.id === guestRequest.id);
    assert(doneGuest?.status === 'done', 'guest sees request done');
    return { requestId: guestRequest.id, markerId: marker.id, handledBy: doneOwner.handledByText, bannerText };
  },
});

test({
  name: 'Three participants update in real time',
  level: 'Level 3',
  category: 'Real-time and multi-user',
  tags: ['concurrency', 'realtime'],
  async run({ actor }) {
    const owner = await actor('Owner');
    const info = await startIncident(owner, { name: 'QA Concurrent Incident', ownerName: 'Commander Maya' });
    const guestA = await actor('GuestA');
    await joinViaInvite(guestA, info.inviteUrl, { name: 'Alex Responder', role: 'Field responder' });
    const guestB = await actor('GuestB');
    await joinViaInvite(guestB, info.inviteUrl, { name: 'Blair Responder', role: 'Field responder' });
    await waitUntil(async () => (await getParticipants(owner.page)).length === 3, 'three participants connected', 10000);

    const suffix = `Concurrent ${Date.now()}`;
    const expected = [
      { page: owner.page, text: `${suffix} owner` },
      { page: guestA.page, text: `${suffix} guest A` },
      { page: guestB.page, text: `${suffix} guest B` },
    ];
    const startedAt = Date.now();
    await Promise.all(
      expected.map(async ({ page, text: messageText }) => {
        await fill(page, 'message-input', messageText);
        await tap(page, 'message-send', 'concurrent send');
      }),
    );
    const pages = [
      ['owner', owner.page],
      ['guestA', guestA.page],
      ['guestB', guestB.page],
    ];
    const seenAt = {};
    await Promise.all(
      pages.map(async ([label, page]) => {
        await waitUntil(async () => {
          const messages = await getMessages(page);
          return expected.every(({ text: messageText }) => messages.some((message) => message.text === messageText));
        }, `${label} sees all three concurrent messages`, 8000, 120);
        seenAt[label] = Date.now() - startedAt;
      }),
    );
    const maxLatency = Math.max(...Object.values(seenAt));
    assert(maxLatency < 6000, `all clients received all messages within 6s, got ${maxLatency}ms`);
    for (const [, page] of pages) {
      const messages = await getMessages(page);
      for (const { text: messageText } of expected) {
        const occurrences = messages.filter((message) => message.text === messageText);
        assert(occurrences.length === 1, `"${messageText}" appears once on every client, got ${occurrences.length}`);
      }
      const ids = messages.map((message) => message.id);
      assert(new Set(ids).size === ids.length, 'message ids are unique per client');
    }
    return { messages: expected.map((item) => item.text), latencyMs: seenAt, maxLatencyMs: maxLatency };
  },
});

/* -------------------------------------------------------------------------- */
/* Level 2: fault injection and recovery                                       */
/* -------------------------------------------------------------------------- */

test({
  name: 'Socket reconnect and outage recovery are idempotent',
  level: 'Level 2',
  category: 'Fault injection and recovery',
  tags: ['faults', 'reconnect', 'idempotency', 'reconnect-duplicate'],
  async run({ actor }) {
    const owner = await actor('Owner');
    const info = await startIncident(owner, { name: 'QA Reconnect Incident', ownerName: 'Commander Maya' });
    const guest = await actor('Guest');
    await joinViaInvite(guest, info.inviteUrl, { name: 'Alex Responder', role: 'Field responder' });
    await waitParticipant(owner.page, 'Alex Responder');
    await front(guest);
    const probeText = `Reconnect probe ${Date.now()}`;
    await sendMessage(guest.page, probeText);
    await waitMessage(owner.page, probeText, 10000);
    await waitDelivery(guest.page, probeText, 1, 10000);

    await api('/api/control/fault', { method: 'POST', body: { kind: 'socket-kick' } });
    await wait(2500);
    await waitUntil(async () => (await text(guest.page, 'incident-connection')) === 'Live', 'guest Live after socket-kick', 10000);
    await waitUntil(async () => (await text(owner.page, 'incident-connection')) === 'Live', 'owner Live after socket-kick', 10000);
    const guestCopiesAfterKick = await messageOccurrences(guest.page, probeText);
    const ownerCopiesAfterKick = await messageOccurrences(owner.page, probeText);
    assert(guestCopiesAfterKick === 1, `guest message list has one copy after reconnect, got ${guestCopiesAfterKick}`);
    assert(ownerCopiesAfterKick === 1, `owner message list has one copy after reconnect, got ${ownerCopiesAfterKick}`);

    await api('/api/control/fault', { method: 'POST', body: { kind: 'socket-refuse', seconds: 4 } });
    await waitUntil(async () => (await text(guest.page, 'incident-connection')) !== 'Live', 'guest shows reconnecting during socket-refuse', 5000);
    await waitUntil(async () => (await text(guest.page, 'incident-connection')) === 'Live', 'guest reconnects after socket-refuse window', 15000);
    await waitUntil(async () => (await text(owner.page, 'incident-connection')) === 'Live', 'owner reconnects after socket-refuse window', 15000);
    const afterRefuse = `After outage ${Date.now()}`;
    await front(guest);
    await sendMessage(guest.page, afterRefuse);
    await waitMessage(owner.page, afterRefuse, 10000);
    assert((await messageOccurrences(guest.page, afterRefuse)) === 1, 'post-outage message delivered once');
    return {
      probeText,
      copiesAfterKick: { guest: guestCopiesAfterKick, owner: ownerCopiesAfterKick },
      afterRefuse,
    };
  },
});

test({
  name: 'Telemetry ages to stale during outage',
  level: 'Level 2',
  category: 'Fault injection and freshness',
  tags: ['faults', 'freshness', 'telemetry', 'stale-telemetry-live'],
  async run({ actor }) {
    const owner = await actor('Owner');
    await startIncident(owner, { name: 'QA Telemetry Outage', ownerName: 'Commander Maya' });
    await front(owner);
    await tap(owner.page, 'device-row-drone-1', 'select drone-1');
    await waitUntil(async () => (await attr(owner.page, 'drone-freshness', 'data-freshness')) === 'live', 'initial live telemetry', 10000);
    await api('/api/control/fault', { method: 'POST', body: { kind: 'socket-drop', value: 100, seconds: 18 } });
    const started = Date.now();
    let sawDelayed = false;
    let stale = null;
    try {
      stale = await waitUntil(async () => {
        const current = await attr(owner.page, 'drone-freshness', 'data-freshness');
        if (current === 'delayed') sawDelayed = true;
        return current === 'stale' ? current : null;
      }, 'telemetry freshness becomes stale', 15000, 200);
      assert(sawDelayed, 'freshness passed through delayed before stale');
      const staleAtMs = Date.now() - started;
      assert(staleAtMs >= 6500, `telemetry did not go stale prematurely (${staleAtMs}ms)`);
      const rowFreshness = await attr(owner.page, 'telemetry-battery-freshness', 'data-freshness');
      assert(rowFreshness === 'stale', `battery row freshness stale, got ${rowFreshness}`);
      assert((await text(owner.page, 'incident-connection')) === 'Live', 'socket remains Live while telemetry data is dropped');
      await api('/api/control/fault', { method: 'DELETE' });
      await waitUntil(async () => (await attr(owner.page, 'drone-freshness', 'data-freshness')) === 'live', 'telemetry freshness live after outage clears', 10000);
      return { staleAtMs, sawDelayed, rowFreshness };
    } finally {
      await api('/api/control/fault', { method: 'DELETE' }).catch(() => undefined);
    }
  },
});

/* -------------------------------------------------------------------------- */
/* Level 2: audit, close, permissions                                          */
/* -------------------------------------------------------------------------- */

test({
  name: 'Timeline attribution and chronology',
  level: 'Level 2',
  category: 'Audit and history',
  tags: ['audit', 'timeline', 'history', 'audit-misattribution'],
  async run({ actor, shot: saveShot }) {
    const owner = await actor('Owner');
    const info = await startIncident(owner, { name: 'QA Audit Incident', ownerName: 'Commander Maya' });
    const ownerSession = await owner.page.evaluate(() => JSON.parse(localStorage.getItem('lir.session.v1') || 'null'));
    const guest = await actor('Guest');
    const guestSession = await joinViaInvite(guest, info.inviteUrl, { name: 'Alex Responder', role: 'Field responder' });
    await waitParticipant(owner.page, 'Alex Responder');
    await front(guest);
    const auditText = `Audit probe ${Date.now()}`;
    await sendMessage(guest.page, auditText);
    const guestMessage = await waitMessage(guest.page, auditText, 10000);
    await waitMessage(owner.page, auditText, 10000);

    const collect = async (page, label) => {
      await front(page);
      await tap(page, 'tab-timeline', 'open timeline');
      await waitFor(page, 'incident-history', 'incident history', 8000);
      const events = await waitUntil(async () => {
        const current = await getEvents(page);
        const event = current.find((item) => item.type === 'message.sent' && item.messageId === guestMessage.id);
        return event ? current : null;
      }, `${label} timeline has message.sent event for guest message`, 10000);
      return events;
    };

    const ownerEvents = await collect(owner.page, 'owner');
    const guestEvents = await collect(guest.page, 'guest');
    for (const [label, events, page] of [['owner', ownerEvents, owner.page], ['guest', guestEvents, guest.page]]) {
      const event = events.find((item) => item.type === 'message.sent' && item.messageId === guestMessage.id);
      assert(event, `${label} timeline contains guest message event`);
      assert(event.actorId === guestSession.participantId, `${label} attributes guest message to guest id (${event.actorId} vs ${guestSession.participantId})`);
      assert(event.actorName === 'Alex Responder', `${label} attributes guest message to guest name, got ${event.actorName}`);
      assert(event.actorId !== ownerSession.participantId, `${label} event is not misattributed to owner`);
      const seqs = events.map((item) => item.seq);
      assert(new Set(seqs).size === seqs.length, `${label} timeline sequence numbers are unique`);
      for (let index = 1; index < seqs.length; index += 1) {
        assert(seqs[index] > seqs[index - 1], `${label} timeline is chronological at index ${index}`);
      }
      const countLabel = await text(page, 'history-count');
      assert(countLabel.includes(String(events.length)), `${label} history count label matches rendered rows (${countLabel} vs ${events.length})`);
      const detail = event.detail || '';
      assert(detail.includes(auditText) || event.raw.includes(auditText), `${label} event detail references message text`);
    }
    await saveShot(guest, 'timeline-guest');
    return {
      messageId: guestMessage.id,
      guestParticipantId: guestSession.participantId,
      ownerParticipantId: ownerSession?.participantId,
      eventCount: ownerEvents.length,
      attributedActor: ownerEvents.find((item) => item.messageId === guestMessage.id)?.actorName,
    };
  },
});

test({
  name: 'Closed incident is read-only and preserved',
  level: 'Level 1',
  category: 'End-to-end workflow',
  tags: ['lifecycle', 'closed', 'history', 'access'],
  async run({ actor, shot: saveShot }) {
    const owner = await actor('Owner', { isolated: true });
    const info = await startIncident(owner, { name: 'QA Close Incident', ownerName: 'Commander Maya', locationLabel: 'Warehouse 7' });
    const guest = await actor('Guest', { isolated: true });
    const guestSession = await joinViaInvite(guest, info.inviteUrl, { name: 'Alex Responder', role: 'Field responder' });
    await waitParticipant(owner.page, 'Alex Responder');
    await front(guest);
    const recordText = `Record before close ${Date.now()}`;
    await sendMessage(guest.page, recordText);
    await waitMessage(owner.page, recordText, 10000);

    await front(owner);
    await tap(owner.page, 'incident-end', 'end incident');
    await waitUntil(() => has(owner.page, 'incident-closed-banner'), 'owner closed banner', 10000);
    await waitUntil(() => has(guest.page, 'incident-closed-banner'), 'guest closed banner', 10000);
    for (const [label, page] of [['owner', owner.page], ['guest', guest.page]]) {
      const closedText = await text(page, 'incident-closed-banner');
      assert(closedText.includes('Incident closed') && closedText.toLowerCase().includes('read-only'), `${label} sees read-only closed banner: ${closedText}`);
      assert((await text(page, 'incident-status')) === 'closed', `${label} status pill closed`);
      assert((await count(page, 'composer')) === 0, `${label} composer removed after close`);
      assert((await count(page, 'incident-end')) === 0, `${label} end button removed after close`);
      assert((await count(page, 'incident-leave')) === 0, `${label} leave button removed after close`);
      assert((await count(page, 'incident-home')) === 1, `${label} has back-to-home action after close`);
    }
    await front(guest);
    await tap(guest.page, 'tab-timeline', 'open closed timeline');
    await waitFor(guest.page, 'incident-history', 'closed history');
    const history = await waitUntil(async () => {
      const events = await getEvents(guest.page);
      return events.some((event) => event.type === 'message.sent' && (event.detail.includes(recordText) || event.raw.includes(recordText))) ? events : null;
    }, 'closed incident keeps message in timeline', 10000);
    assert(history.length > 0, 'closed timeline has events');
    await saveShot(guest, 'closed-incident-guest');

    await front(owner);
    await owner.page.reload({ waitUntil: 'domcontentloaded' });
    await waitFor(owner.page, 'incident-closed-banner', 'closed banner after owner reload', 10000);
    assert((await count(owner.page, 'composer')) === 0, 'reloaded closed incident remains read-only');

    const late = await actor('LateJoiner');
    await late.page.goto(info.inviteUrl, { waitUntil: 'domcontentloaded' });
    await waitFor(late.page, 'join-page', 'late join page');
    await fill(late.page, 'join-name', 'Late Responder');
    await tap(late.page, 'incident-join', 'late join attempt');
    const lateError = await waitUntil(() => text(late.page, 'join-error'), 'late join rejection error', 8000);
    assert(lateError.length > 0, `closed incident rejects late join: ${lateError}`);
    assert((await count(late.page, 'incident-panel')) === 0, 'late join does not enter closed incident');
    assert(late.page.url().includes(info.id), 'late join remains on join gate for the incident');

    const token = guestSession?.token;
    assert(token, 'guest token available for direct post-close API check');
    const blocked = await guest.page.evaluate(async ({ apiUrl, id, token: authToken }) => {
      const response = await fetch(`${apiUrl}/api/incidents/${encodeURIComponent(id)}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken}` },
        body: JSON.stringify({ text: 'Must be rejected after close', clientMessageId: 'qa-closed-attempt' }),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    }, { apiUrl: config.apiUrl, id: info.id, token });
    assert([403, 409].includes(blocked.status), `closed incident rejects new messages, got ${blocked.status} ${JSON.stringify(blocked.body)}`);
    return { incidentId: info.id, historyEvents: history.length, lateJoinError: lateError, postCloseStatus: blocked.status };
  },
});

test({
  name: 'Participant permissions and token isolation',
  level: 'Level 2',
  category: 'Access and security',
  tags: ['security', 'permissions', 'access'],
  async run({ actor }) {
    const owner = await actor('Owner');
    const info = await startIncident(owner, { name: 'QA Security Incident', ownerName: 'Commander Maya' });
    const guest = await actor('Guest');
    const guestSession = await joinViaInvite(guest, info.inviteUrl, { name: 'Alex Responder', role: 'Field responder' });
    await waitParticipant(owner.page, 'Alex Responder');
    assert((await count(guest.page, 'incident-invite')) === 0, 'guest has no invite UI');
    const guestBody = await guest.page.evaluate(() => document.body.innerText);
    assert(!guestBody.includes(info.code), 'guest page never contains the access code');

    const anonymous = await guest.page.evaluate(async ({ apiUrl, id }) => {
      const response = await fetch(`${apiUrl}/api/incidents/${encodeURIComponent(id)}`);
      return { status: response.status, body: await response.json().catch(() => null) };
    }, { apiUrl: config.apiUrl, id: info.id });
    assert([401, 403].includes(anonymous.status), `unauthenticated state read rejected, got ${anonymous.status}`);

    const guestState = await guest.page.evaluate(async ({ apiUrl, id, token }) => {
      const response = await fetch(`${apiUrl}/api/incidents/${encodeURIComponent(id)}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    }, { apiUrl: config.apiUrl, id: info.id, token: guestSession.token });
    assert(guestState.status === 200, 'guest can read incident state with own token');
    assert(guestState.body?.accessCode === undefined || guestState.body?.accessCode === null, 'guest state omits access code');
    assert(guestState.body?.viewerId === guestSession.participantId, 'guest state is scoped to guest viewer');

    const endAttempt = await guest.page.evaluate(async ({ apiUrl, id, token }) => {
      const response = await fetch(`${apiUrl}/api/incidents/${encodeURIComponent(id)}/end`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: '{}',
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    }, { apiUrl: config.apiUrl, id: info.id, token: guestSession.token });
    assert([401, 403].includes(endAttempt.status), `guest cannot end incident, got ${endAttempt.status} ${JSON.stringify(endAttempt.body)}`);
    assert((await text(owner.page, 'incident-status')) === 'open', 'incident remains open after guest end attempt');
    return { anonymousStatus: anonymous.status, guestStateStatus: guestState.status, endAttemptStatus: endAttempt.status };
  },
});

/* -------------------------------------------------------------------------- */
/* Level 2: video                                                              */
/* -------------------------------------------------------------------------- */

test({
  name: 'Video plays live and follows the selected drone',
  level: 'Level 2',
  category: 'Video streaming',
  tags: ['video', 'whep', 'video-wrong-stream'],
  async run({ actor, shot: saveShot }) {
    await startVideo({ action: 'start' });
    try {
      const owner = await actor('Owner');
      await startIncident(owner, { name: 'QA Video Live Incident', ownerName: 'Commander Maya' });
      await front(owner);
      await tap(owner.page, 'device-row-drone-1', 'select drone-1');
      const first = await waitLiveVideo(owner.page, 'drone-1', VIDEO_TIMEOUT);
      assert(first.currentTime > 0.2 && first.videoWidth > 0, 'drone-1 frames are rendering');
      assert(first.label.includes('Drone 1'), `tile label names drone 1: ${first.label}`);
      assert(first.playingUrl.endsWith('/drone-1/whep'), `drone-1 WHEP URL active: ${first.playingUrl}`);
      await saveShot(owner, 'video-live-drone-1');

      await tap(owner.page, 'device-row-drone-2', 'select drone-2');
      const second = await waitUntil(async () => {
        const video = await getVideo(owner.page);
        if (!video || video.tileId !== 'drone-2' || video.tag !== 'VIDEO') return null;
        return video.playingUrl === video.targetUrl &&
          video.targetUrl.endsWith('/drone-2/whep') &&
          video.state === 'playing' &&
          video.freshness === 'live' &&
          video.currentTime > 0.2 &&
          video.videoWidth > 0
          ? video
          : null;
      }, 'drone-2 live video follows selection', VIDEO_TIMEOUT, 350);
      assert(second.playingUrl.endsWith('/drone-2/whep'), `switched stream URL matches selection: ${second.playingUrl}`);
      assert(second.label.includes('Drone 2'), `tile label updates to drone 2: ${second.label}`);
      await saveShot(owner, 'video-live-drone-2');
      return {
        first: { tileId: first.tileId, targetUrl: first.targetUrl, currentTime: first.currentTime, width: first.videoWidth },
        second: { tileId: second.tileId, playingUrl: second.playingUrl, currentTime: second.currentTime, width: second.videoWidth },
      };
    } finally {
      await stopVideo();
    }
  },
});

test({
  name: 'Frozen video stops looking live',
  level: 'Level 2',
  category: 'Video streaming',
  tags: ['video', 'faults', 'freshness', 'frozen-video-live'],
  async run({ actor, shot: saveShot }) {
    await startVideo({ action: 'start', deviceId: 'drone-1' });
    try {
      const owner = await actor('Owner');
      await startIncident(owner, { name: 'QA Video Freeze Incident', ownerName: 'Commander Maya' });
      await front(owner);
      await tap(owner.page, 'device-row-drone-1', 'select drone-1');
      const live = await waitLiveVideo(owner.page, 'drone-1', VIDEO_TIMEOUT);
      assert(live.freshness === 'live', 'video starts live');
      await api('/api/control/fault', { method: 'POST', body: { kind: 'video-freeze', deviceId: 'drone-1', seconds: 60 } });
      let frozen;
      try {
        frozen = await waitUntil(async () => {
          const video = await getVideo(owner.page);
          if (!video || video.tag !== 'VIDEO') return null;
          const age = Number(video.frameAge || 0);
          const notLive = video.freshness === 'stale' || video.freshness === 'disconnected';
          return notLive ? { ...video, numericAge: age } : null;
        }, 'frozen video freshness leaves live', 15000, 300);
      } catch (error) {
        const current = await getVideo(owner.page);
        throw new Error(`${error.message}; current video=${JSON.stringify(current)}`);
      }
      assert(frozen.numericAge > 3500 || frozen.state !== 'playing', `frozen frame age advanced or player disconnected: ${JSON.stringify(frozen)}`);
      assert(frozen.freshness !== 'live', `frozen video is not shown as live (${frozen.freshness})`);
      assert(frozen.tileFreshness !== 'live', `video badge is not live while frozen (${frozen.tileFreshness})`);
      await saveShot(owner, 'video-frozen-stale');

      await api('/api/control/fault', { method: 'DELETE' });
      const recovered = await waitUntil(async () => {
        const video = await getVideo(owner.page);
        return video?.state === 'playing' && video.freshness === 'live' && video.videoWidth > 0 ? video : null;
      }, 'video recovers after freeze clears', 22000, 400);
      const before = recovered.currentTime;
      await wait(1300);
      const after = await getVideo(owner.page);
      assert(after && after.currentTime !== null && after.currentTime !== before, `video frames advance after recovery (${before} -> ${after?.currentTime})`);
      return {
        frozen: { freshness: frozen.freshness, tileFreshness: frozen.tileFreshness, frameAgeMs: frozen.numericAge, state: frozen.state },
        recovered: { currentTimeBefore: before, currentTimeAfter: after.currentTime, freshness: after.freshness },
      };
    } finally {
      await api('/api/control/fault', { method: 'DELETE' }).catch(() => undefined);
      await stopVideo();
    }
  },
});

/* -------------------------------------------------------------------------- */
/* Level 2: responsive and accessibility                                       */
/* -------------------------------------------------------------------------- */

async function pageAccessibilityAudit(page) {
  return page.evaluate(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const accessibleName = (element) => {
      const aria = element.getAttribute('aria-label');
      if (aria && aria.trim()) return aria.trim();
      const labelledby = element.getAttribute('aria-labelledby');
      if (labelledby) {
        const joined = labelledby
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent || '')
          .join(' ')
          .trim();
        if (joined) return joined;
      }
      if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) {
        const labels = [...(element.labels || [])].map((label) => (label.textContent || '').trim()).filter(Boolean);
        if (labels.length > 0) return labels.join(' ');
      }
      const text = (element.innerText || element.textContent || '').trim();
      if (text) return text;
      return (element.getAttribute('title') || '').trim();
    };
    const controls = [...document.querySelectorAll('button,input,select,textarea,[role="button"],[role="tab"],[role="application"]')].filter(visible);
    const unnamed = controls.filter((element) => !accessibleName(element)).map((element) => element.outerHTML.slice(0, 140));
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    return { controls: controls.length, unnamed, overflow };
  });
}

test({
  name: 'Mobile layout and accessibility basics',
  level: 'Level 2',
  category: 'Responsive and accessibility',
  tags: ['mobile', 'responsive', 'accessibility', 'visual'],
  async run({ actor, shot: saveShot }) {
    const mobile = await actor('Mobile', {
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await mobile.page.goto(`${config.webUrl}/`, { waitUntil: 'domcontentloaded' });
    await waitFor(mobile.page, 'landing-page', 'mobile landing page', 12000);
    const landingAudit = await pageAccessibilityAudit(mobile.page);
    assert(landingAudit.overflow <= 1, `landing has no horizontal overflow, got ${landingAudit.overflow}px`);
    assert(landingAudit.unnamed.length === 0, `landing controls have accessible names: ${landingAudit.unnamed.join(' | ')}`);
    await saveShot(mobile, 'mobile-landing');

    const info = await startIncident(mobile, { name: 'QA Mobile Incident', ownerName: 'Commander Maya', locationLabel: 'Dock 3' });
    await mapReady(mobile.page);
    const incidentAudit = await pageAccessibilityAudit(mobile.page);
    assert(incidentAudit.overflow <= 1, `cockpit has no horizontal overflow on mobile, got ${incidentAudit.overflow}px`);
    assert(incidentAudit.unnamed.length === 0, `cockpit controls have accessible names: ${incidentAudit.unnamed.join(' | ')}`);
    assert((await attr(mobile.page, 'map-canvas', 'role')) === 'application', 'map exposes application role');
    assert((await attr(mobile.page, 'map-canvas', 'aria-label')) === 'Incident map', 'map has accessible label');
    assert((await attr(mobile.page, 'message-list', 'aria-live')) === 'polite', 'message list is a polite live region');
    assert((await attr(mobile.page, 'message-input', 'aria-label')) === 'Message', 'message input has accessible label');

    const geometry = await mobile.page.evaluate(() => {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const rectOf = (id) => {
        const element = document.querySelector(`[data-testid="${id}"]`);
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
      };
      return {
        viewport,
        title: rectOf('incident-title'),
        map: rectOf('map-canvas'),
        composer: rectOf('message-input'),
        tabs: rectOf('tab-respond'),
      };
    });
    assert(geometry.map && geometry.map.width > 250 && geometry.map.height > 150, `map visible on mobile: ${JSON.stringify(geometry.map)}`);
    assert(geometry.composer && geometry.composer.width > 150 && geometry.composer.height > 20, `composer visible on mobile: ${JSON.stringify(geometry.composer)}`);
    assert(geometry.tabs && geometry.tabs.width > 30, `tabs visible on mobile: ${JSON.stringify(geometry.tabs)}`);
    for (const [name, rect] of Object.entries({ title: geometry.title, map: geometry.map, composer: geometry.composer, tabs: geometry.tabs })) {
      assert(rect.left >= -1 && rect.right <= geometry.viewport.width + 1, `${name} stays inside mobile viewport horizontally: ${JSON.stringify(rect)}`);
    }
    await saveShot(mobile, 'mobile-cockpit');

    await tap(mobile.page, 'tab-timeline', 'open mobile timeline');
    await waitFor(mobile.page, 'incident-history', 'mobile timeline');
    const historyBox = await mobile.page.evaluate(() => {
      const element = document.querySelector('[data-testid="incident-history"]');
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    });
    assert(historyBox && historyBox.width > 200 && historyBox.height > 40, `timeline visible on mobile: ${JSON.stringify(historyBox)}`);
    await tap(mobile.page, 'tab-respond', 'back to respond tab');
    await waitFor(mobile.page, 'composer', 'composer after tab switch');
    await waitUntil(async () => (await count(mobile.page, 'composer')) === 1, 'composer restored');

    return {
      incidentId: info.id,
      landingControls: landingAudit.controls,
      cockpitControls: incidentAudit.controls,
      overflow: { landing: landingAudit.overflow, cockpit: incidentAudit.overflow },
      geometry,
    };
  },
});

/* -------------------------------------------------------------------------- */
/* Runner                                                                      */
/* -------------------------------------------------------------------------- */

function slugify(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--headed')) config.headless = false;
  const filterIndex = args.indexOf('--filter');
  const filterText = filterIndex >= 0 ? args[filterIndex + 1] : process.env.QA_FILTER;
  const filter = filterText ? new RegExp(filterText, 'i') : null;
  const selected = tests.filter((item) =>
    !filter || filter.test(`${item.name} ${item.level} ${item.category} ${(item.tags || []).join(' ')}`),
  );

  if (args.includes('--list')) {
    for (const item of selected) console.log(`${item.level} | ${item.category} | ${item.name}`);
    return;
  }
  if (selected.length === 0) {
    console.error(`No tests match filter: ${filterText}`);
    process.exitCode = 1;
    return;
  }

  await prepareArtifacts();
  const report = {
    startedAt: new Date().toISOString(),
    webUrl: config.webUrl,
    apiUrl: config.apiUrl,
    checks: [],
    healthy: false,
  };

  let health = null;
  let preflightError = null;
  try {
    health = await api('/api/health');
    report.health = health;
    await api('/api/control/fault', { method: 'DELETE' });
    await api('/api/control/sim', { method: 'POST', body: { action: 'reset' } });
    await api('/api/control/sim', { method: 'POST', body: { action: 'start' } });
    await api('/api/control/telemetry-schema', { method: 'POST', body: { fields: {} } });
    await api('/api/control/video', { method: 'POST', body: { action: 'stop' } }).catch(() => undefined);
    await wait(1400);
  } catch (error) {
    preflightError = error.message;
  }
  if (preflightError) {
    console.error(`Preflight failed: ${preflightError}`);
    report.checks.push({
      name: 'Harness preflight',
      level: 'Preflight',
      category: 'Environment',
      status: 'failed',
      durationMs: 0,
      evidence: preflightError,
    });
    await writeFile(path.join(config.artifactsDir, 'qa-report.json'), `${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = 1;
    return;
  }
  if (health?.simulator !== 'connected' || health?.video !== 'up') {
    console.warn(`Warning: service health is simulator=${health?.simulator} video=${health?.video}`);
  }
  console.log(`QA harness against ${config.webUrl} (API ${config.apiUrl}); ${selected.length} tests`);
  console.log(`Preflight: simulator=${health?.simulator} video=${health?.video} uptime=${health?.uptime}`);

  const browser = await chromium.launch({
    headless: config.headless,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  });

  let failures = 0;
  for (let index = 0; index < selected.length; index += 1) {
    const definition = selected[index];
    const slug = `${String(index + 1).padStart(2, '0')}-${slugify(definition.name)}`;
    const started = Date.now();
    const sessions = [];
    const artifacts = [];
    const contexts = [];
    let sharedContext = null;
    const actor = async (label, contextOptions = {}) => {
      const isolated = contextOptions.isolated === true;
      const options = { ...contextOptions };
      delete options.isolated;
      if (isolated) {
        const context = await createActorContext(browser, options);
        contexts.push(context);
        const created = await createActorOnContext(context, label);
        sessions.push(created);
        return created;
      }
      if (!sharedContext) {
        sharedContext = await createActorContext(browser, options);
        contexts.push(sharedContext);
      }
      const created = await createActorOnContext(sharedContext, label);
      sessions.push(created);
      return created;
    };
    const boundShot = async (target, name) => {
      const artifact = await shot(target, `${slug}-${name}`);
      artifacts.push(artifact);
      return artifact;
    };
    let result;
    try {
      const details = await definition.run({ actor, shot: boundShot });
      for (const session of sessions) {
        if (session.errors.length > 0) {
          throw new Error(`unexpected browser errors on ${session.label}: ${session.errors.join(' || ')}`);
        }
      }
      result = {
        name: definition.name,
        level: definition.level,
        category: definition.category,
        tags: definition.tags || [],
        status: 'passed',
        durationMs: Date.now() - started,
        details: details ?? null,
        artifacts,
      };
      console.log(`[PASS] ${definition.level} | ${definition.name} (${(result.durationMs / 1000).toFixed(1)}s)`);
    } catch (error) {
      failures += 1;
      const evidence = error?.message ?? String(error);
      for (const session of sessions) {
        if (session.page.isClosed()) continue;
        try {
          const artifact = await shot(session.page, `${slug}-failure-${slugify(session.label)}`);
          artifacts.push(artifact);
        } catch {
          // Screenshot is best-effort evidence only.
        }
      }
      result = {
        name: definition.name,
        level: definition.level,
        category: definition.category,
        tags: definition.tags || [],
        status: 'failed',
        durationMs: Date.now() - started,
        evidence,
        artifacts,
      };
      console.log(`[FAIL] ${definition.level} | ${definition.name} (${(result.durationMs / 1000).toFixed(1)}s)`);
      console.log(`       ${evidence}`);
    } finally {
      for (const context of contexts) await context.close().catch(() => undefined);
      await api('/api/control/fault', { method: 'DELETE' }).catch(() => undefined);
      await api('/api/control/telemetry-schema', { method: 'POST', body: { fields: {} } }).catch(() => undefined);
      await api('/api/control/video', { method: 'POST', body: { action: 'stop' } }).catch(() => undefined);
    }
    report.checks.push(result);
  }
  await browser.close();

  report.finishedAt = new Date().toISOString();
  report.healthy = failures === 0;
  report.summary = {
    total: report.checks.length,
    passed: report.checks.filter((item) => item.status === 'passed').length,
    failed: report.checks.filter((item) => item.status === 'failed').length,
  };
  const reportPath = path.join(config.artifactsDir, 'qa-report.json');
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n${report.summary.passed}/${report.summary.total} checks passed; report: ${path.relative(process.cwd(), reportPath)}`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
