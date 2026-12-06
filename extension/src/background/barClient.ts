import { deviceDataDir, INBOX_FILE, OUTBOX_FILE, parseOutbox, type Outbox } from "../../../bar/shared/protocol.ts";
import { BAR_APP_ID, DEFAULT_BAR_ADDRESS } from "../shared/types.ts";
import type { FetchLike, FetchResponseLike } from "./deps.ts";

export interface BarConfig {
  address: string;
  password: string;
}

/**
 * How the bar answered a read. `missing`: 400 or 404 (no such file) or a file that is not a valid document.
 * `denied`: 401 or 403 (wrong or missing password). `error`: any other non-2xx answer. `unreachable`: no answer.
 */
export type OutboxResult =
  | { kind: "ok"; outbox: Outbox }
  | { kind: "missing" }
  | { kind: "denied" }
  | { kind: "error" }
  | { kind: "unreachable" };

export type InboxReadResult =
  | { kind: "ok"; text: string }
  | { kind: "missing" }
  | { kind: "denied" }
  | { kind: "error" }
  | { kind: "unreachable" };

/**
 * `error`: the answer was larger than MAX_ANSWER_BYTES; this call does not retry the write (a snapshot still dirty is
 * written again on the next round).
 */
export type WriteResult = { ok: true } | { ok: false; reason: "unreachable" | "rejected" | "denied" | "error" };

interface Answer {
  ok: boolean;
  status: number;
  text: string;
}

/** Classifies a non-2xx answer to a read. */
function failed(status: number): "missing" | "denied" | "error" {
  if (status === 400 || status === 404) return "missing";
  if (status === 401 || status === 403) return "denied";
  return "error";
}

/** An answer larger than MAX_ANSWER_BYTES: an error answer (status 0) whose body was not (fully) read. */
const TOO_LARGE: Answer = { ok: false, status: 0, text: "" };

const isDenied = (a: Answer): boolean => a.status === 401 || a.status === 403;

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

/**
 * The optional host permission an address needs, or null for the default USB address (covered by host_permissions).
 * The pattern has no port: Chrome match patterns cover every port.
 */
export function permissionPattern(address: string): string | null {
  const url = new URL(address);
  if (url.origin === new URL(DEFAULT_BAR_ADDRESS).origin) return null;
  return `${url.protocol}//${url.hostname}/*`;
}

/** The largest answer read from the bar. Its documents are a few hundred bytes. */
export const MAX_ANSWER_BYTES = 65_536;

/**
 * The body as text, or null when it is larger than MAX_ANSWER_BYTES. A body stream is read in chunks and cancelled
 * at the limit; without one (some fetch stand-ins), text() is read and measured.
 */
async function readCapped(res: FetchResponseLike): Promise<string | null> {
  const body = res.body;
  if (body === undefined || body === null) {
    const text = await res.text();
    return new TextEncoder().encode(text).length > MAX_ANSWER_BYTES ? null : text;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      void reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

export class BarClient {
  private readonly fetchFn: FetchLike;
  private readonly timeoutMs: number;

  constructor(fetchFn: FetchLike, timeoutMs = 2000) {
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
  }

  /**
   * One request, body included, under one timeout: a bar that sends its headers and then stalls is abandoned like
   * one that never answers. Null when nothing (complete) answered or the address is invalid. Never throws.
   */
  private async call(cfg: BarConfig, method: string, endpoint: string, path: string | null, body?: string): Promise<Answer | null> {
    const base = normalizeAddress(cfg.address);
    if (base === null) return null;
    const url = base + endpoint + (path === null ? "" : "?path=" + encodeURIComponent(path));
    const headers: Record<string, string> = {};
    if (cfg.password !== "") headers["X-API-Token"] = cfg.password;
    if (body !== undefined) headers["Content-Type"] = "application/octet-stream";
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, this.timeoutMs);
    });
    const exchange = (async (): Promise<Answer | null> => {
      // A redirect is an error: the password header must never follow the request to another address.
      const init = { method, headers, signal: controller.signal, redirect: "error" as const, ...(body === undefined ? {} : { body }) };
      const res = await this.fetchFn(url, init);
      const length = res.headers.get("Content-Length");
      if (length !== null && Number(length) > MAX_ANSWER_BYTES) {
        controller.abort(); // the body is never read
        return TOO_LARGE;
      }
      const text = await readCapped(res);
      if (text === null) {
        controller.abort();
        return TOO_LARGE;
      }
      return { ok: res.ok, status: res.status, text };
    })().catch(() => null);
    try {
      return await Promise.race([exchange, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  async readOutbox(cfg: BarConfig): Promise<OutboxResult> {
    const res = await this.call(cfg, "GET", "/api/storage/read", DATA_DIR + "/" + OUTBOX_FILE);
    if (res === null) return { kind: "unreachable" };
    if (!res.ok) return { kind: failed(res.status) };
    const outbox = parseOutbox(res.text);
    return outbox === null ? { kind: "missing" } : { kind: "ok", outbox };
  }

  /** Reads inbox.json back as text, to check it before deciding to rewrite it. */
  async readInbox(cfg: BarConfig): Promise<InboxReadResult> {
    const res = await this.call(cfg, "GET", "/api/storage/read", DATA_DIR + "/" + INBOX_FILE);
    if (res === null) return { kind: "unreachable" };
    if (!res.ok) return { kind: failed(res.status) };
    return { kind: "ok", text: res.text };
  }

  /**
   * Writes inbox.json; a rejected write is retried once after creating the folder. A refused password or an
   * oversized answer is not retried.
   */
  async writeInbox(cfg: BarConfig, text: string): Promise<WriteResult> {
    const path = DATA_DIR + "/" + INBOX_FILE;
    const first = await this.call(cfg, "POST", "/api/storage/write", path, text);
    if (first === null) return { ok: false, reason: "unreachable" };
    if (first === TOO_LARGE) return { ok: false, reason: "error" };
    if (first.ok) return { ok: true };
    if (isDenied(first)) return { ok: false, reason: "denied" };
    const mk = await this.call(cfg, "POST", "/api/storage/mkdir", DATA_DIR);
    if (mk === null) return { ok: false, reason: "unreachable" };
    if (isDenied(mk)) return { ok: false, reason: "denied" };
    const second = await this.call(cfg, "POST", "/api/storage/write", path, text);
    if (second === null) return { ok: false, reason: "unreachable" };
    if (second === TOO_LARGE) return { ok: false, reason: "error" };
    if (second.ok) return { ok: true };
    return { ok: false, reason: isDenied(second) ? "denied" : "rejected" };
  }

  /** True when a bar answers /api/version. */
  async ping(cfg: BarConfig): Promise<boolean> {
    const res = await this.call(cfg, "GET", "/api/version", null);
    return res !== null && res.ok;
  }
}
