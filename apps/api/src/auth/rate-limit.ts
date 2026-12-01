/**
 * Slows down password guessing: after 5 failed logins for the same email
 * from the same address within 15 minutes, further tries get 429 until the
 * window passes. A successful login clears the counter.
 *
 * Kept in memory, which is fine for one API process. With several servers
 * you'd keep the counters in a shared store (Redis or the database).
 */
export class LoginRateLimiter {
  private readonly failures = new Map<string, number[]>(); // key -> times of recent failures

  constructor(
    private readonly maxFailures = 5,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  private key(email: string, ip: string): string {
    return `${email.toLowerCase()}|${ip}`;
  }

  /** Failures still inside the window (older ones are forgotten) */
  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const kept = (this.failures.get(key) ?? []).filter((t) => t > cutoff);
    if (kept.length) this.failures.set(key, kept);
    else this.failures.delete(key);
    return kept;
  }

  /** Seconds to wait before trying again, or 0 if allowed now. */
  retryAfterSeconds(email: string, ip: string): number {
    const recent = this.recent(this.key(email, ip));
    if (recent.length < this.maxFailures) return 0;
    const oldest = recent[0]!;
    return Math.max(1, Math.ceil((oldest + this.windowMs - this.now()) / 1000));
  }

  recordFailure(email: string, ip: string): void {
    const key = this.key(email, ip);
    this.failures.set(key, [...this.recent(key), this.now()]);
  }

  recordSuccess(email: string, ip: string): void {
    this.failures.delete(this.key(email, ip));
  }
}
