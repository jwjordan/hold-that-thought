/** Service worker entry: wiring only. Everything else is testable without Chrome. */
import { makeId } from "../../../bar/shared/protocol.ts";
import type { Request } from "../shared/types.ts";
import { Background } from "./background.ts";
import { pageSelectionProbe } from "./capture.ts";
import type { Deps, TabInfo } from "./deps.ts";

const ALARM = "hold-that-thought-loop";
const SESSION_KEY = "browserSessionId";

const newId = (): string => makeId(Date.now(), Math.random);

async function freshSessionId(): Promise<string> {
  const id = newId();
  await chrome.storage.session.set({ [SESSION_KEY]: id });
  return id;
}

async function sessionId(): Promise<string> {
  try {
    const items = await chrome.storage.session.get(SESSION_KEY);
    const id = items[SESSION_KEY];
    if (typeof id === "string" && id !== "") return id;
    return await freshSessionId();
  } catch {
    return newId();
  }
}

const deps: Deps = {
  storage: chrome.storage.local,
  tabs: {
    get: (tabId) => chrome.tabs.get(tabId) as Promise<TabInfo>,
    create: (props) => chrome.tabs.create(props) as Promise<TabInfo>,
    update: (tabId, props) => chrome.tabs.update(tabId, props),
  },
  windows: {
    get: (windowId) => chrome.windows.get(windowId),
    getLastFocused: (query) => chrome.windows.getLastFocused(query),
    create: (props) => chrome.windows.create(props) as Promise<chrome.windows.Window>,
    update: (windowId, props) => chrome.windows.update(windowId, props),
  },
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
  newId,
  sessionId,
  activeTab: async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return (tab as TabInfo | undefined) ?? null;
  },
  readSelection: async (tabId) => {
    const results = await chrome.scripting.executeScript({ target: { tabId }, func: pageSelectionProbe });
    const value = results[0]?.result;
    return typeof value === "string" ? value : null;
  },
  log: (message) => console.info("[hold-that-thought] " + message),
  scheduler: {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  },
  keepAlive: () => void chrome.runtime.getPlatformInfo(),
  setBadge: async ({ text, color, title }) => {
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setTitle({ title });
  },
  onLoopRunning: (running) => {
    if (running) void chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    else void chrome.alarms.clear(ALARM);
  },
};

const bg = new Background(deps);

chrome.runtime.onMessage.addListener((message: Request, _sender, sendResponse) => {
  void bg.handle(message).then(sendResponse);
  return true;
});

chrome.commands.onCommand.addListener((command) => {
  if (command === "hold-that-thought") void bg.handle({ type: "capture" });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) bg.loop.kick();
});

chrome.runtime.onStartup.addListener(() => {
  void freshSessionId().finally(() => bg.loop.kick());
});

chrome.runtime.onInstalled.addListener(() => {
  void freshSessionId().finally(() => bg.loop.kick());
});

void bg.refreshBadge();

// A worker woken for any event resumes the loop if a thought is held (one storage read when nothing is).
bg.loop.kick();
