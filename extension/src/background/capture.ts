import { CUE_MAX } from "../../../bar/shared/protocol.ts";
import { prepareCue } from "../../../bar/shared/fold.ts";
import type { ThoughtRecord } from "../shared/types.ts";
import type { TabInfo } from "./deps.ts";

/** Collapses whitespace and caps at CUE_MAX code points (a surrogate pair is never split). */
export function normalizeCue(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const points = Array.from(flat);
  return points.length > CUE_MAX ? points.slice(0, CUE_MAX).join("").trimEnd() : flat;
}

/** What the probe answers in one frame: that frame's effective origin and its selected text. */
export interface ProbeAnswer {
  origin: string;
  text: string;
}

/**
 * Runs inside the page via chrome.scripting.executeScript, so it must stay self-contained (no outer references).
 * Returns the frame's effective origin (self.origin: an about:blank or srcdoc frame inherits its parent's, where
 * location.origin reads "null"; a frame sandboxed without allow-same-origin has the opaque origin "null", while one
 * with allow-same-origin keeps its own) with the selected text, or with "" when there is none or it touches a
 * password field.
 */
export function pageSelectionProbe(): ProbeAnswer {
  const origin = String(self.origin);
  const answer = (text: string): ProbeAnswer => ({ origin, text });
  const LIMIT = 4000;
  const isPassword = (el: Element | null): boolean => {
    for (let e = el; e !== null; e = e.parentElement) {
      if (e.tagName === "INPUT" && String((e as HTMLInputElement).type).toLowerCase() === "password") return true;
    }
    return false;
  };
  const elementOf = (node: Node | null): Element | null =>
    node === null ? null : node.nodeType === 1 ? (node as Element) : node.parentElement;

  const active = document.activeElement;
  if (isPassword(active)) return answer("");
  if (active !== null) {
    const tag = active.tagName;
    const type = tag === "INPUT" ? String((active as HTMLInputElement).type).toLowerCase() : "";
    if (tag === "TEXTAREA" || ["text", "search", "url", "tel", "email"].includes(type)) {
      try {
        const field = active as HTMLInputElement | HTMLTextAreaElement;
        const start = field.selectionStart;
        const end = field.selectionEnd;
        if (start !== null && end !== null && end > start) return answer(field.value.slice(start, end).slice(0, LIMIT));
      } catch {
        // Some input types do not expose a selection; fall through to the window selection.
      }
    }
  }
  const sel = window.getSelection();
  if (sel === null || sel.rangeCount === 0) return answer("");
  if (isPassword(elementOf(sel.anchorNode)) || isPassword(elementOf(sel.focusNode))) return answer("");
  return answer(sel.toString().slice(0, LIMIT));
}

/** One frame's answer from chrome.scripting.executeScript. */
export interface FrameResult {
  frameId?: number;
  result?: unknown;
}

/** A well-formed probe answer (string origin and text), else null. */
function answerOf(value: unknown): ProbeAnswer | null {
  if (typeof value !== "object" || value === null) return null;
  const { origin, text } = value as Record<string, unknown>;
  if (typeof origin !== "string" || typeof text !== "string") return null;
  return { origin, text };
}

/** The opaque origin ("null"), or no origin at all. */
const opaque = (origin: string): boolean => origin === "" || origin === "null";

/**
 * The selection among the probe's per-frame answers. The top frame's (frameId 0) own answer always counts, whatever
 * its origin (a page served with a sandbox policy has the opaque origin "null" in the top frame too). A child frame
 * counts only when it and the top frame have the same origin and neither is opaque: Chrome also injects into frames
 * on any origin the extension holds a host permission for, and those never supply the cue. Among them: the top
 * frame's selection when it has one, else the first child frame's that has one, else "". Null when the top frame
 * gave no answer.
 */
export function pickFrameSelection(results: readonly FrameResult[]): string | null {
  const top = results.map((r) => (r.frameId === 0 ? answerOf(r.result) : null)).find((a) => a !== null) ?? null;
  if (top === null) return null;
  const found = (a: ProbeAnswer): boolean => a.text.trim() !== "";
  if (found(top)) return top.text;
  if (opaque(top.origin)) return "";
  const child = results
    .filter((r) => r.frameId !== 0)
    .map((r) => answerOf(r.result))
    .find((a): a is ProbeAnswer => a !== null && !opaque(a.origin) && a.origin === top.origin && found(a));
  return child === undefined ? "" : child.text;
}

/**
 * Runs the probe in every frame the grant reaches (`run(true)`); when that call throws, in the top frame only
 * (`run(false)`). Throws when that throws too (the caller then falls back to the title).
 */
