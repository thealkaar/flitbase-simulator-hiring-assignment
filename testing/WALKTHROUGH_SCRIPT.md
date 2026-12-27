# Live Incident Response — Walkthrough Video Script

Target length: **8–9 minutes**. Sections marked **★ mandatory** make a good 5-minute cut.

## Before recording

- Use three separate browser profiles so each person has their own saved session (`lir.session.v1`):
  - Owner: “Maya”, normal Chrome profile
  - Responder: “Arjun”, incognito or Edge profile
  - Observer: “Priya”, a third profile
- Reset everything before recording:
  - Open the dashboard at `http://localhost:4000/dashboard`: click Simulator **Reset**, then **Start**; click **Start all video**; click **Clear all faults**; click **Clear product bugs**.
  - Wait until the cockpit video tiles show **live**.
- Prepare one small PNG file named `demo-evidence.png` for the photo attachment demo.
- Keep the dashboard and a terminal open for the fault and test sections.
- Start a fresh incident for each recording take.

---

## 0:00–0:30 — Opening

**[SCREEN: Cockpit with an incident open, or the landing page for a clean start.]**

**SAY:**
> Hi, I’m [name]. This is my Live Incident Response feature for the FlytBase drone cockpit. The goal is simple: give everyone responding to an incident one shared view. That means markers on a map, drone video and live data with honest freshness labels, team chat, and a timeline that stays correct after disconnects and after the incident is closed. I’ll show the feature working with several people, then explain how it works, why I made the main choices, and how I tested it.

---

## 0:30–1:10 — What the product does ★ mandatory

**[SCREEN: Landing page.]**

**SAY:**
> Everything starts with one incident. The owner creates the incident and gets an invite link plus a 10-character access code. Responders join from the link, and they must enter the code. Inside the cockpit, the existing map, device list, video and telemetry stay as the main operations view. A new Incident panel adds the team tools: briefing, participants, markers, requests, messages and timeline.
>
> I kept the original cockpit read-only and added incident behavior in its own panel, backend module and socket room. This lowered the risk of breaking the original drone cockpit, kept the code separated, and made the new feature easier to test on its own. Shared types stay in the protocol package.

---

## 1:10–1:55 — How it works and the main choices ★ mandatory

**[SCREEN: `DESIGN.md`, the architecture/decisions section, or a simple diagram.]**

**SAY:**
> Here is the basic setup. The browser uses normal REST calls when someone changes something. It uses a dedicated Socket.IO channel to receive live updates. The backend is the single source of truth. For each change, it checks the person’s token, takes the actor’s name from that token, updates the incident, adds a history entry with server time, saves the incident to a JSON file, and sends each person only the data they are allowed to see.
>
> I chose REST for changes and sockets for live updates because a change needs a clear yes or no, while other people need to see it right away. After every change, the server sends the full current incident state instead of only sending what changed. This makes reconnecting easy: a client just receives the latest state and is back in sync. The downside is bigger messages, which is fine for a small incident team and can be made smaller later.
>
> The invite code and each person’s private token work like keys. The server stores only a one-way fingerprint of each token, not the token itself. The owner gets the invite code; other people do not. Direct messages are filtered on the server before they are sent, so someone outside the conversation never receives them. I did not add user accounts or a database because the assignment does not need them, and one JSON file is enough for this local single-server demo.

---

## 1:55–2:50 — Start an incident and join with several people ★ mandatory

**[SCREEN: Owner profile on `localhost:5173`.]**

**ACTIONS:**
1. Incident name: `Warehouse fire - Pier 9`
2. Your name: `Maya`
3. Your role: `Incident commander`
4. Site label: e.g. `Pier 9 warehouse`; leave the coordinates as they are or enter the site.
5. Click **Start incident**.
6. In the Incident panel, click **Copy** next to the invite link.

**SAY:**
> I’m Maya, the incident owner. I enter the incident name, my name and the site. The server creates the incident, my owner profile, the tokens and the first history entry. I can copy the invite link and share the access code separately.

**[SCREEN: Responder incognito window. Paste the invite URL. It opens the Join page with the incident ID and code already filled in.]**

