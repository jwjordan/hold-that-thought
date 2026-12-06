# Companion in a real browser: run record

- Date: 2026-12-05 (scenarios 16 and 17 added, then scenario 17 extended with a cross-origin frame the extension
  holds a host permission for, then with a `srcdoc` frame, then with a page served with a sandbox policy; the run
  before was on 2026-12-03).
- Browser: Playwright's Chromium (Chrome for Testing) 156.0.8078.4, build `chromium-1248`, new headless mode
  (`channel: "chromium"`). Playwright 1.64.1. Node 24.
- Bar: the bar app on the BUSY Bar Emulator at `http://127.0.0.1:8641`, firmware 1.5.1.
- Extension: built from `extension/` into a temporary folder, removed on every exit. In that copy only, the manifest
  got a `key` from `HTT_EXT_KEY_FILE` (so the id is the one the emulator allows as an `Origin`) and a host permission
  for the scheme and host of `HTT_BAR` (any port), here `http://127.0.0.1/*`. The script also adds
  `http://127.0.0.1/*` itself, whatever `HTT_BAR` names, for scenario 17b. Without `HTT_EXT_KEY_FILE` the script
  first asks the bar with a made-up extension `Origin`; if the bar refuses it (this emulator answers 403), the script
  stops at once with one line saying what the key is for.
- Fixture pages: `e2e/extension/fixtures/`, served on `http://localhost:<port>`. The extension has no host
  permission there, so it can read a fixture tab only through the `activeTab` grant. The same files are also served
  on `http://[::1]:<other port>`, used only as scenario 17a's cross-origin frame: neither the grant nor a host
  permission reaches that origin. Scenario 17b embeds the fixture server again as `http://127.0.0.1:<port>`, an
  origin the test copy's host permission `http://127.0.0.1/*` does reach, so Chrome injects the probe there too.
  Scenario 17c uses `srcdoc.html`, whose frame is a `srcdoc` document on the page's own origin. Scenario 17d uses
  `sandboxed.html`, the only fixture the server sends with `Content-Security-Policy: sandbox allow-scripts`.
- Script: `e2e/extension/run.mjs` (see `e2e/extension/README.md`).

## How capture was triggered

1. `chrome.action.openPopup()` from the service worker: the popup opens, but Chrome gives no `activeTab` grant.
   Hold this page was refused with "Only web pages can be held." because `tab.url` was not readable.
2. Playwright keyboard input of the shortcut (`Alt+Shift+H`), headless and headed: the command did not fire. A
   listener added to `chrome.commands.onCommand` saw nothing, and nothing was stored.
3. Used: the CDP command `Extensions.triggerAction` on the fixture tab's tab target, with the browser started with
   `--enable-unsafe-extension-debugging`. This is the toolbar action invocation. It opens the real popup and gives the
   `activeTab` grant. Then Playwright clicks Hold this page in that popup. Playwright's launching connection does not
   list the popup page, so the script opens a second CDP connection to reach it.
4. A capture while a thought is held (scenarios 9 and 11) cannot use the popup: Hold this page is only shown when
   nothing is held. For those, the popup is opened the same way (for the grant), and the popup page sends
   `{ type: "capture" }`, the same request the shortcut's handler sends. The keyboard shortcut path itself was not
   exercised. That weakens one check: the run does not show that the shortcut gives the `activeTab` grant.

## Scenarios (final run)

