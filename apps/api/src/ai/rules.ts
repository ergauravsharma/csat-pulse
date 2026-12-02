/**
 * The non-AI category suggestion: keyword rules, in English and Japanese.
 *
 * Why have it at all when there's Gemini?
 *   - It's instant and free, so EVERY DSAT gets a suggestion, not just the
 *     ones someone spends an AI call on (the free Gemini tier is ~20 calls a day).
 *   - It's the fallback when Gemini is off, over budget, slow or down.
 *   - It's the BASELINE the AI has to beat in the evaluation (eval.ts). An AI
 *     feature that can't beat a keyword list isn't worth its cost.
 *
 * How it scores: every pattern that matches adds 1 point to its category and
 * to that category's driver. The driver with the most points wins; within it,
 * the reason with the most points (or the driver itself if no reason matched).
 *
 * Honest caveat: I wrote these patterns knowing roughly what the fake comments
 * look like, so the rules score well on fake data. Real comments are messier,
 * which is exactly why the evaluation measures both sources on the same set.
 */
import { DSAT_DRIVERS, type Confidence, type DsatDriver } from "@csat-pulse/shared";

/** Bump when the rules change, so stored suggestions say which rules made them */
export const RULES_VERSION = "rules-v1";

interface Rule {
  driver: DsatDriver;
  /** A level-2 category code, or null for "the driver in general" */
  reason: string | null;
  patterns: RegExp[];
}

