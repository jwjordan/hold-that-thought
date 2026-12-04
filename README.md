# Hold That Thought

Someone says "got a second?" in the middle of your work. Ten minutes later the document is easy to find, but the thought you were holding is gone. Hold That Thought is an app for the [BUSY Bar](https://busy.app) that keeps the thought for you.

![Front display: IN CHAT in amber](docs/screens/front-1.png)

![Rear display: HELD 7 MIN, the cue "Check West renewals before revising Q3." and "Press START to reopen"](docs/screens/back-1.png)

The front display faces the room; the rear display faces you. Both were captured from the BUSY Bar Emulator.

![The companion's popup holding "Check West renewals before revising Q3."](docs/screens/popup-held.png)

The Chrome companion's popup while it holds that thought, captured in Chromium against the emulated bar.

## What it does

**On the bar alone.** Pick what you are working on with the wheel. When you are interrupted, press Start: the front display shows a label such as IN CHAT to the room, and the rear display shows you what you were doing and how long you have been away. When you are back, press Start again. The bar welcomes you back and adds the interruption to today's count.

**With the Chrome companion.** A keyboard shortcut in Chrome saves the sentence you selected (or the page title when nothing is selected) and remembers the tab. The cue appears on the rear display. When you are back, press Start on the bar and Chrome brings that tab to the front.

The companion is optional. The bar app works without it, and the companion keeps the thought in Chrome when the bar is unplugged or the app is closed.

## The bar's states

| State | Front (72x16, faces the room) | Rear (160x80, faces you) | Start |
|---|---|---|---|
| Ready | The idle label in green (default FOCUS), or blank | READY, the selected activity, "Turn the wheel to change", today's count and minutes | Holds a thought: "Back to: " and the selected activity |
| Held | The held label in amber (default IN CHAT) | HELD and the minutes away, the cue (with a page marker such as 1/2 when it is long), and "Press START when you are back" or, for a cue from the companion, "Press START to reopen" | On the bar alone: ends the hold and counts it. With the companion: asks Chrome to reopen the tab |
| Reopening | The held label | The cue and "Reopening..." | Nothing; the request is already on its way |
| Retry | The held label | STILL HELD and the minutes away, the cue, "Press START to retry" | Asks Chrome again |
| Reopened | The idle label | REOPENED (companion) or WELCOME BACK (bar alone), the cue, the time away | Returns to Ready; otherwise this lasts three seconds |

The bar shows Retry when Chrome has not answered within six seconds, or when it answered that it could not bring the tab back. The bar shows REOPENED only after Chrome confirms the tab is in front. The front never shows the cue.

## Controls

- **Wheel (turn):** in Ready, pick the activity; while a thought is held, scroll through a long cue.
- **Start:** see the table above.
- **Wheel (long press):** forget the held thought. It is not counted. If it came from the companion, Chrome forgets it too.
- **Back:** close the app. A held thought is saved on the bar and is there when you open the app again, with the time away still counting.

## Install the bar app

The app needs BUSY Bar firmware 1.4.1 or later (API 27.15.0); older firmware refuses to install it.

From the BUSY Bar Apps Catalog, or from source with the bar connected over USB:

```sh
cd bar
npm ci && npm run build && npm run app:install
```

The settings screen has the held label (IN CHAT, BUSY, ONE SEC or BACK SOON), the idle label (FOCUS, FREE, HELLO or Off) and four activity names of up to 20 characters.

## Install the companion

1. Download `hold-that-thought-extension-<version>.zip` from this repository's [Releases page](https://github.com/jwjordan/hold-that-thought/releases) and unzip it into a folder you will keep.
2. Open `chrome://extensions`, turn on Developer mode, choose Load unpacked and select that folder.
3. Check the shortcut at `chrome://extensions/shortcuts`. The default is Alt+Shift+H (Option+Shift+H on a Mac). If another extension already uses it, Chrome leaves it unassigned and the popup links to that page.

To hold a thought, select a sentence on a web page (or select nothing to use the page title) and press the shortcut, or click the toolbar button and choose Hold this page. On a page that does not let the companion read the selection, it uses the title. A page with no title of its own (Chrome then shows its address as the title) is held as `Saved page`; the companion never sends the page address to the bar. The companion works on http and https pages only, never in incognito windows, and never reads a password field. The popup shows the cue and how long ago you saved it, with Reopen and Forget buttons. If you capture again while a thought is held, the popup asks whether to keep the first or replace it. When the held thought ends, because it was reopened or you forgot it on the bar, the waiting capture becomes the held thought.

The bar's fonts have ASCII characters only. Accented Latin letters are shown without their accents, and Cyrillic and Greek are transliterated (`Привет` appears as `Privet`). Text that would be more than half question marks, such as other scripts, is replaced on the bar by the title, or by `Saved page`. The popup always shows the original text.

### Connecting over USB

Nothing to set. Over the USB cable the bar answers at `http://10.0.4.20`, which is the companion's default address.

### Connecting over Wi-Fi

Turn on HTTP access in the bar's web interface and note its address and password. In the companion's popup, open Bar connection, enter the address (for example `192.168.1.20`) and the password, and choose Save. Chrome asks once for permission to reach that address. Test connection contacts the bar when you press it and says whether it answers. If the bar refuses the password, the popup says so and the companion writes nothing until the password is corrected.

## Good to know

- One companion per bar: two browsers or Chrome profiles writing to the same bar overwrite each other's thought.
- After you reinstall the companion, the old cue stays on the bar until you clear it with a long press on the wheel or capture a new one. After you point the companion at a different bar, the old bar keeps its cue until you long-press its wheel (a new capture goes to the new bar).
- Over USB the bar's API has no authentication, so any program on the computer the bar is plugged into can read the cue and ask for the saved tab to be brought forward. It can never make the companion open an address you did not save.
- The Wi-Fi password is stored in Chrome's local storage and sent unencrypted on your local network.
- The companion, not the bar, transliterates Russian, Ukrainian, Belarusian, Serbian, Macedonian and Greek before it sends a cue. Other Cyrillic text is approximate. Text in other scripts is replaced on the bar by the title, or by `Saved page`.
- Activity names typed in the bar's settings must be plain ASCII. Other characters show as `?`.
- A hold longer than 24 hours shows as `OVER 24 H` and counts as 24 hours in the day's total.
- When nothing is selected, the bar shows the tab's title as Chrome gives it. For a PDF or an image that is usually the file name.

## How the two sides talk

The companion and the app share two JSON files in the app's data folder on the bar, `/ext/apps_data/js_apps/app.jwjordan.hold_that_thought/`. The companion writes them through the bar's HTTP storage API; the app sees the same folder as `/ext/data/`.

- `inbox.json` is written only by the companion: the held thought and the answer to the last resume request.
- `outbox.json` is written only by the app: whether it is open, the last inbox `seq` it has read (`seenSeq`), what it holds, the linked thought you last dismissed on the bar, and any resume request.
- Every write replaces the whole file with a complete snapshot, so a repeated or late write does no harm, and a half-written file is ignored and read again on the next poll.
- Pressing Start writes a `resume` with a new `requestId`. The companion tries to bring the tab forward, then answers with a `result` for that `requestId`: `reopened`, together with `thought: null` (or with the next thought when a second capture was waiting), or `retry`.
- A long press on the wheel forgets a linked thought and names it in `dismissedId`. The companion forgets its copy only when `dismissedId` names the thought it holds, so an old outbox can never make a new capture disappear.
- A `resume` in an outbox that says `open: false` is ignored, so a request left behind by a closed app is never acted on later.
- A companion that holds nothing does not poll the bar and does not write to it. It writes `inbox.json` only for a thought of its own: while it holds one, and once after it ends, to clear it. A clear still pending when you change the bar's address is sent to the address you saved. Test connection contacts the bar only when you press it.
- Closing the app with Back writes a last outbox with `open: false`. The bar's API cannot say which app is running, so the companion shows the app as closed when the outbox is missing or invalid, when it says `open: false`, or when a thought is held and the app has not echoed the companion's `seq` for more than 10 seconds.
- The app reads `inbox.json` every two seconds, and every second while it waits for an answer or for a minute after a change.
- The companion reads `outbox.json` once a second while the app answers, every 3 seconds while the app is closed and every 5 seconds while the bar does not answer or refuses the password. After two minutes without an answer it stops keeping Chrome's background worker awake and checks every 30 seconds instead, until the bar answers or you use the companion (opening its popup counts). It writes `inbox.json` when its snapshot changes, and never while the bar refuses the password. If the app has not echoed the latest `seq` for 5 seconds, the companion reads `inbox.json` back (at most every 30 seconds) and rewrites it only if it is missing, invalid or out of date, so the bar's flash is not worn by needless writes.

```ts
// inbox.json
{ v: 1, seq: number,
  thought: { id: string, capturedAt: number, cue: string } | null,
  result: { thoughtId: string, requestId: string, outcome: "reopened" | "retry" } | null }

// outbox.json
{ v: 1, seq: number, app: string, open: boolean, seenSeq: number,
  heldId: string | null, dismissedId: string | null,
  resume: { thoughtId: string, requestId: string, at: number } | null }
```

Ids are 1 to 40 letters, digits, `_` or `-`. Times are Unix milliseconds. The cue is up to 240 printable ASCII characters. The definition, with the parsers both sides use, is in [`bar/shared/protocol.ts`](bar/shared/protocol.ts).

## Script it yourself

Any program that can make an HTTP request can hold a thought. With the app open on a bar connected over USB:

```sh
curl -X POST \
  -H "Content-Type: application/octet-stream" \
  --data-binary "{\"v\":1,\"seq\":1,\"thought\":{\"id\":\"script-1\",\"capturedAt\":$(date +%s)000,\"cue\":\"Reply to Sam about the Q3 numbers\"},\"result\":null}" \
  "http://10.0.4.20/api/storage/write?path=/ext/apps_data/js_apps/app.jwjordan.hold_that_thought/inbox.json"
```

Over Wi-Fi, use the bar's address and add `-H "X-API-Token: <password>"`. Write the same document with `"thought":null` and a higher `seq` to clear the thought. Without a program to answer the `resume` request, pressing Start on the bar ends in Retry; to finish the hold, read `outbox.json` with `GET /api/storage/read?path=...` and answer with `"result":{"thoughtId":"script-1","requestId":"<from outbox>","outcome":"reopened"}` and `"thought":null`. The endpoints and paths are the ones the companion uses in [`extension/src/background/barClient.ts`](extension/src/background/barClient.ts); this example has not been run against a bar.

## Privacy

The bar receives the cue text, the capture time and an id. It never receives the page address or your browsing history: when there is no selection and no title other than the address, the cue is the fixed text `Saved page`, never the address or the site's name. It receives the page title only when the title is the cue: when nothing was selected, or when the selection cannot be shown on the bar. Otherwise the title stays in Chrome's local storage with the address so the companion can bring the tab back. The companion talks only to the bar's address and sends nothing to the internet. The bar app talks only to the bar's own API. When you resume or forget a thought, the app deletes the cue from its saved state and the companion replaces the inbox with one that holds no thought.

## Development

```
bar/                 the BUSY Bar app (the folder the catalog builds)
  src/main.ts        entry point: wires the runtime to the device
  src/core/          the state machine, with no device calls
  src/ui/            the words and layout of the front and rear displays
  src/io/            runtime, inbox polling, outbox writing, drawing, settings
  src/appmeta/       manifest.json, settings.json, icons
  shared/            protocol.ts (shared with the companion), ASCII folding, dates, device calls
  test/              unit tests
extension/           the Chrome companion (Manifest V3)
  src/background/    capture, restore, the sync loop, the bar client
  src/popup/         the toolbar popup
  scripts/           build, zip and icon scripts
  test/              unit tests and contract tests of the file exchange
tools/bar-icons.ts   draws the bar app's catalog icons
```

Both folders need Node 24 and have their own lock file. In each folder:

```sh
npm ci
npm test             # node --test
npm run typecheck    # tsc
npm run build        # bar: busy-cli build into dist/; extension: dist/ ready to load unpacked
```

In `extension/`, `npm run zip` builds and writes the release zip. From the repository root, `node tools/bar-icons.ts` redraws the bar icons. CI runs the test, typecheck and build commands for both folders on every push and pull request.

## Status

As of December 2026: the unit and contract tests pass on Node 24. The bar app has run on the BUSY Bar Emulator, driven by [`e2e/bar-emulator.mjs`](e2e/bar-emulator.mjs), on firmware 1.5.1 and 1.4.1, and every step passed on both. Firmware 1.3.1 refuses to install the app; [docs/emulator-run.md](docs/emulator-run.md) has the details. The companion has run in Chromium against the bar app on the emulator, driven by [`e2e/extension/run.mjs`](e2e/extension/run.mjs), and every scenario passed; [docs/extension-run.md](docs/extension-run.md) has the record. Two things were not exercised: a physical BUSY Bar, and the keyboard shortcut itself, because automation cannot press it. Captures in that run came from the toolbar button.

## License

[MIT](LICENSE)
