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
- `npm run test:browser` build, then headless Playwright test with a fake camera

## Layout

- `src/core/` pure logic with no DOM access: features, calibration, judge, blink detector, timers, face touch, spot-check schedule, history, engine
- `src/vision.ts`, `src/ticker.ts`, `src/main.ts`, `src/ui.ts` camera, models and UI

The core takes plain landmark frames, so it can be reused wherever MediaPipe already runs.

## Licence

MIT
