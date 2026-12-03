import type { Outcome } from "../shared/types.ts";
import type { ThoughtRecord } from "../shared/types.ts";
import type { RestoreDeps, TabInfo } from "./deps.ts";

function withoutFragment(url: string): string {
  const i = url.indexOf("#");
  return i < 0 ? url : url.slice(0, i);
}

/**
 * Brings the saved place back. Focuses the live tab when it still shows the saved URL; otherwise opens the URL in
 * a new tab (never navigating an existing one). `reopened` only when that worked; any thrown error is `retry`.
 */
export async function restore(record: ThoughtRecord, deps: RestoreDeps): Promise<Outcome> {
  try {
    const sameSession = (await deps.sessionId()) === record.browserSessionId;
    if (sameSession) {
      let tab: TabInfo | null = null;
      try {
        tab = await deps.tabs.get(record.tabId);
      } catch {
        tab = null;
      }
      if (
        tab !== null &&
        tab.id !== undefined &&
        typeof tab.url === "string" &&
        tab.url !== "" &&
        withoutFragment(tab.url) === withoutFragment(record.url)
      ) {
        await deps.windows.update(tab.windowId, { focused: true });
        await deps.tabs.update(tab.id, { active: true });
        return "reopened";
      }
    }
    return await openInNewTab(record, sameSession, deps);
  } catch {
    return "retry";
  }
}

async function usableWindow(get: () => Promise<{ id?: number; type?: string; incognito?: boolean }>) {
  try {
    const w = await get();
    if (w.id === undefined || w.incognito === true || (w.type !== undefined && w.type !== "normal")) return undefined;
    return w.id;
  } catch {
    return undefined;
  }
}

async function openInNewTab(record: ThoughtRecord, sameSession: boolean, deps: RestoreDeps): Promise<Outcome> {
  let windowId = sameSession ? await usableWindow(() => deps.windows.get(record.windowId)) : undefined;
  if (windowId === undefined) {
    windowId = await usableWindow(() => deps.windows.getLastFocused({ windowTypes: ["normal"] }));
  }
  if (windowId === undefined) {
    await deps.windows.create({ url: record.url, focused: true });
    return "reopened";
  }
  await deps.tabs.create({ url: record.url, windowId, active: true });
  try {
    await deps.windows.update(windowId, { focused: true });
  } catch {
    // The tab exists; a focus failure must not lead to a second tab on retry.
  }
  return "reopened";
}
