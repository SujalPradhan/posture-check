# Posture check

On-device posture and upper-body wellness detector for office workers. Runs in the browser with MediaPipe face, pose and hand landmarkers. Video never leaves the device and nothing is uploaded.

Every posture check is a change from your own baseline (10 s of sitting upright), not a clinical measurement. It also tracks blinks, the 20-20-20 rule, sitting time, stillness and face touching.

Live: https://posture-check-602.pages.dev

## Run

    npm install
    npm run dev

## Scripts

- `npm run check` type check
- `npm test` unit tests (node:test via tsx)
- `npm run test:browser` build, then headless Playwright test with a fake camera. Screenshots go to `./test-output` (gitignored); set `POSTURE_SHOTS` and `POSTURE_REPORT_SHOTS` to change that

## History and report

History is stored in IndexedDB as one record per minute (seconds good, seconds per issue, cannot assess, away, blinks, incomplete blinks, face touches, breaks, 20-20-20 done and missed) and kept for 90 days. Calibration and settings stay in localStorage. Export as JSON or CSV, or clear everything, from Settings under Data.

The Stats view shows good posture for the last hour, 4 hours, today or 7 days, a trend chart, the causes of bad posture and eye, sitting and face-touch summaries. The Report view turns the stored numbers into plain-language advice with fixed rules and templates on the device. It is general ergonomic guidance, not a medical diagnosis.

Tracking only happens while the page is open. Data is saved at least every 30 seconds and when the page is hidden or closed.

Advice rules (thresholds in `RULES` in `src/core/report.ts`): a report needs 20 min tracked and 10 min judged. Posture advice applies below 90% good with at least 5 min of bad posture; a cause is reported at 3 min or more and 15% or more of bad time. Low blink rate: 5 min or more watched and an average under 10 per minute, or 30% or more of the time under 8 per minute. Long sitting: an unbroken stretch of 60 min or more. Patterns: a drop of 15 points or more after an hour of the day, and a drop of 15 points or more in the last hour of sitting stretches of 90 min or more.

## Sample data and demo

"See a sample day" loads a simulated week (seeded generator in `src/core/sample.ts`) into a separate in-memory store. Real history is never read or written while it is shown, a "Showing sample data" bar stays on screen, and Exit restores the real view. Exports are labelled sample. "Play sample session" drives the live view for about 90 s from a scripted landmark stream through the real engine (`src/core/session.ts`), with nothing saved. `POSTURE_DEMO_SHOTS` sets where the browser test writes the demo screenshots.

## Group sessions

A host starts a group in one click and shows a QR code and a five character code. Members open the join link (or type the code), enter a name, and keep tracking on their own device. The host sees a live board.

Shared with the group: the member's name, a status code (good, issue, away, calibrating, paused, unknown), the issue type while in the issue state, the percentage of judged seconds with good posture this session, and seconds tracked. Never leaves the device: video, images, landmarks, history, settings. The relay drops every other field. Solo use needs no relay.

Code: `relay/` holds the room logic (`room.mjs`), the Cloudflare Worker with a Durable Object (`worker.mjs`, `wrangler.jsonc`) and a Node twin for local use (`local.mjs`). `src/group/` is the browser client (create, host connection, member connection, join link, QR, percentage helper).

UI: the Group tab. A host taps Start a group and gets a QR code, the code, the join link, a full screen mode and a live board (people out of line first). Members open the link or type the code, give a name, and a bar shows the group while they track as normal. The host group and the member's membership are kept in the tab's sessionStorage so a reload reconnects. `npm run test:group` runs a local relay and several browsers end to end. On localhost, `?relay=http://localhost:PORT` points the app at another relay port.

Run locally: `npm run relay:local` starts the relay on port 8788. The app falls back to it on localhost and 127.0.0.1 when `VITE_RELAY_ORIGIN` is not set. `npm run relay:dev` runs the Worker under wrangler instead.

Deploy relay and site together: set `RELAY_ORIGIN` to the relay URL (https), then run `npm run deploy:groups`. It stops with a message if `RELAY_ORIGIN` is unset, deploys the relay, builds with `VITE_RELAY_ORIGIN` set and publishes the site. `npm run deploy` still publishes the site alone, with groups off.

Step by step:

1. `npm run relay:deploy` publishes the Worker `posture-check-relay` and prints its URL.
2. Make sure the app's origin is in `ALLOWED_ORIGINS` in `relay/wrangler.jsonc` (production page plus localhost dev origins), then deploy again if you changed it.
3. Build the app with `VITE_RELAY_ORIGIN=https://<worker-url> npm run build`, then publish the site as usual. Without the variable, groups are off outside localhost.

## Layout

- `src/core/` pure logic with no DOM access: features, calibration, judge, blink detector, timers, face touch, spot-check schedule, engine, per-minute records (`minutes`), range stats (`insights`), advice rules (`report`), export, history store
- `relay/` group relay, `src/group/` group client
- `src/db.ts` IndexedDB backend, `src/vision.ts`, `src/ticker.ts`, `src/main.ts`, `src/ui.ts`, `src/stats-ui.ts` camera, models and UI

The core takes plain landmark frames, so it can be reused wherever MediaPipe already runs.

## Licence

MIT

## Views

Each view is a `[data-v="name"]` section directly inside `#main` with a matching `.tab[data-view="name"]` button. To add one, add both, add the name to `VIEWS` in `src/main.ts`, and optionally register `viewHooks[name] = { render, enter }` for views that draw themselves.
