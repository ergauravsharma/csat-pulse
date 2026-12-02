/**
 * The golden set for the suggestion evaluation: DSAT comments whose TRUE
 * driver we know, because the fake-data generator (M1) wrote down the hidden
 * root cause of every survey (`truth.driver`). Same idea as the ai-journey
 * Week 6 golden set, but generated, so it's reproducible from a seed.
 *
 * Two parts, scored separately:
 *
 *   "generated"  5 per driver x 7 = 35 comments from the fake-data generator.
 *                They come from templates, so keyword rules learn them easily
 *                (the rules score 35/35). Good for catching regressions, but too
 *                easy to show whether an AI is worth paying for.
 *   "realistic"  21 comments I wrote and labelled by hand, 3 per driver, the way
 *                real customers write: no obvious keywords, indirect wording,
 *                English and Japanese. This is where the AI has to earn its place.
 *
 * Built the same way every time (fixed seed, fixed order), so scores from
 * different days are comparable.
 */
import { generateDataset } from "@csat-pulse/fake-data";
import { DSAT_DRIVERS, type DsatDriver } from "@csat-pulse/shared";

export type GoldenPart = "generated" | "realistic";

export interface GoldenItem {
  id: number; // 1..56, used to match answers to questions
  part: GoldenPart;
  caseId: string;
  comment: string;
  product: string;
  channel: string;
  language: string;
  agentName: string | null; // to test that names are removed before sending
  trueDriver: DsatDriver;
}

export const GOLDEN_SEED = 7;
const PER_DRIVER = 5;

export function buildGoldenSet(perDriver = PER_DRIVER): GoldenItem[] {
  const dataset = generateDataset({ seed: GOLDEN_SEED, surveys: 4000, months: 6, end: new Date("2026-12-01T00:00:00Z") });
  const names = new Map(dataset.roster.agents.map((a) => [a.agent_id, a.name]));
  const items: GoldenItem[] = [];

  for (const driver of DSAT_DRIVERS) {
    const candidates = dataset.history.filter((g) => g.truth.driver === driver && g.survey.comment);
    // Take Japanese ones first (they're rarer), then English, so both languages are always tested
    const ja = candidates.filter((g) => g.survey.language === "ja").slice(0, 2);
    const en = candidates.filter((g) => g.survey.language === "en").slice(0, perDriver - ja.length);
    for (const g of [...ja, ...en]) {
      items.push({
        id: items.length + 1,
        part: "generated",
        caseId: g.survey.case_id,
        comment: g.survey.comment!,
        product: g.survey.product,
        channel: g.survey.channel,
        language: g.survey.language,
        agentName: names.get(g.survey.agent_id) ?? null,
        trueDriver: driver,
      });
    }
  }
  for (const [driver, comment, language] of REALISTIC) {
    items.push({
      id: items.length + 1,
      part: "realistic",
      caseId: `REAL-${items.length + 1}`,
      comment,
      product: "CloudVault",
      channel: "chat",
      language,
      agentName: null,
      trueDriver: driver,
    });
  }
  return items;
}

/**
 * Hand-written, hand-labelled. Deliberately avoids the words the rules look
 * for ("refund", "hold", "rude", "transferred"...): that's how people often write.
 */
const REALISTIC: [DsatDriver, string, "en" | "ja"][] = [
  ["product_issue", "Every time I hit save the whole window just vanishes and I lose whatever I typed.", "en"],
  ["product_issue", "Half my folders disappeared from the shared drive overnight and nobody can tell me where they went.", "en"],
  ["product_issue", "アップデートしてから画面が真っ白のままで何もできません。", "ja"],
  ["policy", "Apparently 31 days is one day too many to get my money back. Ridiculous.", "en"],
  ["policy", "They want me to pay three more months just to leave. Nobody told me that when I signed.", "en"],
  ["policy", "契約期間中はプランを下げられないと言われました。", "ja"],
  ["wait_time", "Forty minutes of the same song before a human came on the line.", "en"],
  ["wait_time", "Sent my question on Monday, heard back the following Thursday.", "en"],
  ["wait_time", "チャットで30分以上誰も来ませんでした。", "ja"],
  ["agent_knowledge", "The person I spoke to was reading from a script and clearly had never used the product.", "en"],
  ["agent_knowledge", "I was given three different fixes by the same person and none of them changed anything.", "en"],
  ["agent_knowledge", "担当の方は製品のことをあまりご存じないようでした。", "ja"],
  ["agent_soft_skills", "She sighed every time I asked a question, like I was wasting her time.", "en"],
  ["agent_soft_skills", "Being talked down to when I'm already frustrated is not okay.", "en"],
  ["agent_soft_skills", "最後まで上から目線の対応でした。", "ja"],
  ["transfer", "Spoke to four different people today and told my story from the beginning each time.", "en"],
  ["transfer", "Got passed from chat to phone to email and ended up nowhere.", "en"],
  ["transfer", "電話を三回たらい回しにされました。", "ja"],
  ["billing", "My card got hit two times for the same month.", "en"],
  ["billing", "The amount on my statement is almost double what the website says the plan costs.", "en"],
  ["billing", "解約したのに今月も引き落とされていました。", "ja"],
];
