# Companion end-to-end run
Loads the real extension (built from `extension/` into a temporary folder) into Playwright's Chromium 156
(Playwright 1.64.1, build `chromium-1248`) and drives it against the bar app on a running BUSY Bar Emulator.
Needs Node 24, `npm ci` here (`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` if the build is cached, else `npx playwright install chromium`),
`npm ci` in `extension/` and `bar/` (for `busy-cli`), and the emulator with the app installed and running.
Run: `HTT_EXT_KEY_FILE=<key.b64> node e2e/extension/run.mjs`. `HTT_BAR` is the emulator (default `http://127.0.0.1:8641`).
The key gives the test copy the extension id the emulator was started to allow as an `Origin`. Without it the script asks
the bar with a made-up extension `Origin` and stops at once with one line if the bar refuses it; a bar that accepts any
origin needs no key. The test copy's manifest also gets a host permission for `HTT_BAR`'s scheme and host (any port),
and one for `http://127.0.0.1/*` (scenario 17b) whatever `HTT_BAR` names.
Screenshots: none by default. `HTT_SHOTS=<folder>` writes the popup screenshots there; to refresh the README's
screenshots deliberately, run with `HTT_SHOTS=docs/screens` from the repository root and review the diff.
`HTT_FACTS=<file>` writes the observed facts as JSON. Fixture pages are served on `localhost`, and again on
`[::1]` for the cross-origin frame of scenario 17a (an origin the extension has no grant or permission for).
Scenario 17b embeds the `localhost` server as `127.0.0.1`, which the test copy's host permission reaches, and checks
that a selection there does not become the cue (the page title does). Scenario 17c selects a sentence inside the
`srcdoc` frame of `srcdoc.html` and checks that it becomes the cue. Scenario 17d selects a sentence on
`sandboxed.html`, which the fixture server alone sends with `Content-Security-Policy: sandbox allow-scripts` (its top
frame's origin is opaque), and checks that the sentence becomes the cue.
Each scenario asserts what its line in `docs/extension-run.md` says, and fails on a worker or popup error.
Requests have a 5 s timeout and `busy-cli` and the build a 30 s one; the temporary folder is removed on every exit.
It stops and starts the bar app (scenario 8) and writes the bar's `inbox.json`; it exits non-zero when a scenario fails.
