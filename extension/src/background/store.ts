import { defaultState, STATE_KEY, type CompanionState } from "../shared/types.ts";
import type { StorageAreaLike } from "./deps.ts";

function coerce(value: unknown, now: number): CompanionState {
  if (typeof value !== "object" || value === null || (value as { schemaVersion?: unknown }).schemaVersion !== 1) {
    return defaultState(now);
  }
  return { ...defaultState(now), ...(value as Partial<CompanionState>) };
}

/**
 * The one state object. Every change goes through update(), which runs the changes one at a time so two events
 * never interleave a read-modify-write. The state is re-read from storage on every update.
 */
export class Store {
  private readonly area: StorageAreaLike;
  private readonly now: () => number;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly onChange: ((s: CompanionState) => void) | null;

  constructor(area: StorageAreaLike, now: () => number, onChange?: (s: CompanionState) => void) {
    this.area = area;
    this.now = now;
    this.onChange = onChange ?? null;
  }

  async read(): Promise<CompanionState> {
    const items = await this.area.get(STATE_KEY);
    return coerce(items[STATE_KEY], this.now());
  }

  /** Applies fn to the current state; fn returns the new state, or null for no change. Resolves to the state after. */
  update(fn: (s: CompanionState) => CompanionState | null): Promise<CompanionState> {
    const run = async (): Promise<CompanionState> => {
      const s = await this.read();
      const next = fn(s);
      if (next === null) return s;
      await this.area.set({ [STATE_KEY]: next });
      this.onChange?.(next);
      return next;
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    return result;
  }
}
