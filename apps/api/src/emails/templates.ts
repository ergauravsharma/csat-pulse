/**
 * The coaching email an agent gets when QA approves the review of their DSAT.
 * Pure functions: data in, {subject, text, html} out. Easy to test, no I/O.
 *
 * Two versions of every message:
 *   text  for mail apps that don't show HTML (and for search / previews)
 *   html  simple, inline styles only (mail apps ignore <style> blocks and CSS files)
 *
 * SECURITY: the customer's comment and the manager's notes are text typed by
 * people. Every one of them goes through escapeHtml() before it touches the
 * HTML, so a comment like "<script>..." or "<a href=...>" shows up as text
 * instead of becoming part of the email.
 */
import type { Lang } from "./lang.js";

export interface CoachingEmailData {
  agentName: string;
  managerName: string | null;
  caseId: string;
  respondedAt: Date;
  product: string;
  channel: "chat" | "phone" | "email";
  csat: number; // 1-5
  comment: string | null;
  categoryPath: string[]; // labels in the email's language, driver first
  controllable: boolean | null;
  rootCause: string;
  coachingNote: string;
  approvedBy: string | null;
  /** Coaching notes from OTHER approved DSATs in the same category (no names) */
  otherFixes: string[];
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

/** Replace the 5 characters that mean something in HTML with their safe codes */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;") // first, or we'd double-escape the others
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escape, then keep the writer's line breaks */
const paragraph = (value: string) => escapeHtml(value).replace(/\r?\n/g, "<br>");

// Every word the email uses, in both languages. Adding a language = adding one block.
const WORDS = {
  en: {
    subject: (caseId: string, category: string) => `Coaching for case ${caseId}: ${category}`,
    hello: (name: string) => `Hi ${name},`,
    intro: (d: CoachingEmailData, channel: string) =>
      `A customer rated case ${d.caseId} (${d.product}, ${channel}, ${day(d.respondedAt)}) ${d.csat} out of 5. ` +
      `Your manager looked into it and QA approved the review. Here is what happened and how to avoid it next time.`,
    channel: { chat: "chat", phone: "phone", email: "email" },
    customerSaid: "What the customer said",
    noComment: "(no comment)",
    category: "Category",
    whatWentWrong: "What went wrong",
    howToAvoid: "How to avoid it next time",
    inYourControl: "Within your control",
    yes: "Yes",
    no: "No, this was outside your control",
    others: "How others fixed the same issue",
    approvedBy: (name: string) => `Reviewed by ${name}.`,
    footer: (manager: string | null) =>
      manager ? `Questions? Reply to this email. Your manager, ${manager}, is copied.` : "Questions? Reply to this email.",
  },
  ja: {
    subject: (caseId: string, category: string) => `ケース ${caseId} のフィードバック：${category}`,
    hello: (name: string) => `${name} さん`,
    intro: (d: CoachingEmailData, channel: string) =>
      `ケース ${d.caseId}（${d.product}、${channel}、${day(d.respondedAt)}）で、お客様から 5 段階中 ${d.csat} の評価がありました。` +
      `マネージャーが内容を確認し、QA が承認しました。原因と今後の対策は以下のとおりです。`,
    channel: { chat: "チャット", phone: "電話", email: "メール" },
    customerSaid: "お客様のコメント",
    noComment: "（コメントなし）",
    category: "カテゴリー",
    whatWentWrong: "原因",
    howToAvoid: "今後の対策",
    inYourControl: "ご自身で防げた内容か",
    yes: "はい",
    no: "いいえ（ご自身では防げない内容でした）",
    others: "同じ問題への他チームの対策",
    approvedBy: (name: string) => `確認者：${name}`,
    footer: (manager: string | null) =>
      manager ? `ご質問はこのメールに返信してください（マネージャーの ${manager} さんに CC しています）。` : "ご質問はこのメールに返信してください。",
  },
} as const;

const day = (d: Date) => d.toISOString().slice(0, 10);

export function renderCoachingEmail(d: CoachingEmailData, lang: Lang): RenderedEmail {
  const w = WORDS[lang];
  const category = d.categoryPath.join(" > ");
  const channel = w.channel[d.channel];
  const control = d.controllable === null ? null : d.controllable ? w.yes : w.no;

  // ---- Plain text ----
  const lines = [
    w.hello(d.agentName),
    "",
    w.intro(d, channel),
    "",
    `${w.customerSaid}:`,
    d.comment ? `"${d.comment}"` : w.noComment,
    "",
    `${w.category}: ${category}`,
    ...(control ? [`${w.inYourControl}: ${control}`] : []),
    "",
    `${w.whatWentWrong}:`,
    d.rootCause,
    "",
    `${w.howToAvoid}:`,
    d.coachingNote,
  ];
  if (d.otherFixes.length) {
    lines.push("", `${w.others}:`, ...d.otherFixes.map((f) => `- ${f}`));
  }
  lines.push("", ...(d.approvedBy ? [w.approvedBy(d.approvedBy)] : []), w.footer(d.managerName), "", "CSAT Pulse");
  const text = lines.join("\n");

  // ---- HTML (inline styles; everything typed by a person is escaped) ----
  const h2 = (t: string) => `<h2 style="font-size:15px;margin:20px 0 6px;color:#1f2933">${escapeHtml(t)}</h2>`;
  const p = (html: string, style = "") => `<p style="margin:0 0 10px;line-height:1.5;${style}">${html}</p>`;
  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f2933;max-width:600px">`,
    p(escapeHtml(w.hello(d.agentName))),
    p(escapeHtml(w.intro(d, channel))),
    h2(w.customerSaid),
    p(d.comment ? `&ldquo;${paragraph(d.comment)}&rdquo;` : escapeHtml(w.noComment), "padding:8px 12px;border-left:3px solid #cbd2d9;background:#f5f7fa"),
    p(`<strong>${escapeHtml(w.category)}:</strong> ${escapeHtml(category)}`),
    control ? p(`<strong>${escapeHtml(w.inYourControl)}:</strong> ${escapeHtml(control)}`) : "",
    h2(w.whatWentWrong),
    p(paragraph(d.rootCause)),
    h2(w.howToAvoid),
    p(paragraph(d.coachingNote)),
    d.otherFixes.length
      ? h2(w.others) + `<ul style="margin:0 0 10px;padding-left:20px;line-height:1.5">${d.otherFixes.map((f) => `<li>${paragraph(f)}</li>`).join("")}</ul>`
      : "",
    d.approvedBy ? p(escapeHtml(w.approvedBy(d.approvedBy)), "color:#52606d") : "",
    p(escapeHtml(w.footer(d.managerName)), "color:#52606d"),
    `<p style="margin:16px 0 0;color:#9aa5b1;font-size:12px">CSAT Pulse</p>`,
    `</div>`,
  ].join("\n");

  return { subject: w.subject(d.caseId, category), text, html };
}
