/**
 * HOW an email leaves the app. The sender only knows this small interface,
 * so swapping SMTP for a provider's API later (SendGrid, SES...) means one
 * new class, and tests can use a fake that records messages or fails on purpose.
 */
import nodemailer, { type Transporter } from "nodemailer";

export interface MailMessage {
  from: string;
  to: string; // "Name <address>"
  cc?: string;
  subject: string;
  text: string;
  html: string;
}

export interface MailTransport {
  /** Short name shown in logs and the Emails page */
  readonly name: string;
  /** Resolves when the mail server accepted the message; throws if it didn't */
  send(message: MailMessage): Promise<void>;
}

/**
 * Real delivery over SMTP. Locally that's Mailpit (docker-compose: SMTP on
 * :1025, inbox at http://localhost:8025), which catches everything, so
 * nothing ever reaches a real inbox. In production: the provider's SMTP URL.
 */
export class SmtpTransport implements MailTransport {
  readonly name = "smtp";
  private readonly transporter: Transporter;

  constructor(url: string) {
    // e.g. smtp://localhost:1025 or smtps://user:pass@smtp.example.com:465
    this.transporter = nodemailer.createTransport(url);
  }

  async send(message: MailMessage): Promise<void> {
    await this.transporter.sendMail(message);
  }
}

/**
 * No mail server configured (the default for local runs without Docker):
 * "deliver" by writing one line to the console. The full email is still in
 * the outbox, and the Emails page shows exactly what would have been sent.
 */
export class LogTransport implements MailTransport {
  readonly name = "log";
  async send(message: MailMessage): Promise<void> {
    console.log(`[email] to ${message.to}${message.cc ? ` cc ${message.cc}` : ""}: ${message.subject}`);
  }
}

/** For tests: keeps every message, and can be told to fail the next N sends */
export class MemoryTransport implements MailTransport {
  readonly name = "memory";
  readonly sent: MailMessage[] = [];
  failNext = 0;
  failWith = "Mail server unavailable";

  async send(message: MailMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new Error(this.failWith);
    }
    this.sent.push(message);
  }
}
