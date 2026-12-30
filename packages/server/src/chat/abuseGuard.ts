import { WindowLimiter } from "./limits";

/**
 * Keeps scripts and spammers from running up the AI bill. In memory, one process: a restart clears it, which is fine
 * because a blocked visitor is only blocked for an hour anyway.
 *  - an hourly limit per visitor, on top of the per-minute one
 *  - a strike for every refused request; five strikes in ten minutes block the visitor for an hour
 *  - a filled-in hidden field (only a script fills it) blocks right away
 */
export class AbuseGuard {
  private hourly: WindowLimiter;
  private strikes = new Map<string, number[]>();
  private blockedUntil = new Map<string, number>();

  constructor(
    perHour = 60,
    private readonly strikeLimit = 5,
    private readonly strikeWindowMs = 10 * 60_000,
    private readonly blockMs = 60 * 60_000,
    private readonly now: () => number = Date.now,
  ) {
    this.hourly = new WindowLimiter(perHour, 60 * 60_000, now);
  }

  isBlocked(key: string): boolean {
    const until = this.blockedUntil.get(key);
    if (until === undefined) return false;
    if (until <= this.now()) {
      this.blockedUntil.delete(key);
      return false;
    }
    return true;
  }

  /** Counts a request against the hourly limit. False means over the limit. */
  allowHourly(key: string): boolean {
    return this.hourly.allow(key);
  }

  /** Records a refused request. Returns true if this strike blocked the visitor. */
  strike(key: string): boolean {
    const now = this.now();
    if (this.blockedUntil.size > 10_000 || this.strikes.size > 10_000) this.sweep(now);
    const recent = (this.strikes.get(key) ?? []).filter((t) => t > now - this.strikeWindowMs);
    recent.push(now);
    this.strikes.set(key, recent);
    if (recent.length >= this.strikeLimit) {
      this.block(key);
      return true;
    }
    return false;
  }

  block(key: string): void {
    this.blockedUntil.set(key, this.now() + this.blockMs);
    this.strikes.delete(key);
  }

  private sweep(now: number): void {
    for (const [k, until] of this.blockedUntil) if (until <= now) this.blockedUntil.delete(k);
    for (const [k, times] of this.strikes) if (times.every((t) => t <= now - this.strikeWindowMs)) this.strikes.delete(k);
  }
}
