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

/**
 * Runs inside the page via chrome.scripting.executeScript, so it must stay self-contained (no outer references).
 * Returns the selected text, or "" when there is none or it touches a password field.
 */
export function pageSelectionProbe(): string {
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
  if (isPassword(active)) return "";
  if (active !== null) {
    const tag = active.tagName;
    const type = tag === "INPUT" ? String((active as HTMLInputElement).type).toLowerCase() : "";
    if (tag === "TEXTAREA" || ["text", "search", "url", "tel", "email"].includes(type)) {
      try {
        const field = active as HTMLInputElement | HTMLTextAreaElement;
        const start = field.selectionStart;
        const end = field.selectionEnd;
        if (start !== null && end !== null && end > start) return field.value.slice(start, end).slice(0, LIMIT);
      } catch {
        // Some input types do not expose a selection; fall through to the window selection.
      }
    }
  }
  const sel = window.getSelection();
  if (sel === null || sel.rangeCount === 0) return "";
  if (isPassword(elementOf(sel.anchorNode)) || isPassword(elementOf(sel.focusNode))) return "";
  return sel.toString().slice(0, LIMIT);
}

/** The cue, on the bar and in the popup, when there is neither a selection nor a usable title. */
export const SAVED_PAGE = "Saved page";

/**
 * The tab title, whitespace-normalized and capped, or "" when it is no title: empty, or the page address itself.
 * Chrome uses the address as the title of a page without one, and may show it without its scheme, decoded
 * (`%20` as a space), with an international domain in Unicode, or longer than any cap. So the rule is structural
 * and runs on the raw title: it is the address when it starts with a scheme and `://`, or when its first segment
 * (up to the first `/`, `?`, `#` or whitespace) names the tab's host. A real title that starts with the host and a
 * space ("example.com - Sign in") is lost too; the popup still shows the original title.
 */
export function usableTitle(title: string | undefined, url: string): string {
  const raw = (title ?? "").trim();
  if (raw === "" || isAddress(raw, url)) return "";
  return normalizeCue(raw);
}

function isAddress(title: string, url: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(title)) return true;
  const segment = title.split(/[/?#\s]/, 1)[0] ?? "";
  if (segment === "") return false;
  let named: URL;
  let page: URL;
  try {
    named = new URL("https://" + segment); // hostname comes back in punycode, as in the tab's URL
    page = new URL(url);
  } catch {
    return false;
  }
  const bare = (h: string): string => h.toLowerCase().replace(/^www\./, "");
  return bare(named.hostname) === bare(page.hostname) || bare(named.host) === bare(page.host);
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
