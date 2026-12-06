import type { LinkStatus } from "../shared/types.ts";
import type { Scheduler } from "./deps.ts";

export const ROUND_INTERVAL_MS = 1000;
export const APP_CLOSED_INTERVAL_MS = 3000;
export const WAITING_INTERVAL_MS = 5000;
export const KEEPALIVE_INTERVAL_MS = 20_000;
/** After the bar has not answered (or refused the password) for this long, the 30-second alarm drives the rounds. */
export const PARK_AFTER_MS = 120_000;

/** Delay between rounds: once a second while the link is ok (or not yet known), gentler when nothing can happen. */
export function roundInterval(status: LinkStatus): number {
  if (status === "app-closed") return APP_CLOSED_INTERVAL_MS;
  if (status === "waiting" || status === "denied") return WAITING_INTERVAL_MS;
  return ROUND_INTERVAL_MS;
}

/** What follows a round: the delay to the next one, "alarm" to leave it to the alarm, or null to stop. */
export type Next = number | "alarm" | null;

export interface LoopOptions {
  round(): Promise<void>;
  /**
   * The delay before the next round, or null to stop. Rounds are needed while a thought is held, the snapshot is
   * dirty or a restore is in flight. "alarm": rounds are still needed but no bar answers, so the loop stops its
   * timer and keep-alive pings while staying reported as running (main.ts keeps the alarm, which kicks it).
   */
  nextDelay(): Promise<Next>;
  scheduler: Scheduler;
  keepAlive(): void;
  onRunning(running: boolean): void;
  log(message: string): void;
}

/** Runs rounds while needed at the delay nextDelay() gives, never two at once, and nothing at all otherwise. */
export class Loop {
  private readonly o: LoopOptions;
  private active = false;
  /** onRunning(true) was reported and not yet withdrawn: the alarm exists. */
  private reported = false;
  private again = false;
  private inRound = false;
  private keepAliveHandle: unknown = null;
  private timer: unknown = null;
  /** Only the newest scheduled timer may run a round (a scheduler may not clear timers). */
  private token = 0;

  constructor(options: LoopOptions) {
    this.o = options;
  }

  get running(): boolean {
    return this.active;
  }

  /** Starts the loop, or makes the running one go round once more as soon as possible. */
  kick(): void {
    this.again = true;
    if (this.active) {
      // Waiting between rounds: go now instead of after a gentle delay. Mid-round: tick() goes again at once.
      if (!this.inRound) this.schedule(0);
      return;
    }
    this.active = true;
    this.keepAliveHandle = this.o.scheduler.setInterval(() => this.o.keepAlive(), KEEPALIVE_INTERVAL_MS);
    if (!this.reported) {
      this.reported = true;
      this.o.onRunning(true);
    }
    void this.tick();
  }

  private schedule(ms: number): void {
    if (this.timer !== null) this.o.scheduler.clearTimeout(this.timer);
    const token = ++this.token;
    this.timer = this.o.scheduler.setTimeout(() => {
      if (token !== this.token) return;
      this.timer = null;
      void this.tick();
    }, ms);
  }

  private async tick(): Promise<void> {
    this.again = false;
    this.inRound = true;
    try {
      await this.o.round();
    } catch (e) {
      this.o.log("round failed: " + (e instanceof Error ? e.name : "unknown"));
    }
    let next: Next;
    try {
      next = await this.o.nextDelay();
    } catch {
      next = ROUND_INTERVAL_MS;
    }
    this.inRound = false;
    if (this.again || typeof next === "number") {
      this.schedule(typeof next === "number" && !this.again ? next : 0);
      return;
    }
    this.active = false;
    this.o.scheduler.clearInterval(this.keepAliveHandle);
    this.keepAliveHandle = null;
    if (next === "alarm") return;
    this.reported = false;
    this.o.onRunning(false);
  }
}