| # | Scenario | Result | Measured |
|---|---|---|---|
| 1 | Fresh profile: no worker error seen, `hold-that-thought` reported with a non-empty shortcut, popup Ready | pass | |
| 2 | Save `HTT_BAR`; Test connection says connected | pass | |
| 3 | Capture a selection; bar holds it; inbox has the cue and no address | pass | capture to bar: 1819 ms |
| 4 | Start on the bar: original tab active, window focused, no new tab, outbox `heldId: null`, popup Ready, no badge | pass | Start to tab active: 1239 ms |
| 5 | No selection: cue is the title; page without `<title>`: cue `Saved page`, no address in inbox | pass | |
| 6a | Source tab closed, Start: saved address opens in a new tab; no other tab navigated | pass | |
| 6b | Source tab navigated to another fixture page, Start: a new tab opens at the saved address; the navigated tab is not active and still on the other page | pass | |
| 7 | Start pressed twice within a second (source tab closed, so each restore would open a tab) | pass: 1 tab | |
| 8 | Bar app stopped, capture: popup says to open the app, badge grey; app started: cue on the bar without a second capture | pass | app start to bar holding the cue: 331 ms |
| 9 | Second capture while holding: Keep, then Replace; bar shows the new cue | pass | |
| 10 | Forget clears the bar; a long press on the bar clears the popup's thought | pass | Forget to bar clear: 336 ms; long press to popup clear: 576 ms |
| 11 | Capture on `chrome://version`: refused with the notice, held thought untouched | pass | |
| 12 | Browser closed with a thought held, same profile reopened, Start: saved address opens; bar result `reopened` | pass | |
| 13 | Enter in the address field: (a) a typed password is saved with the same bar's address; (b) with the password untouched and the address changed to another origin, the saved password is empty and `change` came before `submit` | pass (fact below) | |
| 14 | Cyrillic selection: bar cue equals the expected transliteration; Chinese selection: bar cue equals the page title, popup keeps the Chinese text | pass (fact below) | |
| 15 | Hosts contacted (the worker's `fetch` is wrapped again whenever a new worker appears); covers scenarios 1 to 14 | pass | |
| 16 | Fragment route: (a) capture on `page.html?s=16#a`, the same tab changed to `#b`, Start: a new tab opens at `...#a`, the source tab stays on `#b` and is not active, bar result `reopened`; (b) capture on `...#a`, another tab made active, Start: the same tab is active again, no tab created | pass | (b) Start to tab active: 46 ms |
| 17 | Frames: (a) a sentence selected inside `inner.html` embedded same-origin in `frame.html` (which also embeds a frame on `[::1]`): the cue is that sentence in the popup and on the bar; (b) the same sentence selected inside `inner.html` embedded from `http://127.0.0.1:<port>` (an origin the test copy holds a host permission for), nothing selected in the top frame: the probe reached that frame, and the cue is the page title `Framed notes` in the popup and on the bar; (c) a sentence selected inside the `srcdoc` frame of `srcdoc.html`, nothing selected in the top frame: the cue is that sentence in the popup and on the bar; (d) a sentence selected on `sandboxed.html`, served with `Content-Security-Policy: sandbox allow-scripts`: the cue is that sentence in the popup and on the bar | pass (fact below) | |

Scenarios 4 and 16 wait up to ten seconds for the tab to become active after Start, because a loaded machine can stall
the headless browser for several seconds. In normal runs the tab is active in about half a second or less (the times in the
table above).

Every scenario fails when an error was seen: a `console.error` from the service worker or the popup, an uncaught
exception or unhandled rejection in the worker (listeners added when the script instruments it), or an uncaught
exception in the popup (`pageerror`). None was seen in this run. What the run cannot observe:

- The worker's first moments. Playwright returns the browser context only after Chromium has started, so the
  listeners are attached after the worker may already have run its start-up code; errors from before that are not
  seen, and Chromium gives the script no way to read them afterwards.
- The popup's first moments. The popup is reached through a second CDP connection made after it opened, so its
  `console` and `pageerror` hooks are attached after its script has run once.

## Open questions, answered by observation

- Scenario 1: `chrome.commands.getAll()` reported `_execute_action` with shortcut `""`, and `hold-that-thought` with
  shortcut `⌥⇧H` (macOS). The popup's Ready view shows `Shortcut: ⌥⇧H`.
- Scenario 5: for a page without `<title>` at `http://localhost:<port>/notitle.html?s=5`, Chrome reported the tab
  title `localhost:<port>/notitle.html?s=5` (address without the scheme). The cue was `Saved page` in the popup and
  on the bar. `inbox.json` did not contain `localhost` or the path.
- Scenario 6b: after the source tab went from `page.html?s=6b` to `other.html?s=6b` (same origin), the worker could
  still read `tab.url`. It read the new address, so the `activeTab` grant survived this same-origin navigation. Start
  opened a new tab at the saved address. The navigated tab was not focused and stayed on `other.html`.
- Scenario 13: Enter in the address field ran the address field's `change` handler before `submit`. The order seen
  was `change:password, change:address, submit`. (a) After typing a password and changing the address text to
  `127.0.0.1:8641`, the saved values were `http://127.0.0.1:8641` and the typed password. (b) With a saved password,
  the password field left alone and the address changed to `http://127.0.0.1:8649` (another origin), the saved
  password was `""`: the `change` handler had emptied the field before Save read it.

- Scenario 17: `chrome.scripting.executeScript({ target: { tabId, allFrames: true } })`, called by the worker on
  `frame.html` with the `activeTab` grant, did not throw although one frame (`http://[::1]:<port>`) was out of reach.
  It returned one result per frame it could reach and silently left the other out: frame 0
  (`http://localhost:<port>`, empty selection) and the same-origin frame (`http://localhost:<port>`, the selected
  sentence). In 17b the cross-origin frame is on `http://127.0.0.1:<port>`, which the test copy's host permission
  covers, and the call included it: frame 0 (`http://localhost:<port>`, empty), the same-origin frame (empty) and the
  `127.0.0.1` frame (the selected sentence). So the extension's own probe runs in frames on any origin it holds a
  host permission for. In 17c the call also reached the `srcdoc` frame: there `location.origin` was `null` and
  `self.origin` was `http://localhost:<port>`, the page's own. The companion's code follows this: the probe returns
  its frame's effective origin (`self.origin`) with the text, and only frames on the top frame's origin count (the
  top frame's selection, else the first such frame's); 17b's cue was the page title, and 17c's was the sentence in
  the `srcdoc` frame. A child frame whose effective origin is opaque (`null`), such as one sandboxed without
  `allow-same-origin`, never counts; a frame with `sandbox="allow-same-origin"` keeps its own origin (not its parent's),
  so it counts only when that origin equals the top frame's non-opaque origin; a sandboxed child loaded from another host stays
  cross-origin and never counts. In 17d the page itself was served with `Content-Security-Policy: sandbox allow-scripts`: the call returned
  frame 0 only, with `location.origin` `http://localhost:<port>`, `self.origin` `null` and the selected sentence.
  The top frame's own answer always counts, whatever its origin, so 17d's cue was the sentence; when the top frame's
  origin is opaque, no child frame counts. The fallback to a top-frame call when the all-frames call throws was not triggered
  in this run.

## Other facts recorded

- Scenario 14: Cyrillic selection: popup cue `Проверить продления на Западе до пересмотра третьего квартала.`, bar cue
  `Proverit prodleniya na Zapade do peresmotra tretego kvartala.` (transliterated). Chinese selection: popup cue
  `在修改第三季度之前检查西部续约。`, bar cue `West renewals plan`. That is the page title: the bar cannot show
  Chinese, so the cue falls through to the title, as `capture.ts` intends.
- Scenario 15: request events seen by Playwright (both connections, including the service worker's fetches):
  `localhost:<port>` (fixture pages) and `127.0.0.1:8641` only. The worker's own `fetch` calls, recorded with a
  wrapper, went only to `127.0.0.1:8641`. Requests made by the browser process itself, such as component updates,
  are not visible to Playwright and were not checked.
- Scenario 4: in headless mode, `chrome.windows.get(...).focused` still reported the original window as focused
  after a second window was created with `focused: true`. So "focus elsewhere" was real for the tab (another tab was
  active), but not shown to be real for the window.
- Scenario 8: the popup showed `Open Hold That Thought on the bar` and the badge was `1` on grey `#8A9C90`. The
  marker in the popup's Holding line stays amber in this state.
- The popup renders at 340 px wide. Heights: Ready 179 px, Held 292 px, Choice 305 px, Ready with Bar connection
  open 434 px.

## Defects

None found by this run. Scenarios 16 and 17 check fixes made before it (fragment routes, selections in frames,
frames on other origins ignored, selections in `srcdoc` frames, a selection on a page served with a sandbox
policy).
Three findings are not defects:

- The popup offers Hold this page only when nothing is held. A second capture (Keep or Replace) and a capture
  attempt on a `chrome://` page while holding can only come from the shortcut. This is the current design, so it
  was not changed.
- `chrome.action.openPopup()` gives no `activeTab` grant. The extension does not call it, so it does not affect
  users. It only rules out that route for automation.
- Playwright cannot press an extension shortcut, so the shortcut was checked only through `chrome.commands.getAll()`.

## Screenshots

`docs/screens/popup-{ready,held,choice,waiting,connection}.png` and `-dark` versions, taken from the real popup page
at its natural width (340 px). The script writes screenshots only when `HTT_SHOTS` names a folder; this run wrote them
to a scratch folder and left `docs/screens/` unchanged. `popup-waiting` is the held thought while the bar app is closed (scenario 8). Nothing
is cut, overflowing, misaligned or unreadable in any of them, light or dark.
