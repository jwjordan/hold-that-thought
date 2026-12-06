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
- Before the steps, the script fails with one line when the emulator reports no valid `api_version`, and when the
  app's settings on the bar (`GET /api/apps/settings`) are not the defaults; it reads them and does not change them.
- The script advances the emulator's clock by eleven minutes twice (`POST /_emu/time`), and that cannot be put back.
  It also overwrites the app's `inbox.json` and leaves the app stopped.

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
| 13 | Restart shows the linked thought again | pass | pass |
| 14 | Half-written inbox changes nothing | pass | pass |
| 15 | Restart keeps a hold on the bar alone | pass | pass |

Exit code 0 on both ("all steps passed").

Every step except step 12 (after Back, when the app is closed) also checks the frames: the front is not blank and is
amber while a thought is held and green otherwise, nothing of the app is drawn in rear columns 142 to 148, the
firmware's status column (x 149 and right) is the same as with no app running, and the frame changed since the
previous step (unchanged, for step 14); step 12 checks only that the frame changed. When a change is expected the
script polls the frames for up to 3 s, because the app writes the outbox before it draws. Every request has a 5 s
timeout, and a failure in the final cleanup is reported as cleanup.

What some steps add:

- 4 and 5: the WELCOME BACK frame differs from the held frame and from the Ready frame after it, and the stats line
  (the rear's footer) of that Ready frame differs from the Ready frame before the hold.
- 8: the resume request is still pending 4 s after the script saw it, and the rear header differs from the plain held
  frame (STILL HELD).
- 9: the frame right after the `reopened` answer (the REOPENED banner, also the catalog frame) differs from the Ready
  frame once the banner time has passed.
- 15: with `thought: null` in the inbox, a hold started on the bar alone survives Back and a new start of the app
  (same `heldId`, the rear is the held frame with "Press START when you are back"), which only the app's saved
  `localStorage` state can do; ending it then changes today's stats line.

## Measured

| | 1.5.1 | 1.4.1 |
|---|---|---|
| Cue in `inbox.json` adopted (`heldId` in `outbox.json`) | 1500 ms | 1572 ms |
| With no answer, `resume` back to null after the script saw it | 5925 ms | 6071 ms |
| `resume` and `heldId` cleared after a `reopened` answer | 946 ms | 1028 ms |
| Heap peak, of 131056 bytes | 83624 bytes | 83352 bytes |

## Firmware 1.3.1

From an earlier run the same day; not repeated with the current script.

- `npx busy-cli app install` failed (exit 1): the bar answered HTTP 400 `api_mismatch`, "API version mismatch".
  `npx busy-cli app run` then started the copy an earlier run had left installed, built with `api_version` 27.14.0.
  Firmware 1.3.1 has API 27.14.0 and gives apps no file storage, which the app needs for its link with the companion.
- `e2e/bar-emulator.mjs` stops at once on a firmware older than the manifest's `api_version`: it printed
  "FAIL  firmware API 27.14.0 is older than the app's api_version 27.15.0" and exited 2.
