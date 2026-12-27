# Browser QA harness

`testing/run.mjs` is a Playwright-driven, black-box QA suite for the Live Incident Response feature. It exercises the real UI, Socket.IO namespace, WebRTC video and fault injection endpoints; it does not inspect source code and never reads `/api/bugs` or `/api/product-flags`.

## Run

Prerequisites: Node 20+, `npm install`, Playwright Chromium (`npx playwright install chromium`), and the stack running with the backend, simulator, frontend and MediaMTX healthy.

```bash
npm run test:qa                     # full 17-scenario run (local dev URLs)
node testing/run.mjs --list         # list scenarios
node testing/run.mjs --filter "marker|video"   # regex filter over name/level/category/tags
node testing/run.mjs --headed       # watch a run
```

Local development defaults to `http://localhost:5173` and API `http://localhost:4000`. Override with `QA_WEB_URL`, `TEST_API_URL`, `QA_ARTIFACTS_DIR`, or `QA_HEADED=1`. The harness resets the simulator, clears faults/schema and stops video in preflight; each scenario also cleans up faults, schema and video. It never toggles product bugs.

Every run rewrites `testing/artifacts/qa-report.json` and failure screenshots under `testing/artifacts/` (gitignored). A JSON check records level, category, tags, duration, status, evidence summary and artifact paths.

## Coverage

| Level | Scenario | Main assertions |
|---|---|---|
| 1 | Incident start, invite and guest join | incident starts, invite/code generated, guest joins, live presence/location share |
| 1 | Landing and invite validation errors | bad reference and wrong code are rejected, no session stored, no extra participant |
| 1 | Telemetry live freshness and dynamic schema fields | live drone telemetry, battery/altitude/heading, dynamic schema fields, reset |
| 1 | Closed incident is read-only and preserved | close, read-only banners, timeline retained, reload restore, invite disabled |
| 2 | Shared markers sync, rename and move | marker create/rename/move, revision sync across users, Cesium entity coordinates |
| 2 | Broadcast message with marker context, attachment and delivery acks | marker target, PNG attachment decode, delivery receipts, single copy |
| 2 | Direct messages stay private | DM recipients and delivery receipt exclude observer; observer DOM clean |
| 2 | Urgent request handling lifecycle | urgent/open state, banner/locate, handled-by attribution, completion, dismiss |
| 2 | Socket reconnect and outage recovery are idempotent | server kick and refusal windows recover, message list has one copy |
| 2 | Telemetry ages to stale during outage | freshness passes delayed then stale during socket-drop, recovers live |
| 2 | Timeline attribution and chronology | actor attribution, unique increasing sequence, count label, detail text |
| 2 | Video plays live and follows the selected drone | WHEP frames playing live for drone-1 then drone-2 after selection |
| 2 | Frozen video stops looking live | video-freeze stops live freshness, clear fault recovers live frames |
| 3 | Duplicate-name join reuses the same participant | repeated same-name join keeps one row and existing identity |
| 3 | Three participants update in real time | three browser actors exchange markers/messages; all converge |
| 3 | Participant permissions and token isolation | guest cannot read owner invite code; invalid tokens rejected |
| 3 | Mobile layout and accessibility basics | phone viewport, no horizontal overflow, touch targets, labelled controls |

Each scenario runs in real Chromium. Non-focused actors are marked hidden via an init script so Cesium skips background rendering on software WebGL; `front()` switches the visible tab before map-sensitive checks and screenshots. Scenarios that depend on browser storage isolation use separate contexts.

## Mutation verification

The product has nine switchable defects (`POST /api/bugs/:name {enabled:true}`, `DELETE /api/bugs`). They were toggled one at a time outside the harness; the targeted scenario failed, then bugs were cleared. Results are recorded in `testing/evidence/bug-verification.json`.

| Bug | Targeted scenario | Observed failure |
|---|---|---|
| `duplicate-join` | Duplicate-name join reuses the same participant | two participant rows for same name |
| `stale-marker` | Shared markers sync, rename and move | moved marker keeps old coordinates |
| `video-wrong-stream` | Video plays live and follows the selected drone | drone-2 selection never shows drone-2 stream |
| `frozen-video-live` | Frozen video stops looking live | frozen tile stays `live` after frame age grows |
| `stale-telemetry-live` | Telemetry ages to stale during outage | freshness never becomes `stale` |
| `dropped-broadcast` | Broadcast message with marker context, attachment and delivery acks | teammates never receive updated state |
| `reconnect-duplicate` | Socket reconnect and outage recovery are idempotent | message duplicated after reconnect |
| `dm-leak` | Direct messages stay private | observer receives the DM |
| `audit-misattribution` | Timeline attribution and chronology | guest event attributed to owner id/name |

Healthy baseline: 17/17 passed. Report copy: `testing/evidence/healthy-report.json`.