export async function readSelectionInFrames(run: (allFrames: boolean) => Promise<readonly FrameResult[]>): Promise<string | null> {
  let results: readonly FrameResult[];
  try {
    results = await run(true);
  } catch {
    results = await run(false);
  }
  return pickFrameSelection(results);
}

/** The cue, on the bar and in the popup, when there is neither a selection nor a usable title. */
export const SAVED_PAGE = "Saved page";

/**
 * The tab title, whitespace-normalized and capped, or "" when it is no title: empty, or the page address itself.
 * Chrome gives a page without a title its formatted address as the title: `https://example.com/a b.txt` for an
 * https page (escapes decoded, an international host in Unicode), the same without the scheme for an http page
 * (`example.com/a b.txt`, `localhost:3000`). The rule runs on the raw trimmed title, before any cap.
 * A title that begins with `scheme://` (any scheme) and holds no whitespace is a URL, and counts as an address
 * whatever its host. Otherwise, let `rest` be the title without one leading `scheme://`, and `token` the start of
 * `rest` up to the first `/`, `?`, `#` or whitespace. The title is the address only when `token` is followed by the
 * end or by `/`, `?` or `#`; holds no `@`, and any `:` in it is inside a leading `[...]` or starts an all-digit port
 * at its end; has no upper-case letters (Chrome prints hosts in lower case, so `Amazon.com` is a name); and `token`,
 * parsed with the tab URL's own scheme (so a default port is dropped or kept alike on both sides), gives the tab
 * URL's host (port included), ignoring one leading `www.` and one trailing `.` on each hostname.
 * What it knowingly gives up: a single-word lower-case title equal to a portless host (`wiki` on `http://wiki/`)
 * counts as the address. The popup still shows the original title.
 */
export function usableTitle(title: string | undefined, url: string): string {
  const raw = (title ?? "").trim();
  if (raw === "" || isAddress(raw, url)) return "";
  return normalizeCue(raw);
}

function isAddress(title: string, url: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\/\S*$/i.test(title)) return true;
  const rest = title.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const token = /^[^/?#\s]*/.exec(rest)?.[0] ?? "";
  const after = rest.charAt(token.length);
  if (token === "" || (after !== "" && !"/?#".includes(after))) return false;
  if (token.includes("@") || !/^(?:\[[^\]]*\]|[^:[\]]*)(?::\d+)?$/.test(token)) return false;
  if (token !== token.toLowerCase()) return false;
  let named: URL;
  let page: URL;
  try {
    page = new URL(url);
    named = new URL(page.protocol + "//" + token); // the hostname comes back in punycode, as in the tab's URL
  } catch {
    return false;
  }
  const host = (u: URL): string => u.hostname.replace(/^www\./, "").replace(/\.$/, "") + (u.port === "" ? "" : ":" + u.port);
  return host(named) === host(page);
}

export interface CaptureInput {
  tab: TabInfo | null;
  readSelection(tabId: number): Promise<string | null>;
  thoughtId: string;
  now: number;
  browserSessionId: string;
}

export type CaptureResult = { ok: true; record: ThoughtRecord } | { ok: false; notice: string };

/** Builds a thought from the active tab, or says why it cannot. Stores nothing. */
export async function captureFromTab(input: CaptureInput): Promise<CaptureResult> {
  const tab = input.tab;
  if (tab === null || tab.id === undefined) return { ok: false, notice: "No tab to hold." };
  if (tab.incognito) return { ok: false, notice: "Not available in incognito windows." };
  let url: URL | null = null;
  try {
    url = tab.url === undefined || tab.url === "" ? null : new URL(tab.url);
  } catch {
    url = null;
  }
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) {
    return { ok: false, notice: "Only web pages can be held." };
  }
  let selection: string | null;
  try {
    selection = await input.readSelection(tab.id);
  } catch {
    selection = null; // the page blocks script injection: fall back to the title
  }
  // The bar never receives the page address: selection, else title, else a fixed text. Text the bar cannot show
  // (mostly "?" after folding) falls through to the next one; the popup keeps the original.
  const selected = normalizeCue(selection ?? "");
  const title = usableTitle(tab.title, tab.url as string);
  const cue = selected || title || SAVED_PAGE;
  const barCue = prepareCue(selected) || prepareCue(title) || SAVED_PAGE;
  return {
    ok: true,
    record: {
      schemaVersion: 1,
      thoughtId: input.thoughtId,
      capturedAt: input.now,
      title: tab.title ?? "",
      cue,
      barCue,
      url: tab.url as string,
      tabId: tab.id,
      windowId: tab.windowId,
      browserSessionId: input.browserSessionId,
    },
  };
}
