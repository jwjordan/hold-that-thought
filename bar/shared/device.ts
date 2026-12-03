// The device the app runs on: one light client for the SDK's standalone calls, and the two storage calls
// made with fetch so the inbox comes back as text. Only src/main.ts imports this file.
import {
  appsSettingsGet,
  BusyBarAppClient,
  displayClear,
  displayDraw,
  type DisplayDrawParams,
} from "@busy-app/busy-lib";

type Element = DisplayDrawParams["elements"][number];

/** `localhost` unless the build set another address. */
const ORIGIN = __BUSY_ADDR__.indexOf("://") === -1 ? "http://" + __BUSY_ADDR__ : __BUSY_ADDR__;

export const client = new BusyBarAppClient({ addr: __BUSY_ADDR__ });

export function draw(app: string, priority: number, elements: Element[], led: string | null): Promise<unknown> {
  const params: DisplayDrawParams = { application_name: app, priority, elements };
  if (led !== null) params.led_notification_color = led;
  return displayDraw(client, params);
}

/** Clears the given element ids, or every element the app drew when `ids` is null. */
export function clear(app: string, ids: string[] | null): Promise<unknown> {
  return displayClear(client, ids === null ? { application_name: app } : { application_name: app, element_ids: ids });
}

export function getSettings(app: string) {
  return appsSettingsGet(client, { app_id: app });
}

/** Reads a file as text. The API answers 400 for a file that does not exist. */
export async function readText(path: string): Promise<{ kind: "ok"; text: string } | { kind: "missing" } | { kind: "error" }> {
  const res = await fetch(ORIGIN + "/api/storage/read?path=" + encodeURIComponent(path));
  if (res.status === 400) return { kind: "missing" };
  if (!res.ok) return { kind: "error" };
  return { kind: "ok", text: await res.text() };
}

/** Replaces a file with `text`. */
export async function writeText(path: string, text: string): Promise<void> {
  const res = await fetch(ORIGIN + "/api/storage/write?path=" + encodeURIComponent(path), {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: text,
  });
  if (!res.ok) throw new Error("storage write " + res.status);
}
