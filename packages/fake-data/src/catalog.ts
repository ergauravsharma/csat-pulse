/**
 * Everything the generator picks from. All names here are invented:
 * no real companies, products or people (rule from the rebuild plan).
 */
import type { DsatDriver } from "@csat-pulse/shared";

// ---------------------------------------------------------------------------
// Sites: fictional BPO partner sites. dsatFactor makes some sites a bit
// better or worse than others, so dashboards have something to compare.
// ---------------------------------------------------------------------------

export interface SiteSpec {
  code: string;
  name: string;
  city: string;
  timezone: string;
  language: "en" | "ja";
  emailDomain: string; // .example domains are reserved and never real
  dsatFactor: number; // 1.0 = average, 1.2 = 20% more DSATs
}

export const SITES: readonly SiteSpec[] = [
  { code: "MNL", name: "Northgate Support", city: "Manila", timezone: "Asia/Manila", language: "en", emailDomain: "northgate.example", dsatFactor: 1.0 },
  { code: "KRK", name: "Bluepeak CX", city: "Kraków", timezone: "Europe/Warsaw", language: "en", emailDomain: "bluepeak.example", dsatFactor: 0.85 },
  { code: "LIS", name: "Helio Contact", city: "Lisbon", timezone: "Europe/Lisbon", language: "en", emailDomain: "helio.example", dsatFactor: 1.1 },
  { code: "TYO", name: "Sakura Care", city: "Tokyo", timezone: "Asia/Tokyo", language: "ja", emailDomain: "sakura.example", dsatFactor: 0.9 },
  { code: "PNQ", name: "Meridian Services", city: "Pune", timezone: "Asia/Kolkata", language: "en", emailDomain: "meridian.example", dsatFactor: 1.2 },
];

// ---------------------------------------------------------------------------
// People names (first + last are combined at random)
// ---------------------------------------------------------------------------

export const FIRST_NAMES = [
  "Aarav", "Maya", "Liam", "Sofia", "Noah", "Ana", "Mateo", "Zara", "Ethan", "Priya",
  "Lucas", "Isla", "Arjun", "Elena", "Omar", "Chloe", "Rafael", "Nina", "Kabir", "Julia",
  "Marco", "Leah", "Daniel", "Ines", "Tomasz", "Aisha", "Joao", "Kasia", "Rohan", "Grace",
  "Miguel", "Hana", "Pedro", "Lara", "Vikram", "Ella", "Andrei", "Mira", "Samuel", "Tara",
] as const;

export const LAST_NAMES = [
  "Santos", "Kowalski", "Ferreira", "Reyes", "Sharma", "Nowak", "Costa", "Mendoza", "Patel", "Silva",
  "Garcia", "Wojcik", "Almeida", "Cruz", "Iyer", "Lewandowski", "Pereira", "Bautista", "Rao", "Martins",
  "Torres", "Zielinska", "Oliveira", "Ramos", "Kulkarni", "Dabrowski", "Sousa", "Villanueva", "Nair", "Lopes",
] as const;

// The Tokyo site uses Japanese names (family name first is common in Japan,
// but we keep "First Last" everywhere so the UI is consistent)
export const JA_FIRST_NAMES = [
  "Haruto", "Yui", "Sota", "Aoi", "Ren", "Hina", "Yuto", "Mei", "Riku", "Sakura", "Kaito", "Yuna",
] as const;
export const JA_LAST_NAMES = [
  "Sato", "Suzuki", "Takahashi", "Tanaka", "Watanabe", "Ito", "Yamamoto", "Nakamura", "Kobayashi", "Kato",
] as const;

// ---------------------------------------------------------------------------
// Products and channels (weights = how common each one is)
// ---------------------------------------------------------------------------

export const PRODUCTS = [
  ["Pixelcraft Studio", 4], // design app: the biggest product
  ["DocFlow", 3], // documents and e-signatures
  ["CloudVault", 2], // cloud storage: has an outage in the data (see surveys.ts)
  ["Account & Billing", 2], // subscriptions, payments, refunds
] as const;

export const CHANNEL_WEIGHTS = [
  ["chat", 5],
  ["phone", 3],
  ["email", 2],
] as const;

// ---------------------------------------------------------------------------
// Customer comments. {product}, {agent}, {minutes}, {days} and {count} are
// filled in by the generator. Each DSAT driver has its own templates, so a
// comment really does match its (hidden) root cause: that's what lets us
// test the AI category suggestion in M7.
// ---------------------------------------------------------------------------

