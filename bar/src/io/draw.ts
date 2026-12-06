/**
 * Sends frames to the device: at most one request in flight, only elements that changed, and a clear for ids
 * that disappeared. While a request is pending the newest frame waits and replaces any older waiting one.
 */
import type { Element } from "../ui/screens.ts";

export interface DrawPort {
  /** POST /api/display/draw for this app. `elements` is never empty. */
  draw(elements: Element[], led: string | null): Promise<unknown>;
  /** DELETE /api/display/draw for this app: the given ids, or every element when `ids` is null. */
  clear(ids: string[] | null): Promise<unknown>;
  report(message: string): void;
}

export interface DrawQueue {
  /** Shows these elements (both displays). `led` blinks the status light once with the next request. */
  show(elements: Element[], led: string | null): void;
  /** Sends the last frame again if its request failed. Called on the poll cadence, never right after a failure. */
  retry(): void;
  /** Stops drawing and clears every element of the app once, after any request in flight. */
  close(): void;
}

export function createDrawQueue(port: DrawPort): DrawQueue {
  /** What the device shows, by id: the element as last sent, serialized. */
  const sent = new Map<string, string>();
  let wanted: Element[] | null = null;
  let led: string | null = null;
  let busy = false;
  let closed = false;
  let cleared = false;
  /** The frame of a failed request, sent again by retry() unless a newer frame goes first. */
  let failed: Element[] | null = null;

  function clearAll(): void {
    if (cleared) return;
    cleared = true;
    port.clear(null).catch((err: unknown) => port.report("clear failed: " + errorText(err)));
  }

  function flush(): void {
    if (busy) return;
    if (closed) {
      clearAll();
      return;
    }
    const frame = wanted;
    if (frame === null) return;
    wanted = null;
    failed = null;

    const changed: Element[] = [];
    const keys: string[] = [];
    const present: Record<string, true> = {};
    for (let i = 0; i < frame.length; i++) {
      const el = frame[i]!;
      present[el.id] = true;
      const key = JSON.stringify(el);
      if (sent.get(el.id) !== key) {
        changed.push(el);
        keys.push(key);
      }
    }
    const stale: string[] = [];
    sent.forEach((_key, id) => {
      if (present[id] !== true) stale.push(id);
    });

    const blink = led;
    // The draw request needs at least one element; a blink with nothing new resends the first one.
    if (changed.length === 0 && blink !== null && frame.length > 0) {
      changed.push(frame[0]!);
      keys.push(JSON.stringify(frame[0]));
    }
    if (changed.length === 0 && stale.length === 0) return;
    led = null;

    for (let i = 0; i < changed.length; i++) sent.set(changed[i]!.id, keys[i]!);
    for (let i = 0; i < stale.length; i++) sent.delete(stale[i]!);

    busy = true;
    void send(changed, stale, blink).then((ok) => {
      busy = false;
      if (!ok) {
        // Unknown what the device kept: every known id is resent if still wanted, cleared if not.
        sent.forEach((_key, id) => sent.set(id, ""));
        for (let i = 0; i < stale.length; i++) sent.set(stale[i]!, "");
        failed = frame;
      }
      flush();
    });
  }

  async function send(changed: Element[], stale: string[], blink: string | null): Promise<boolean> {
    let ok = true;
    try {
      if (changed.length > 0) await port.draw(changed, blink);
    } catch (err) {
      ok = false;
      port.report("draw failed: " + errorText(err));
    }
    try {
      if (stale.length > 0) await port.clear(stale);
    } catch (err) {
      ok = false;
      port.report("clear failed: " + errorText(err));
    }
    return ok;
  }

  return {
    show(elements, blink) {
      if (closed) return;
      wanted = elements;
      if (blink !== null) led = blink;
      flush();
    },
    retry() {
      if (closed || busy || failed === null || wanted !== null) return;
      wanted = failed;
      flush();
    },
    close() {
      if (closed) return;
      closed = true;
      wanted = null;
      flush();
    },
  };
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