**ACTIONS:**
1. Open the invite link in Arjun’s profile.
2. Name: `Arjun`, Role: `Field responder`.
3. Click **Join incident**.
4. Repeat in Priya’s profile as `Priya`, role `Observer` or `Operations`.
5. Go back to Maya’s window.

**SAY:**
> I’m using separate browser profiles on purpose because the app saves each person’s session in local storage. Separate profiles act like separate devices. The invite link fills in the incident ID and access code, and the responder only enters their name and role. When Arjun and Priya join, they show up in Maya’s participant list right away, with no page refresh. Each join creates a person and their own token. The role is just a label; the server enforces what each person can do.

---

## 2:50–3:55 — Shared map, locations and markers ★ mandatory

**[SCREEN: Arjun’s window, left Incident panel.]**

**ACTIONS:**
1. Under **My location**, keep or enter the coordinates and click **Share location**.
2. Switch to Maya’s window, point to Arjun’s location freshness, and click **Locate** next to Arjun.
3. Add a marker:
   - Label: `LZ Alpha`
   - Type: `Point`
   - Click **Pick on map**, choose a visible point on the map, then confirm the spot.
   - Click **Add marker** if it was not added automatically, or use the form directly.

**SAY:**
> Responders can share their GPS location or type one in. The map shows each person with a freshness label. Locate moves the map to that person. Markers can be typed in or placed by clicking the map. A marker can be a single point or an area with a radius.

**[SCREEN: Arjun renames the marker, then moves it. Show Maya’s map and list updating.]**

**ACTIONS:**
1. In Arjun’s marker list, click **Edit**, rename it to `LZ Alpha - north gate`, and save.
2. Click **Move**, pick a new point on the map, and confirm.
3. Point out the revision number and the new coordinates on Maya’s side.

**SAY:**
> Marker changes are checked by the server and saved as a new revision. A rename or move is sent to everyone. I chose clear revision numbers and server-confirmed updates instead of local-only edits. That way one person cannot silently overwrite another person’s marker, and everyone ends up with the same coordinates. Marker creation, rename and move are also saved in the history.

---

## 3:55–5:10 — Messages, private DM, photo and urgent request ★ mandatory

**[SCREEN: Arjun’s message box.]**

**ACTIONS:**
1. Keep the kind as **Message** and recipients as Everyone.
2. Choose marker context `LZ Alpha - north gate`.
3. Type: `North side needs medic support. Photo attached.`
4. Attach `demo-evidence.png`.
5. Click **Send**.
6. Point to the message, the marker target button, the photo and the delivery receipt, for example: `Delivered to 2/2`.

**SAY:**
> Messages can be linked to a marker, so an update or request shows where it belongs on the map. Photos are shown in the message. For my own messages, I show a delivery receipt based on the people who should receive it. I linked messages to markers instead of adding separate map comments, so the same conversation works in the list and in the timeline.

### Direct message

**ACTIONS:**
1. In Arjun’s participant list, click **DM** next to Maya.
2. Type: `North gate is blocked, use the east entrance.`
3. Send.
4. Show the message label `DM — Maya` on Arjun’s and Maya’s screens.
5. Switch to Priya’s window and point out that the DM is not there.

**SAY:**
> A direct message goes only to the chosen people. Priya does not get this message at all. The server removes it before sending data to Priya; it is not just hidden on the screen. For a small incident team, this token-and-permission model gives useful privacy without adding a full login system.

### Urgent request

**ACTIONS:**
1. In Arjun’s message box, change the kind to **Request**.
2. Tick **Urgent**.
3. Marker context: `LZ Alpha - north gate`.
4. Type: `Need medic and extinguisher at LZ Alpha.`
5. Send.
6. Switch to Maya’s window:
   - Show the **URGENT** banner.
   - Click **Locate** to move to the marker.
   - Click **Acknowledge** to close the banner.
   - In the **Requests** section, click **Mark handled**.
7. Switch back to Arjun and show the request is now done and `handled by Maya`.

**SAY:**
> A request is just a message with the kind set to request, not a separate object. That keeps one chat list, one timeline and one marker link. Urgent is only an attention flag. It shows a banner with Locate and Acknowledge buttons, but the real status is handled or open. Marking it handled records who did it and updates everyone. Acknowledge only closes the banner on that person’s screen; it does not mark the request as done.

