# Emulator run

The bar app on the BUSY Bar Emulator, driven by `e2e/bar-emulator.mjs`. Everything below is what the script and the
emulator printed.

- Date: 2026-12-03.
- Emulator: BUSY Bar Emulator, top release entry of its `CHANGELOG.md`: 0.1.0-beta.8 (the "Unreleased" section above it is empty).
- Each firmware ran on its own emulator instance: firmware 1.5.1 (commit `2847aa03`, API 27.16.0) at `127.0.0.1:8640`,
  firmware 1.4.1 (commit `28c175b3`, API 27.15.0) at `127.0.0.1:8643`, and firmware 1.3.1 (commit `8edd2da4`,
  API 27.14.0) at `127.0.0.1:8642`.
- The app, built from this repository with `api_version` 27.15.0 in its manifest, installed with
  `npx busy-cli app install --addr <addr>`, then `node e2e/bar-emulator.mjs --addr <addr> --shots <dir>`.

## Steps

| # | Step | 1.5.1 | 1.4.1 |
|---|---|---|---|
| 1 | Ready | pass | pass |
| 2 | Wheel changes the activity | pass | pass |
| 3 | Standalone hold | pass | pass |
| 4 | Return shows WELCOME BACK | pass | pass |
| 5 | Ready after the banner | pass | pass |
| 6 | Linked cue adopted | pass | pass |
| 7 | Start writes a resume request | pass | pass |
| 8 | No answer gives retry | pass | pass |
| 9 | Start again, reopened answer clears it | pass | pass |
| 10 | 240-character cue pages with the wheel | pass | pass |
| 11 | Long press dismisses | pass | pass |
| 12 | Back writes `open: false` and the app stops | pass | pass |
| 13 | Restart keeps the linked thought | pass | pass |
| 14 | Half-written inbox changes nothing | pass | pass |

Exit code 0 on both ("all steps passed").

Every step also checks the frames: the front is not blank and is amber while a thought is held and green otherwise,
nothing of the app is drawn in rear columns 142 to 148, the firmware's status column (x 149 and right) is the same as
with no app running, and the frame changed since the previous step (unchanged, for step 14).

## Measured

| | 1.5.1 | 1.4.1 |
|---|---|---|
| Cue in `inbox.json` adopted (`heldId` in `outbox.json`) | 1542 ms | 1526 ms |
| With no answer, `resume` back to null after the script saw it | 5962 ms | 5935 ms |
| `resume` and `heldId` cleared after a `reopened` answer | 1022 ms | 1024 ms |
| Heap peak, of 131056 bytes | 83352 bytes | 83000 bytes |

## Firmware 1.3.1

- `npx busy-cli app install` failed (exit 1): the bar answered HTTP 400 `api_mismatch`, "API version mismatch".
  `npx busy-cli app run` then started the copy an earlier run had left installed, built with `api_version` 27.14.0.
  Firmware 1.3.1 has API 27.14.0 and gives apps no file storage, which the app needs for its link with the companion.
- `e2e/bar-emulator.mjs` stops at once on a firmware older than the manifest's `api_version`: it printed
  "FAIL  firmware API 27.14.0 is older than the app's api_version 27.15.0" and exited 2.
