import type { Scheduler } from "./deps.ts";

export const ROUND_INTERVAL_MS = 1000;
export const KEEPALIVE_INTERVAL_MS = 20_000;

export interface LoopOptions {
  round(): Promise<void>;
  /** True while a thought is held, the snapshot is dirty or a restore is in flight. */
  needsPolling(): Promise<boolean>;
  scheduler: Scheduler;
  keepAlive(): void;
  onRunning(running: boolean): void;
  log(message: string): void;
}

/** Runs one round per second while needed, never two at once, and nothing at all otherwise. */
export class Loop {
  private readonly o: LoopOptions;
  private active = false;
  private again = false;
  private keepAliveHandle: unknown = null;

  constructor(options: LoopOptions) {
    this.o = options;
  }

  get running(): boolean {
    return this.active;
  }

  /** Starts the loop, or makes the running one go round at least once more. */
  kick(): void {
    this.again = true;
    if (this.active) return;
    this.active = true;
    this.keepAliveHandle = this.o.scheduler.setInterval(() => this.o.keepAlive(), KEEPALIVE_INTERVAL_MS);
    this.o.onRunning(true);
    void this.tick();
  }

  private async tick(): Promise<void> {
    this.again = false;
    try {
      await this.o.round();
    } catch (e) {
      this.o.log("round failed: " + (e instanceof Error ? e.name : "unknown"));
    }
    let more = true;
    try {
      more = await this.o.needsPolling();
    } catch {
      more = true;
    }
    if (more || this.again) {
      this.o.scheduler.setTimeout(() => void this.tick(), more ? ROUND_INTERVAL_MS : 0);
      return;
    }
    this.active = false;
    this.o.scheduler.clearInterval(this.keepAliveHandle);
    this.keepAliveHandle = null;
    this.o.onRunning(false);
  }
}