// \b = word boundary. Japanese has no spaces, so Japanese patterns are plain substrings.
const RULES: Rule[] = [
  // --- Product issue ---
  { driver: "product_issue", reason: "bug", patterns: [/\bbug/i, /\bbroken\b/i, /won'?t open/i, /doesn'?t work|not working/i, /\bpatch\b/i, /\berror\b/i, /不具合/, /エラー/] },
  { driver: "product_issue", reason: "outage", patterns: [/\boutage/i, /\bis down\b|\bwas down\b/i, /couldn'?t access|can'?t access/i, /障害/] },
  { driver: "product_issue", reason: "missing_feature", patterns: [/\bfeature\b/i, /doesn'?t support/i, /機能/] },
  { driver: "product_issue", reason: null, patterns: [/\bcrash/i, /\bfreez/i, /\bsync/i, /losing (my )?work|lost (my )?(work|data|files)/i, /落ち/, /強制終了/, /同期/] },
  // --- Policy ---
  { driver: "policy", reason: "refund_denied", patterns: [/(can'?t|cannot|won'?t|couldn'?t|no) (get a |give me a )?refund/i, /refund (window|period)/i, /past the window/i, /返金でき/] },
  { driver: "policy", reason: "cancellation_terms", patterns: [/(termination|cancell?ation) fee/i, /解約(の)?条件/, /解約金/] },
  { driver: "policy", reason: "plan_rules", patterns: [/\bdowngrade|\bupgrade/i, /change (my )?plan|plan change/i, /mid-term/i, /プラン変更/] },
  { driver: "policy", reason: null, patterns: [/\bpolicy\b/i, /\brules\b/i, /\bunfair\b/i, /ポリシー/, /規約/, /納得でき/] },
  // --- Wait time ---
  { driver: "wait_time", reason: "long_queue", patterns: [/\bon hold\b/i, /\bqueue\b/i, /\bwaited\b/i, /picked up|pick up/i, /つながる/, /待ちました/] },
  { driver: "wait_time", reason: "slow_reply", patterns: [/\breply\b|\brespon(d|se)/i, /\bdays to\b/i, /too slow/i, /返信/] },
  { driver: "wait_time", reason: "dropped_contact", patterns: [/\bdropped\b|\bdisconnected\b|cut off/i, /切断|切れ/] },
  // --- Agent knowledge ---
  { driver: "agent_knowledge", reason: "wrong_answer", patterns: [/\bwrong\b(?! team)/i, /didn'?t work/i, /different answer/i, /\bincorrect\b/i, /間違/] },
  { driver: "agent_knowledge", reason: "incomplete_troubleshooting", patterns: [/\breinstall/i, /\bguess\b/i, /didn'?t (seem to )?know|no idea/i, /explain my own issue/i, /曖昧/, /何度もされ/] },
  { driver: "agent_knowledge", reason: "no_follow_up", patterns: [/follow[- ]?up/i, /never (called|got back)|got back to me/i, /連絡がな/] },
  // --- Agent soft skills ---
  { driver: "agent_soft_skills", reason: "rude", patterns: [/\brude\b/i, /\bdismissive\b/i, /\battitude\b/i, /condescending/i, /冷た/, /失礼/] },
  { driver: "agent_soft_skills", reason: "rushed", patterns: [/\brushed\b|\bhurried\b/i, /ticket number/i, /急かさ/] },
  { driver: "agent_soft_skills", reason: "not_listening", patterns: [/didn'?t listen|not listening/i, /\binterrupt/i, /聞いてもらえ/] },
  // --- Transfer ---
  { driver: "transfer", reason: "multiple_transfers", patterns: [/\btransferr?(ed)?\b/i, /\bbounced\b/i, /passed around/i, /repeat everything/i, /転送/, /回され/] },
  { driver: "transfer", reason: "wrong_team", patterns: [/(another|other|wrong) (team|department)/i, /nobody owned/i, /部署/] },
  // --- Billing ---
  { driver: "billing", reason: "double_charge", patterns: [/charged twice|double charge/i, /二重/] },
  { driver: "billing", reason: "wrong_amount", patterns: [/\binvoice\b/i, /wrong amount|overcharg/i, /price (went up|increase)/i, /請求額/] },
  { driver: "billing", reason: "charged_after_cancel", patterns: [/charged after/i, /after I cancell?ed/i, /解約後/] },
  { driver: "billing", reason: null, patterns: [/\bcharged?\b/i, /\bbill(ed|ing)?\b/i, /請求/] },
];

export interface RulesResult {
  driver: DsatDriver;
  /** Most specific code found: a level-2 reason, or the driver's own code */
  code: string;
  confidence: Confidence;
  /** Which words matched, for the "why?" shown to the manager */
  matched: string[];
}

/** Classify one comment. null = nothing matched (or no comment). */
export function classifyWithRules(comment: string | null | undefined): RulesResult | null {
  if (!comment?.trim()) return null;

  const driverScore = new Map<DsatDriver, number>();
  const reasonScore = new Map<string, number>();
  const matched = new Map<DsatDriver, string[]>();

  for (const rule of RULES) {
    for (const pattern of rule.patterns) {
      const m = pattern.exec(comment);
      if (!m) continue;
      driverScore.set(rule.driver, (driverScore.get(rule.driver) ?? 0) + 1);
      if (rule.reason) reasonScore.set(rule.reason, (reasonScore.get(rule.reason) ?? 0) + 1);
      matched.set(rule.driver, [...(matched.get(rule.driver) ?? []), m[0]]);
    }
  }
  if (driverScore.size === 0) return null;

  // Highest score wins; ties go to the driver listed first in DSAT_DRIVERS (stable, explainable)
  const ranked = [...driverScore.entries()].sort((a, b) => b[1] - a[1] || DSAT_DRIVERS.indexOf(a[0]) - DSAT_DRIVERS.indexOf(b[0]));
  const [driver, score] = ranked[0]!;
  const runnerUp = ranked[1]?.[1] ?? 0;

  // Best reason within the winning driver
  const reasons = RULES.filter((r) => r.driver === driver && r.reason && reasonScore.has(r.reason));
  const bestReason = reasons.sort((a, b) => reasonScore.get(b.reason!)! - reasonScore.get(a.reason!)!)[0]?.reason ?? null;

  const confidence: Confidence = score === runnerUp ? "low" : score >= 2 && score - runnerUp >= 1 ? "high" : "medium";
  return { driver, code: bestReason ?? driver, confidence, matched: [...new Set(matched.get(driver))] };
}
