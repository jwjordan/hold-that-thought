import { deviceDataDir, INBOX_FILE, OUTBOX_FILE, parseOutbox, type Outbox } from "../../../bar/shared/protocol.ts";
import { BAR_APP_ID } from "../shared/types.ts";
import type { FetchLike, FetchResponseLike } from "./deps.ts";

export interface BarConfig {
  address: string;
  password: string;
}

export type OutboxResult =
  | { kind: "ok"; outbox: Outbox }
  | { kind: "missing" } // the bar answered but there is no valid outbox
  | { kind: "unreachable" };

export type InboxReadResult =
  | { kind: "ok"; text: string }
  | { kind: "missing" } // the bar answered but there is no inbox.json
  | { kind: "unreachable" };

export type WriteResult = { ok: true } | { ok: false; reason: "unreachable" | "rejected" };

export const DATA_DIR = deviceDataDir(BAR_APP_ID);

/** Adds a missing scheme and drops a trailing slash. Null unless the result is a plain http: or https: address. */
export function normalizeAddress(raw: string): string | null {
  let text = raw.trim();
  if (text === "") return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "http://" + text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export class BarClient {
  private readonly fetchFn: FetchLike;
  private readonly timeoutMs: number;

  constructor(fetchFn: FetchLike, timeoutMs = 2000) {
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
  }

  /** One request with the timeout; null when nothing answered (or the address is invalid). Never throws. */
  private async call(
    cfg: BarConfig,
    method: string,
    endpoint: string,
    path: string | null,
    body?: string,
  ): Promise<FetchResponseLike | null> {
    const base = normalizeAddress(cfg.address);
    if (base === null) return null;
    const url = base + endpoint + (path === null ? "" : "?path=" + encodeURIComponent(path));
    const headers: Record<string, string> = {};
    if (cfg.password !== "") headers["X-API-Token"] = cfg.password;
    if (body !== undefined) headers["Content-Type"] = "application/octet-stream";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const init = { method, headers, signal: controller.signal, ...(body === undefined ? {} : { body }) };
      return await this.fetchFn(url, init);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async callText(cfg: BarConfig, method: string, endpoint: string, path: string | null, body?: string) {
    const res = await this.call(cfg, method, endpoint, path, body);
    if (res === null) return null;
    try {
      return { ok: res.ok, status: res.status, text: await res.text() };
    } catch {
      return null;
    }
  }

  async readOutbox(cfg: BarConfig): Promise<OutboxResult> {
    const res = await this.callText(cfg, "GET", "/api/storage/read", DATA_DIR + "/" + OUTBOX_FILE);
    if (res === null) return { kind: "unreachable" };
    if (!res.ok) return { kind: "missing" };
    const outbox = parseOutbox(res.text);
    return outbox === null ? { kind: "missing" } : { kind: "ok", outbox };
  }

  /** Reads inbox.json back as text, to check it before deciding to rewrite it. */
  async readInbox(cfg: BarConfig): Promise<InboxReadResult> {
    const res = await this.callText(cfg, "GET", "/api/storage/read", DATA_DIR + "/" + INBOX_FILE);
    if (res === null) return { kind: "unreachable" };
    if (!res.ok) return { kind: "missing" };
    return { kind: "ok", text: res.text };
  }

  /** Writes inbox.json; a rejected write is retried once after creating the folder. */
  async writeInbox(cfg: BarConfig, text: string): Promise<WriteResult> {
    const path = DATA_DIR + "/" + INBOX_FILE;
    const first = await this.callText(cfg, "POST", "/api/storage/write", path, text);
    if (first === null) return { ok: false, reason: "unreachable" };
    if (first.ok) return { ok: true };
    const mk = await this.callText(cfg, "POST", "/api/storage/mkdir", DATA_DIR);
    if (mk === null) return { ok: false, reason: "unreachable" };
    const second = await this.callText(cfg, "POST", "/api/storage/write", path, text);
    if (second === null) return { ok: false, reason: "unreachable" };
    return second.ok ? { ok: true } : { ok: false, reason: "rejected" };
  }

  /** True when a bar answers /api/version. */
  async ping(cfg: BarConfig): Promise<boolean> {
    const res = await this.callText(cfg, "GET", "/api/version", null);
    return res !== null && res.ok;
  }
}