---

## 5:10–6:05 — Video, live data and honest freshness ★ mandatory (optional: shorten the socket part)

**[SCREEN: Maya’s cockpit, Devices and video tile.]**

**ACTIONS:**
1. Select Drone 1, then Drone 2 in the device list.
2. Point out that the video title changes to the selected drone and plays that drone’s stream.
3. Point out the live data values and extra fields.

**SAY:**
> Selecting a drone changes both the data and the video. The video tile follows the selected drone and connects to that drone’s MediaMTX stream. I used WebRTC with WHEP because it gives low-delay live video without writing a new video server. The backend decides which stream URL each drone uses, so the frontend just plays what it is given.

**[SCREEN: Dashboard faults section.]**

**ACTIONS:**
1. In **Faults**, choose Drone 1 in the video device dropdown, then click **Freeze** for 10 seconds.
2. Set **Drop telemetry** to `100%`, `for 10 s`, then click **Drop telemetry**.
3. Switch to the cockpit and let it run for about 8–9 seconds while talking.
4. Point out that video freshness moves from live to delayed/stale and the frame age grows. The data badges also age while the incident socket is still connected.
5. In the dashboard, click **Clear all faults**.
6. Back in the cockpit, show the video returns to live and the data freshness recovers.

**SAY:**
> This is the most important trust feature. I freeze the video and drop the drone data while the socket is still connected. The video tile does not stay green just because the video connection is open. It watches real video frames, so freshness moves to delayed and then stale as the last frame gets older. Data freshness uses the time stamp inside each update, so old values become delayed and stale instead of looking live.
>
> I set the limits to live up to 3.5 seconds, delayed up to 8 seconds, and stale after 8 seconds. Connection status and data freshness are kept separate on purpose. A connected socket does not prove that the data or video is current. When I clear the faults, frames start arriving again and data time stamps move forward, so freshness recovers.
>
> **Optional socket demo:** click **Kick all clients**, set **Refuse connections** for 8 seconds and click it. Show the cockpit connection drop, then recover on its own after the time window, with no duplicate messages.

---

## 6:05–6:45 — Timeline, close and read-only record ★ mandatory

**[SCREEN: Maya’s Incident panel.]**

**ACTIONS:**
1. Open the **Timeline** tab.
2. Scroll through the entries: incident started, joins, location share, marker create/rename/move, messages, request sent/handled, and so on.
3. Point out names, roles, order and details.
4. Go back to **Respond** and click **End incident**.

**[SCREEN: Closed incident banner appears.]**

**SAY:**
> The timeline is the incident history. Entries are only added, never edited. Each entry gets its time from the server and its actor from the person’s token, so one person’s action cannot be credited to another, and a wrong browser clock cannot change the order. Now I end the incident as the owner. The incident becomes closed, the screen becomes read-only, and the server rejects any further changes. The invite link can no longer add new responders.

**ACTIONS:**
1. Refresh Maya’s browser and show the closed incident is restored from the saved session and server data.
2. Optionally switch to Arjun and show the read-only view or that joining a closed incident is rejected.

**SAY:**
> Refreshing brings back the closed incident as long as the person still has their saved session token, and the timeline is still there. I kept a closed state instead of deleting the incident because teams need to review an incident after it ends. Read-only is safer than allowing late changes.

---

## 6:45–7:45 — Browser tests and deliberate bugs ★ mandatory (live bug rerun optional for 5-minute version)

**[SCREEN: Terminal and `testing/README.md` or the report summary.]**

**SAY:**
> The browser test suite uses Playwright. It works like a real user: it clicks the real UI in real Chromium, uses the real Socket.IO connection, real WebRTC video and the fault controls. It does not import app internals. By design, it never reads `/api/bugs` or `/api/product-flags`, because then a test could know which bug was turned on and cheat. It covers 17 scenarios across the main flows, live sync, faults, reconnect, privacy, permissions, mobile layout and basic accessibility. The healthy result is 17 out of 17 passing, plus 36 unit tests and a passing TypeScript check.
>
> Browser tabs that are not being used are marked hidden, so Cesium does not draw the 3D map in the background. That made tests with several people much faster on machines without a strong graphics card. Tests that need separate browser storage get separate contexts. The simulator is also repeatable, so results do not change from run to run.

