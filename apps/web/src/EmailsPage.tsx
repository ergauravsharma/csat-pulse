/**
 * Emails (M6): the coaching emails sent to agents when QA approves a DSAT
 * review. See what went out, what's waiting, and what failed (and why).
 * Click a row to preview the email exactly as the agent gets it.
 *
 * Same scope as the DSATs: a manager sees their team's emails.
 * Admins and site admins can retry failed emails and send the queue now.
 */
import { useEffect, useState } from "react";
import type { EmailDetail, EmailListItem, EmailListResponse, EmailStatus, MeResponse } from "@csat-pulse/shared";
import { fetchEmail, fetchEmails, retryEmail, sendEmailsNow } from "./api";
import { timeAgo } from "./IngestionCard";
import { Link } from "./router";

const TABS: { key: EmailStatus | null; title: string }[] = [
  { key: null, title: "All" },
  { key: "pending", title: "Waiting" },
  { key: "sent", title: "Sent" },
  { key: "failed", title: "Failed" },
];

export function EmailsPage({ me }: { me: MeResponse }) {
  const canManage = me.user.role === "admin" || me.user.role === "site_admin";
  const [status, setStatus] = useState<EmailStatus | null>(null);
  const [page, setPage] = useState<EmailListResponse | null>(null);
  const [items, setItems] = useState<EmailListItem[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchEmails(status, null, controller.signal)
      .then((p) => {
        setPage(p);
        setItems(p.items);
        setError(null);
      })
      .catch((e) => !controller.signal.aborted && setError((e as Error).message));
    return () => controller.abort();
  }, [status, reloadKey]);

  async function loadMore() {
    if (!page?.nextCursor) return;
    const next = await fetchEmails(status, page.nextCursor);
    setPage(next);
    setItems((prev) => [...prev, ...next.items]);
  }

  async function sendNow() {
    try {
      const r = await sendEmailsNow();
      setMessage(`Sent ${r.sent}${r.retrying ? `, ${r.retrying} will be retried` : ""}${r.failed ? `, ${r.failed} failed` : ""} (via ${r.transport}).`);
      setReloadKey((k) => k + 1);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  const counts = page?.counts;
  return (
    <>
      <section className="card">
        <div className="card-head">
          <h2>Coaching emails</h2>
          {canManage && (
            <button type="button" className="secondary" onClick={sendNow}>
              Send waiting emails now
            </button>
          )}
        </div>
        <p className="muted">When QA approves a DSAT review, the agent gets an email with what went wrong and how to avoid it, copying their manager.</p>
        <div className="tabs">
          {TABS.map((t) => (
            <button key={t.title} type="button" className={`tab ${status === t.key ? "tab-on" : ""}`} onClick={() => setStatus(t.key)}>
              {t.title}
              {counts && <span className="tab-count">{(t.key ? counts[t.key] : counts.pending + counts.sent + counts.failed).toLocaleString()}</span>}
            </button>
          ))}
        </div>
        {message && <p className="notice">{message}</p>}
        {error && <p className="badge badge-down">{error}</p>}
        {page && items.length === 0 && <p className="muted">No emails here yet. Approve a DSAT review as QA to send one.</p>}

        {items.length > 0 && (
          <div className="table-wrap">
            <table className="dsat-table clickable">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Status</th>
                  <th>To</th>
                  <th>Subject</th>
                </tr>
              </thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id} onClick={() => setOpenId(openId === e.id ? null : e.id)} className={openId === e.id ? "row-open" : ""}>
                    <td className="nowrap">{timeAgo(e.createdAt)}</td>
                    <td className="nowrap">
                      <EmailStatusPill email={e} />
                    </td>
                    <td className="nowrap">{e.toName}</td>
                    <td>{e.subject}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page?.nextCursor && (
          <p>
            <button type="button" onClick={loadMore}>Load more</button>
          </p>
        )}
      </section>

      {openId !== null && <EmailPreview id={openId} canManage={canManage} onRetried={() => setReloadKey((k) => k + 1)} />}
    </>
  );
}

/** Status in words: "Waiting (retry 2 of 5)" says more than a colour */
function EmailStatusPill({ email }: { email: EmailListItem }) {
  if (email.status === "sent") return <span className="pill pill-green">Sent</span>;
  if (email.status === "failed") return <span className="pill pill-red">Failed</span>;
  return <span className="pill pill-blue">{email.attempts > 0 ? `Waiting (retry ${email.attempts + 1})` : "Waiting"}</span>;
}

function EmailPreview({ id, canManage, onRetried }: { id: number; canManage: boolean; onRetried(): void }) {
  const [email, setEmail] = useState<EmailDetail | null>(null);
  const [view, setView] = useState<"html" | "text">("html");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setEmail(null);
    fetchEmail(id, controller.signal)
      .then(setEmail)
      .catch((e) => !controller.signal.aborted && setError((e as Error).message));
    return () => controller.abort();
  }, [id]);

  async function retry() {
    try {
      await retryEmail(id);
      onRetried();
      setEmail(await fetchEmail(id));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (error) return <p className="badge badge-down">{error}</p>;
  if (!email) return <section className="card"><p className="badge">Loading…</p></section>;
  return (
    <section className="card">
      <div className="card-head">
        <h2>{email.subject}</h2>
        <span className="seg">
          <button type="button" className={view === "html" ? "on" : ""} onClick={() => setView("html")}>As the agent sees it</button>
          <button type="button" className={view === "text" ? "on" : ""} onClick={() => setView("text")}>Plain text</button>
        </span>
      </div>
      <dl className="email-meta">
        <dt>To</dt>
        <dd>{email.toName} &lt;{email.toEmail}&gt;</dd>
        {email.ccEmail && (
          <>
            <dt>Cc</dt>
            <dd>{email.ccEmail}</dd>
          </>
        )}
        <dt>Status</dt>
        <dd>
          <EmailStatusPill email={email} /> {email.sentAt && <span className="muted">sent {timeAgo(email.sentAt)}</span>}
          {email.status === "pending" && email.attempts > 0 && <span className="muted"> next try at {new Date(email.nextAttemptAt).toLocaleTimeString()}</span>}
        </dd>
        {email.lastError && (
          <>
            <dt>Last error</dt>
            <dd>{email.lastError} ({email.attempts} {email.attempts === 1 ? "try" : "tries"})</dd>
          </>
        )}
        {email.dsatId && (
          <>
            <dt>DSAT</dt>
            <dd>
              <Link to={`/dsats/${email.dsatId}`}>{email.caseId}</Link>
            </dd>
          </>
        )}
      </dl>
      {canManage && email.status === "failed" && (
        <p>
          <button type="button" onClick={retry}>Retry this email</button>
        </p>
      )}
      {view === "html" ? (
        // sandbox="" = the preview can't run scripts, submit forms or navigate this page,
        // a second safety net on top of the API escaping everything people typed
        <iframe className="email-frame" title="Email preview" sandbox="" srcDoc={email.htmlBody} />
      ) : (
        <pre className="email-text">{email.textBody}</pre>
      )}
    </section>
  );
}
