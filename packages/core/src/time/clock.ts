/** Source of the current time. The engine never reads the system clock directly. */
export interface Clock {
  /** Current instant in epoch milliseconds. */
  now(): number;
}

/** Clock backed by `Date.now()`, for applications. */
export const systemClock: Clock = Object.freeze({ now: () => Date.now() });

/** Clock that always returns the same instant. */
export function fixedClock(at: number): Clock {
  return Object.freeze({ now: () => at });
}

/** Clock that only moves when told to; for tests and simulations. */
export class ManualClock implements Clock {
  #now: number;
  constructor(start: number) {
    this.#now = start;
  }
  now(): number {
    return this.#now;
  }
  /** Moves the clock forward by `ms` (must be non-negative). */
  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError("ManualClock can only move forward.");
    this.#now += ms;
  }
  set(at: number): void {
    this.#now = at;
  }
}
