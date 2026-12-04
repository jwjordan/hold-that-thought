# Emulator run

The bar app on the BUSY Bar Emulator, driven by `e2e/bar-emulator.mjs`. Everything below is what the script printed.

- Date: 2026-12-03.
- Emulator: BUSY Bar Emulator, top release entry of its `CHANGELOG.md`: 0.1.0-beta.8 (the "Unreleased" section above it is empty).
- The two firmwares ran on two emulator instances: firmware 1.5.1 (commit `2847aa03`, API 27.16.0) at
  `127.0.0.1:8640`, and firmware 1.3.1 (commit `8edd2da4`, API 27.14.0) at `127.0.0.1:8642` with an empty data folder.
- The app, built from this repository, installed with `npx busy-cli app install --addr <addr>`, then
  `node e2e/bar-emulator.mjs --addr <addr> --shots <dir>`.

## Steps

| # | Step | 1.5.1 | 1.3.1 |
|---|---|---|---|
| 1 | Ready | pass | pass (outbox not checked) |
| 2 | Wheel changes the activity | pass | pass |
| 3 | Standalone hold | pass | pass |
| 4 | Return shows WELCOME BACK | pass | pass |
| 5 | Ready after the banner | pass | pass |
| 6 | Linked cue adopted | pass | skipped |
| 7 | Start writes a resume request | pass | skipped |
| 8 | No answer gives retry | pass | skipped |
| 9 | Start again, reopened answer clears it | pass | skipped |
| 10 | 240-character cue pages with the wheel | pass | skipped |
| 11 | Long press dismisses | pass | skipped |
| 12 | Back writes `open: false` and the app stops | pass | pass (app stops; outbox not checked) |
| 13 | Restart keeps the linked thought | pass | skipped |
| 14 | Half-written inbox changes nothing | pass | skipped |

Exit codes: 0 on 1.5.1 ("all steps passed"); 3 on 1.3.1 ("6 steps passed, 8 skipped").

Every step also checks the frames: the front is not blank and is amber while a thought is held and green otherwise,
nothing of the app is drawn in rear columns 142 to 148, the firmware's status column (x 149 and right) is the same as
with no app running, and the frame changed since the previous step (unchanged, for step 14).

## Measured on 1.5.1

- A cue written to `inbox.json` was adopted (`heldId` in `outbox.json`) in 1569 ms.
- With no answer, `resume` went back to null 6024 ms after the script first saw it.
- After a `reopened` answer, `resume` and `heldId` were cleared in 1141 ms.
- Heap peak: 83616 bytes of 131056 (1.3.1: 79760 bytes, standalone steps only).

## Differences between the firmwares

- Firmware 1.3.1 (API 27.14.0) refuses the app's `GET /api/storage/read` and `POST /api/storage/write` with
  403 (emulator log: "refused: 403 Forbidden"). App file storage under `/ext/data` arrived in 1.4.1 (API 27.15.0).
  On 1.3.1 the app starts, draws and handles standalone holds, but never reads `inbox.json` or writes `outbox.json`,
  so the companion cannot link to it. The app's manifest declares `api_version` 27.14.0.
- The rear layout and the firmware's status column were the same on both.
