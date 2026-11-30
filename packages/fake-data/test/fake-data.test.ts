/**
 * Tests for the fake data generator: is it repeatable, valid, and does it
 * contain the patterns we built in on purpose?
 */
import { describe, expect, it } from "vitest";
import { isDsat, VendorRosterSchema, VendorSurveySchema } from "@csat-pulse/shared";
import { createRng, csvEscape, generateDataset, summarize, surveysToCsv } from "../src/index.js";

// A fixed end date so every test run sees identical data
const END = new Date("2026-12-01T00:00:00Z");
const dataset = generateDataset({ seed: 42, surveys: 5000, months: 6, end: END });
const surveys = dataset.history.map((g) => g.survey);

describe("seeded random numbers", () => {
  it("gives the same sequence for the same seed", () => {
    const a = createRng(7);
    const b = createRng(7);
    const seqA = Array.from({ length: 5 }, () => a.next());
    const seqB = Array.from({ length: 5 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it("int() stays inside its range, both ends included", () => {
    const rng = createRng(1);
    const seen = new Set(Array.from({ length: 2000 }, () => rng.int(1, 3)));
    expect([...seen].sort()).toEqual([1, 2, 3]);
  });

  it("weighted() picks heavier options more often", () => {
    const rng = createRng(3);
    let heavy = 0;
    for (let i = 0; i < 10_000; i++) if (rng.weighted([["heavy", 3], ["light", 1]] as const) === "heavy") heavy++;
    expect(heavy / 10_000).toBeGreaterThan(0.72); // expected 0.75
    expect(heavy / 10_000).toBeLessThan(0.78);
  });
});

describe("generateDataset", () => {
  it("is repeatable: same seed and end date = identical data", () => {
    const again = generateDataset({ seed: 42, surveys: 5000, months: 6, end: END });
    expect(again.history).toEqual(dataset.history);
    expect(again.roster).toEqual(dataset.roster);
  });

  it("changes with a different seed", () => {
    const other = generateDataset({ seed: 43, surveys: 50, months: 6, end: END });
    expect(other.history.map((g) => g.survey.scores)).not.toEqual(dataset.history.slice(0, 50).map((g) => g.survey.scores));
  });

  it("builds 5 sites, 10 managers and 60 agents in the vendor roster format", () => {
    expect(VendorRosterSchema.safeParse(dataset.roster).success).toBe(true);
    expect(dataset.roster.sites).toHaveLength(5);
    expect(dataset.roster.managers).toHaveLength(10);
    expect(dataset.roster.agents).toHaveLength(60);
    // Every agent's manager works at the same site
    const managerSite = new Map(dataset.roster.managers.map((m) => [m.manager_id, m.site_code]));
    for (const agent of dataset.roster.agents) expect(managerSite.get(agent.manager_id)).toBe(agent.site_code);
  });

  it("makes surveys that match the vendor schema, with known agents", () => {
    const agentIds = new Set(dataset.roster.agents.map((a) => a.agent_id));
    for (const s of surveys) {
      expect(VendorSurveySchema.safeParse(s).success).toBe(true);
      expect(agentIds.has(s.agent_id)).toBe(true);
    }
  });

  it("keeps surveys inside the time window, oldest first, with unique survey IDs", () => {
    const times = surveys.map((s) => Date.parse(s.responded_at));
    expect(Math.min(...times)).toBeGreaterThanOrEqual(dataset.start.getTime());
    expect(Math.max(...times)).toBeLessThan(END.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(surveys.map((s) => s.survey_id)).size).toBe(surveys.length);
  });

  it("uses Japanese for the Tokyo site and English elsewhere", () => {
    for (const s of surveys) expect(s.language).toBe(s.agent_id.startsWith("A-TYO") ? "ja" : "en");
  });
});

describe("built-in patterns", () => {
  it("has a realistic DSAT rate (roughly 10-20%)", () => {
    const { dsatRate } = summarize(dataset.history);
    expect(dsatRate).toBeGreaterThan(0.1);
    expect(dsatRate).toBeLessThan(0.2);
  });

  it("gives a hidden driver to every DSAT, and only to DSATs", () => {
    for (const g of dataset.history) {
      expect(g.truth.driver !== null).toBe(isDsat(g.survey.scores.csat));
    }
  });

  it("has a CloudVault outage: far more DSATs during it than outside it", () => {
    const { product, start, end } = dataset.factory.incident;
    const cloud = dataset.history.filter((g) => g.survey.product === product);
    const during = cloud.filter((g) => new Date(g.survey.responded_at) >= start && new Date(g.survey.responded_at) < end);
    const outside = cloud.filter((g) => !during.includes(g));
    const rate = (list: typeof cloud) => list.filter((g) => g.truth.driver).length / list.length;

    expect(during.length).toBeGreaterThan(20);
    expect(rate(during)).toBeGreaterThan(rate(outside) * 2.5);
  });

  it("includes some resubmissions: same case, same agent, new survey ID", () => {
    const resubmissions = dataset.history.filter((g) => g.truth.resubmission);
    expect(resubmissions.length).toBeGreaterThan(5);

    for (const r of resubmissions) {
      const original = surveys.find((s) => s.case_id === r.survey.case_id && s.survey_id < r.survey.survey_id);
      expect(original).toBeDefined();
      expect(original!.agent_id).toBe(r.survey.agent_id);
    }
  });
});

describe("CSV export", () => {
  it("escapes commas, quotes and line breaks", () => {
    expect(csvEscape("plain")).toBe("plain");
    expect(csvEscape("a, b")).toBe('"a, b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape("line\nbreak")).toBe('"line\nbreak"');
    expect(csvEscape(null)).toBe("");
    expect(csvEscape(true)).toBe("true");
  });

  it("writes a header plus one line per survey", () => {
    const csv = surveysToCsv(surveys.slice(0, 10));
    const lines = csv.replace("﻿", "").trim().split("\r\n");
    expect(lines[0]).toBe("survey_id,case_id,responded_at,channel,product,language,agent_id,csat,ces,fcr,comment");
    expect(lines).toHaveLength(11);
  });
});
