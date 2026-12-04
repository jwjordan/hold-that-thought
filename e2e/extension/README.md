# Companion end-to-end run
Loads the real extension (built from `extension/` into a temporary folder) into Playwright's Chromium 156
(Playwright 1.64.1, build `chromium-1248`) and drives it against the bar app on a running BUSY Bar Emulator.
Needs Node 24, `npm ci` here (`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` if the build is cached, else `npx playwright install chromium`),
`npm ci` in `extension/` and `bar/` (for `busy-cli`), and the emulator with the app installed and running.
Run: `HTT_EXT_KEY_FILE=<key.b64> node e2e/extension/run.mjs`. `HTT_BAR` is the emulator (default `http://127.0.0.1:8641`).
The key gives the test copy the extension id the emulator was started to allow as an `Origin`; a real bar needs none.
The test copy's manifest also gets `http://127.0.0.1/*` in `host_permissions`; nothing else changes.
Popup screenshots go to `docs/screens/` (`HTT_SHOTS` overrides; `""` skips). Fixture pages are served on `localhost`.
It stops and starts the bar app (scenario 8) and writes the bar's `inbox.json`; it exits non-zero when a scenario fails.
