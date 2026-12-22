import { createHash } from "node:crypto";

/** Per-visitor sliding-window limit kept in memory. */
export class WindowLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts one request for the key and returns whether it is within the limit. */
  allow(key: string): boolean {
    const now = this.now();
    if (this.buckets.size > 10_000) {
      for (const [k, v] of this.buckets) if (v.resetAt < now) this.buckets.delete(k);
    }
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= this.limit;
  }
}

/** Counts requests per target per UTC day, so one busy day cannot run up a bill. */
export class DailyCap {
  private counts = new Map<string, number>();
  constructor(
    private readonly limit: number,
    private readonly now: () => number = Date.now,
  ) {}

  allow(target: string): boolean {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const key = `${target}:${day}`;
    for (const k of this.counts.keys()) if (!k.endsWith(day)) this.counts.delete(k);
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next <= this.limit;
  }
}

/** A stable, non-reversible tag for a visitor, so transcripts can group a visitor's chats without storing the IP. */
export function hashVisitor(ip: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${ip}`).digest("hex").slice(0, 16);
}