type Templates = Record<"en" | "ja", readonly string[]>;

export const DSAT_COMMENTS: Record<DsatDriver, Templates> = {
  product_issue: {
    en: [
      "{product} keeps crashing when I save. The agent said it's a known bug but there's no fix date.",
      "The {product} sync has been broken for {days} days and I'm losing work.",
      "{product} still won't open my files after the update. Support couldn't do anything.",
      "Feature I pay for in {product} simply doesn't work, and I was told to wait for a patch.",
      "Outage again. I couldn't access anything in {product} for most of the day.",
    ],
    ja: [
      "{product}の不具合がまだ直っていません。",
      "{product}が何度も落ちて仕事になりません。",
      "障害のせいで一日中ファイルを開けませんでした。",
    ],
  },
  policy: {
    en: [
      "I was told I can't get a refund because I'm {days} days past the window. Unfair.",
      "Cancelling my plan costs an early termination fee nobody mentioned when I signed up.",
      "The agent just kept repeating the policy instead of helping me.",
      "Why can't I downgrade my plan mid-term? The rules make no sense.",
    ],
    ja: [
      "返金できないと言われ、納得できません。",
      "解約の条件が分かりにくすぎます。",
    ],
  },
  wait_time: {
    en: [
      "Waited {minutes} minutes before anyone picked up.",
      "It took {days} days to get a reply to my email. Way too slow.",
      "I was on hold for {minutes} minutes and then the call dropped.",
      "Chat queue was {minutes} minutes long. That's not support.",
    ],
    ja: [
      "つながるまで{minutes}分以上待ちました。",
      "返信が遅すぎます。{days}日も待ちました。",
    ],
  },
  agent_knowledge: {
    en: [
      "{agent} gave me steps that didn't work and the problem is still there.",
      "The agent didn't seem to know {product} at all. I had to explain my own issue twice.",
      "Got a different answer from every reply. Nobody actually knew how to fix it.",
      "I was told to reinstall {product}, which did nothing. Clearly a guess.",
    ],
    ja: [
      "担当者の説明が間違っていて、問題が解決しませんでした。",
      "同じ質問を何度もされ、答えも曖昧でした。",
    ],
  },
  agent_soft_skills: {
    en: [
      "{agent} was rude and kept interrupting me.",
      "Felt rushed the whole time, like I was a ticket number.",
      "The agent didn't listen to what I actually asked.",
      "Very dismissive attitude. I won't contact support again.",
    ],
    ja: [
      "担当者の対応が冷たく、話を聞いてもらえませんでした。",
      "急かされているように感じました。",
    ],
  },
  transfer: {
    en: [
      "I was transferred {count} times and had to repeat everything each time.",
      "Bounced between billing and technical support. Nobody owned my issue.",
      "Every new agent said it was another team's problem.",
    ],
    ja: [
      "何度も別の部署に回されました。",
      "{count}回も転送され、毎回最初から説明しました。",
    ],
  },
  billing: {
    en: [
      "I've been charged twice this month and it's still not refunded.",
      "My invoice doesn't match the plan I bought.",
      "Charged after I cancelled. The agent couldn't reverse it.",
      "Price went up without any notice.",
    ],
    ja: [
      "二重に請求されています。",
      "請求額が契約内容と違います。",
    ],
  },
};

/** CSAT 3: not a DSAT, but not great either */
export const NEUTRAL_COMMENTS: Templates = {
  en: [
    "Fixed in the end, but it took longer than it should have.",
    "Okay experience. The agent was polite but I had to follow up.",
    "Partly solved. Good enough for now.",
    "Got there eventually.",
  ],
  ja: [
    "解決はしましたが、少し時間がかかりました。",
    "まあまあの対応でした。",
  ],
};

/** CSAT 4–5 */
export const POSITIVE_COMMENTS: Templates = {
  en: [
    "{agent} was fantastic. Fixed in minutes, thank you!",
    "Quick and friendly help with {product}.",
    "Clear explanation and the issue is gone. Great service.",
    "{agent} went the extra mile and followed up the next day.",
    "Exactly what I needed. Thanks!",
    "Very patient agent, explained everything step by step.",
  ],
  ja: [
    "{agent}さんがとても丁寧に対応してくれました。ありがとうございました。",
    "すぐに解決してとても助かりました。",
    "分かりやすい説明でした。",
  ],
};

/** Optional extra words on English DSAT comments, for more variety */
export const DSAT_CLOSERS = ["", "", "", " Very disappointed.", " Please fix this.", " Not happy."] as const;
