# Companion in a real browser: run record

- Date: 2026-12-03.
- Browser: Playwright's Chromium (Chrome for Testing) 156.0.8078.4, build `chromium-1248`, new headless mode
  (`channel: "chromium"`). Playwright 1.64.1. Node 24.
- Bar: the bar app on the BUSY Bar Emulator at `http://127.0.0.1:8641`, firmware 1.5.1.
- Extension: built from `extension/` into a temporary folder. In that copy only, the manifest got a `key` (so the id
  is the one the emulator allows as an `Origin`) and `http://127.0.0.1/*` in `host_permissions`.
- Fixture pages: `e2e/extension/fixtures/`, served on `http://localhost:<port>`. The extension has no host
  permission there, so it can read a fixture tab only through the `activeTab` grant.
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
| 1 | Fresh profile: worker starts without errors, shortcut reported, popup Ready | pass | |
| 2 | Save `http://127.0.0.1:8641`; Test connection says connected | pass | |
| 3 | Capture a selection; bar holds it; inbox has the cue and no address | pass | capture to bar: 1682 ms (earlier runs 607 and 782 ms) |
| 4 | Start on the bar: original tab active, window focused, no new tab, outbox `heldId: null`, popup Ready, no badge | pass | Start to tab active: 817 ms (earlier runs 555 and 991 ms) |
| 5 | No selection: cue is the title; page without `<title>`: cue `Saved page`, no address in inbox | pass | |
| 6a | Source tab closed, Start: saved address opens in a new tab; no other tab navigated | pass | |
| 6b | Source tab navigated to another fixture page, Start | pass (fact below) | |
| 7 | Start pressed twice within a second (source tab closed, so each restore would open a tab) | pass: 1 tab | |
| 8 | Bar app stopped, capture: popup says to open the app, badge grey; app started: cue on the bar without a second capture | pass | app start to bar holding the cue: 323 ms |
| 9 | Second capture while holding: Keep, then Replace; bar shows the new cue | pass | |
| 10 | Forget clears the bar; a long press on the bar clears the popup's thought | pass | Forget to bar clear: 314 ms; long press to popup clear: 528 ms |
| 11 | Capture on `chrome://version`: refused with the notice, held thought untouched | pass | |
| 12 | Browser closed with a thought held, same profile reopened, Start: saved address opens; bar result `reopened` | pass | |
| 13 | Enter in the address field after typing a password | pass (fact below) | |
| 14 | Cyrillic and Chinese selections | pass (fact below) | |
| 15 | Hosts contacted | pass | |

No console error came from the service worker or the popup in any scenario.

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

None in the companion. No change was made under `extension/`. Three findings are not defects:

- The popup offers Hold this page only when nothing is held. A second capture (Keep or Replace) and a capture
  attempt on a `chrome://` page while holding can only come from the shortcut. This is the current design, so it
  was not changed.
- `chrome.action.openPopup()` gives no `activeTab` grant. The extension does not call it, so it does not affect
  users. It only rules out that route for automation.
- Playwright cannot press an extension shortcut, so the shortcut was checked only through `chrome.commands.getAll()`.

## Screenshots

`docs/screens/popup-{ready,held,choice,waiting,connection}.png` and `-dark` versions, taken from the real popup page
at its natural width (340 px). `popup-waiting` is the held thought while the bar app is closed (scenario 8). Nothing
is cut, overflowing, misaligned or unreadable in any of them, light or dark.
