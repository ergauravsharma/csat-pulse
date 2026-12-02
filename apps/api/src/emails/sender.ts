/**
 * Delivers what's waiting in the email outbox (the "relay" half of the
 * transactional outbox pattern). Runs every few seconds from server.ts.
 *
 *   1. CLAIM  a batch of due emails by pushing their next_attempt_at a few
 *             minutes ahead (a "lease"). FOR UPDATE SKIP LOCKED means two API
 *             instances never grab the same row.
 *   2. SEND   each one through the transport.
 *   3. RECORD sent, or a failure with a longer wait before the next try
 *             (1 min, 5 min, 30 min, 2 h). After 5 failures it's marked failed
 *             and waits for a person (an admin can press Retry).
 *
 * If the process dies between SEND and RECORD, the lease runs out and the email
 * is tried again. So delivery is "at least once": a rare duplicate is possible,
 * a lost email is not. For a coaching email that's the right trade.
 */
import { MAX_EMAIL_ATTEMPTS } from "@csat-pulse/shared";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { dsatEvents, emailOutbox } from "../db/schema.js";
import type { MailTransport } from "./transport.js";

/** Wait before retry number 1, 2, 3, 4 (in minutes) */
export const RETRY_MINUTES = [1, 5, 30, 120];
/** How long a claimed email is reserved for this sender */
const LEASE_MINUTES = 5;

export interface SenderOptions {
  from: string;
  batchSize?: number;
  /** Tests control the clock */
  now?: () => Date;
}

export interface SendResult {
  sent: number;
  retrying: number;
  failed: number;
}

type OutboxRow = typeof emailOutbox.$inferSelect;

export class EmailSender {
  private running = false;

  constructor(
    private readonly db: Db,
    private readonly transport: MailTransport,
    private readonly options: SenderOptions,
  ) {}

  get transportName(): string {
    return this.transport.name;
  }

  /** Send everything that's due. Safe to call often: overlapping calls do nothing. */
  async processDue(): Promise<SendResult> {
    const result: SendResult = { sent: 0, retrying: 0, failed: 0 };
    // Inside one process, the timer and a manual call can't run at the same time
    if (this.running) return result;
    this.running = true;
    try {
      for (const email of await this.claim()) {
        const outcome = await this.deliver(email);
        result[outcome] += 1;
      }
    } finally {
      this.running = false;
    }
    return result;
  }

  /** Step 1: reserve up to batchSize due emails, oldest first */
  private async claim(): Promise<OutboxRow[]> {
    const now = this.now();
    const leaseUntil = new Date(now.getTime() + LEASE_MINUTES * 60_000);
    const limit = this.options.batchSize ?? 20;
    // One statement: pick due rows (skipping any another sender has locked) and push them ahead
    return this.db
      .update(emailOutbox)
      .set({ nextAttemptAt: leaseUntil })
      .where(
        sql`${emailOutbox.id} in (
          select id from email_outbox
          where status = 'pending' and next_attempt_at <= ${now.toISOString()}::timestamptz
          order by next_attempt_at, id
          limit ${limit}
          for update skip locked
        )`,
      )
      .returning();
  }

  /** Steps 2 and 3 for one email */
  private async deliver(email: OutboxRow): Promise<keyof SendResult> {
    const attempts = email.attempts + 1;
    try {
      await this.transport.send({
        from: this.options.from,
        to: `${email.toName} <${email.toEmail}>`,
        cc: email.ccEmail ?? undefined,
        subject: email.subject,
        text: email.textBody,
        html: email.htmlBody,
      });
    } catch (err) {
      const message = (err as Error).message?.slice(0, 500) || "Unknown error";
      const giveUp = attempts >= MAX_EMAIL_ATTEMPTS;
      const waitMinutes = RETRY_MINUTES[Math.min(attempts - 1, RETRY_MINUTES.length - 1)]!;
      await this.db
        .update(emailOutbox)
        .set({
          attempts,
          lastError: message,
          status: giveUp ? "failed" : "pending",
          nextAttemptAt: new Date(this.now().getTime() + waitMinutes * 60_000),
        })
        .where(eq(emailOutbox.id, email.id));
      if (giveUp && email.dsatId) {
        await this.db.insert(dsatEvents).values({ dsatId: email.dsatId, userId: null, action: "email_failed", note: `Gave up after ${attempts} tries: ${message}` });
      }
      return giveUp ? "failed" : "retrying";
    }

    // Accepted by the mail server: record it (and in the DSAT's timeline)
    await this.db
      .update(emailOutbox)
      .set({ attempts, status: "sent", sentAt: this.now(), lastError: null })
      .where(eq(emailOutbox.id, email.id));
    if (email.dsatId) {
      await this.db.insert(dsatEvents).values({ dsatId: email.dsatId, userId: null, action: "email_sent", note: `To ${email.toName} <${email.toEmail}> via ${this.transport.name}` });
    }
    return "sent";
  }

  /** An admin's "Retry" on a failed email: back in the queue, due now, with fresh tries */
  async retry(id: number): Promise<boolean> {
    const updated = await this.db
      .update(emailOutbox)
      .set({ status: "pending", attempts: 0, nextAttemptAt: this.now() })
      .where(and(eq(emailOutbox.id, id), eq(emailOutbox.status, "failed")))
      .returning({ id: emailOutbox.id });
    return updated.length > 0;
  }

  /** Run processDue every few seconds. Returns a function that stops it. */
  start(everySeconds: number): () => void {
    const timer = setInterval(() => {
      this.processDue().catch((err) => console.error("[email] sender error:", err));
    }, everySeconds * 1000);
    timer.unref(); // don't keep the process alive just for this
    return () => clearInterval(timer);
  }

  private now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }
}