**[SCREEN: Terminal.]**

**ACTIONS:**
1. Run: `node testing/run.mjs --filter "Duplicate-name"`
2. Show that the scenario passes.
3. In the dashboard section **QA mutation switches - product bugs**, turn on `duplicate-join`. Point out the `bug-active` label.
4. Run: `node testing/run.mjs --filter "Duplicate-name"`
5. Show the failure: two participant rows for the same name, plus the saved failure screenshot.
6. In the dashboard, click **Clear product bugs**.
7. Run the same command again: `node testing/run.mjs --filter "Duplicate-name"`
8. Show that it passes again.

**SAY:**
> To show that the tests really catch the problems they claim to cover, I added nine bugs that can be switched on for testing. These are off by default. I turned each one on outside the test run and checked that the right test failed. With the duplicate-join bug on, joining twice with the same name creates a second participant row, and this test fails. After I clear the bug, the same test passes.
>
> I checked all nine: stale markers, the wrong video stream, a frozen video that still looks live, old data that still looks live, messages that never reach the team, duplicate messages after reconnect, a leaked direct message and the wrong person credited in the timeline. Each one made its target test fail. The results are saved in the evidence JSON.
>
> This also found a real bug in the app. After the server kicked a client, the reconnect timer was not cleared. A second kick-and-refuse window could leave the client stuck. The reconnect test found it, and I fixed it in the incident socket client. That is why I did this kind of testing: passing tests only matter if they fail when the behavior is wrong.

---

## 7:45–8:30 — Choices, limits and close ★ mandatory

**[SCREEN: Back to the cockpit or the limitations section of `DESIGN.md`.]**

**SAY:**
> To sum up the main choices: the backend is the single source of truth. REST handles changes, and Socket.IO sends the latest state. Each person has their own token, and the server decides who can see what. Times and actor names come from the server. Freshness is based on real data times and real video frames, not just the connection status. Tests behave like real users and are proven to fail when a bug is switched on.
>
> I also want to be clear about the limits. Data is saved in one JSON file for this single-server demo. A real product would need a proper database, safe handling of two changes at once, and support for more than one server. Sending the full incident state is fine for a small team, but very large incidents would need smaller updates or pages. The invite link and code work for this project, but a real product would need user accounts, invite expiry and rate limits. Photos are stored inside the message data; a real product would use file storage. Map tiles still need internet. I tested locally in Node mode with real MediaMTX and WebRTC. The Docker setup comes from the base project and was not available on this machine.
>
> Thanks for watching.

---

## If you need a ~5-minute version

Keep:

- 0:00 Opening
- 0:30 Product overview
- 1:10 How it works, shortened to 25 seconds
- 1:55 Start + join
- 2:50 Markers/location, one marker only
- 3:55 Messages + one urgent request; skip the photo or DM if needed
- 5:10 Freeze + clear fault; skip the socket fault
- 6:05 Timeline + close
- 6:45 Show the evidence report and summarize the bug tests; skip the live bug rerun
- 7:45 Limits and close

## Simple answers for “why did you choose this?”

| Choice | Why | Tradeoff |
|---|---|---|
| REST for changes, Socket.IO for live updates | Changes need a clear success or failure; others need to see them right away | More moving parts than one method |
| Server is the single source of truth | No two browsers can disagree about the incident state | Every change needs a server round trip |
| Send the full incident state each time | Reconnecting is simple and gets the client back in sync | Messages are bigger than sending only the change |
| Each person gets a private token | Works with invite links and gives server-enforced permissions | No full user account, invite expiry or easy key reset |
| Server filters direct messages | Private messages never leave the server for the wrong person | More filtering code on the backend |
| Requests are a kind of message | One chat list, one timeline and one marker link | Request data is tied to the message model |
| Freshness uses data times and real video frames | “Connected” does not mean current or playing | Need clear time limits that fit the use case |
| JSON file, no database | Simple, local and needs no extra service | Not robust enough for production or multiple servers |
| Real-browser tests plus deliberate bugs | Tests real user behavior and proves the tests can fail | Browser tests are slower and need real video services |
