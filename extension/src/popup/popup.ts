/** Popup wiring: sends Requests, renders describe(state). All user text goes through textContent. */
import { STATE_KEY, type CompanionState, type Request, type Response } from "../shared/types.ts";
import {
  COMMAND_NAME,
  describe,
  passwordAfterAddressChange,
  passwordToSave,
  planAddress,
  SHORTCUTS_URL,
  testText,
  type View,
} from "./view.ts";

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (found === null) throw new Error("missing #" + id);
  return found as T;
}

function setText(id: string, text: string): void {
  el(id).textContent = text;
}

let lastState: CompanionState | null = null;
let lastError: string | null = null;
let shortcut: string | undefined;
let formFilled = false;
/** True while the password field is empty because the popup emptied it, not the user. */
let autoCleared = false;
/** True once the user has typed in the password field since the form last filled it. */
let touched = false;

async function send(req: Request): Promise<Response | null> {
  try {
    const res = (await chrome.runtime.sendMessage(req)) as Response | undefined;
    if (res === undefined) return null;
    lastState = res.state;
    // A refresh keeps the error of the last action on screen; the next action replaces it.
    if (req.type !== "getState" || !res.ok) lastError = res.ok ? null : res.error;
    render();
    return res;
  } catch {
    lastError = "The extension is not responding. Try again.";
    render();
    return null;
  }
}

async function readShortcut(): Promise<void> {
  try {
    const commands = await chrome.commands.getAll();
    shortcut = commands.find((c) => c.name === COMMAND_NAME)?.shortcut;
  } catch {
    shortcut = undefined;
  }
}

function show(view: View): void {
  el("ready").hidden = view.kind !== "ready";
  el("held").hidden = view.kind !== "held";
  el("choice").hidden = view.kind !== "choice";

  if (view.kind === "ready") {
    el("shortcut-line").hidden = view.shortcut === null;
    el("shortcut-missing").hidden = view.shortcut !== null;
    setText("shortcut-line", view.shortcut === null ? "" : "Shortcut: " + view.shortcut);
  } else if (view.kind === "held") {
    setText("cue", view.cue);
    setText("title", view.title);
    el("title").hidden = view.title === "" || view.title === view.cue;
    setText("host", view.host);
    el("host").hidden = view.host === "";
    setText("age", "· " + view.age);
    setText("link", view.link ?? "");
    el("link").hidden = view.link === null;
  } else {
    setText("first-cue", view.firstCue);
    setText("second-cue", view.secondCue);
  }

  const notices = el("notices");
  notices.replaceChildren(
    ...view.notices.map((n) => {
      const p = document.createElement("p");
      p.textContent = n;
      return p;
    }),
  );
}

function render(): void {
  if (lastState === null) return;
  show(describe(lastState, shortcut, Date.now(), lastError));
  if (!formFilled) {
    el<HTMLInputElement>("address").value = lastState.bar.address;
    el<HTMLInputElement>("password").value = lastState.bar.password;
    touched = false;
    formFilled = true;
  }
}

function busy<T>(button: HTMLButtonElement, work: () => Promise<T>): void {
  button.disabled = true;
  void work().finally(() => {
    button.disabled = false;
  });
}

function onClick(id: string, req: Request): void {
  const button = el<HTMLButtonElement>(id);
  button.addEventListener("click", () => busy(button, () => send(req)));
}

onClick("capture", { type: "capture" });
onClick("reopen", { type: "reopen" });
onClick("forget", { type: "forget" });
onClick("keep", { type: "keep" });
onClick("replace", { type: "replace" });

el("set-shortcut").addEventListener("click", (event) => {
  event.preventDefault();
  void chrome.tabs.create({ url: SHORTCUTS_URL });
});

const barMessage = (text: string): void => setText("bar-message", text);

const passwordField = () => ({ value: el<HTMLInputElement>("password").value, autoCleared, touched });

el<HTMLInputElement>("address").addEventListener("change", () => {
  if (lastState === null) return;
  const next = passwordAfterAddressChange(lastState.bar, el<HTMLInputElement>("address").value, passwordField());
  el<HTMLInputElement>("password").value = next.value;
  autoCleared = next.autoCleared;
  touched = next.touched;
});

el<HTMLInputElement>("password").addEventListener("input", () => {
  autoCleared = false;
  touched = true;
});

el<HTMLFormElement>("bar-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const address = el<HTMLInputElement>("address").value;
  const plan = planAddress(address);
  const password = lastState === null ? el<HTMLInputElement>("password").value : passwordToSave(lastState.bar, address, passwordField());
  if (!plan.ok) {
    barMessage(plan.error);
    return;
  }
  const save = el<HTMLButtonElement>("save");
  busy(save, async () => {
    if (plan.origin !== null) {
      // Called first in the click handler: permissions.request needs the user gesture.
      let granted = false;
      try {
        granted = await chrome.permissions.request({ origins: [plan.origin] });
      } catch {
        granted = false;
      }
      if (!granted) {
        barMessage("Not saved: Chrome needs permission to reach " + new URL(plan.address).host + ".");
        return;
      }
    }
    const res = await send({ type: "setBar", address: plan.address, password });
    if (res === null) return;
    if (res.ok) {
      el<HTMLInputElement>("address").value = res.state.bar.address;
      el<HTMLInputElement>("password").value = res.state.bar.password;
      autoCleared = false;
      touched = false;
      barMessage("Saved.");
    } else {
      barMessage(res.error);
      // The answer is shown under the button; keep it out of the notices area.
      lastError = null;
      render();
    }
  });
});

el<HTMLButtonElement>("test").addEventListener("click", () => {
  const button = el<HTMLButtonElement>("test");
  barMessage("Testing the saved address...");
  busy(button, async () => {
    const res = await send({ type: "testBar" });
    if (res === null) return;
    barMessage(res.ok ? testText(res.state.link.status) : res.error);
    if (!res.ok) {
      // The answer is shown under the button; keep it out of the notices area.
      lastError = null;
      render();
    }
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && STATE_KEY in changes) void send({ type: "getState" });
});

// Keep "how long ago" current while the popup stays open.
setInterval(render, 30_000);

// The first request says the popup opened: while a thought is held, the companion then tries the bar at once.
void readShortcut().then(() => send({ type: "getState", opening: true }));
