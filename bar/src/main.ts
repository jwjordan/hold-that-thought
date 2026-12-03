import { localDay } from "@shared/datetime";
import { clear, draw, getSettings, readText, writeText } from "@shared/device";
import { APP_DATA_MOUNT, INBOX_FILE, OUTBOX_FILE } from "../shared/protocol.ts";
import { createRuntime } from "./io/runtime.ts";
import { PRIORITY } from "./ui/theme.ts";
import manifest from "./appmeta/manifest.json";

/** The name the app draws under and reports with. */
const APP = manifest.id;
const INBOX = APP_DATA_MOUNT + "/" + INBOX_FILE;
const OUTBOX = APP_DATA_MOUNT + "/" + OUTBOX_FILE;

/**
 * Entry point, called at the end of the file. Synchronous: it binds input and starts the boot, which reads
 * the inbox and settings before the first frame. Back quits; the runtime then releases every timer and the listener.
 */
function main(): void {
  createRuntime({
    appVersion: manifest.version,
    listen: (handler) => listen("input", handler),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
    day: localDay,
    random: Math.random,
    readInbox: () => readText(INBOX),
    writeOutbox: (text) => writeText(OUTBOX, text),
    draw: (elements, led) => draw(APP, PRIORITY, elements, led),
    clear: (ids) => clear(APP, ids),
    getSettings: () => getSettings(APP),
    storage: localStorage,
    report: (message) => console.error(APP + ": " + message),
  }).start();
}

main();
