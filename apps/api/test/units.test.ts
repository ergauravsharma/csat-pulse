/**
 * Small, fast tests of the pure parts: mapping, de-duping a batch,
 * CSV parsing, and the vendor client's retry rules (with a fake network).
 */
import { describe, expect, it } from "vitest";
import { generateDataset, surveysToCsv } from "@csat-pulse/fake-data";
import type { VendorSurvey } from "@csat-pulse/shared";
import { CsvFormatError, parseSurveyCsv } from "../src/ingestion/csv.js";
import { latestPerCase, toResponseRow, type AgentLookup } from "../src/ingestion/mapping.js";
import { VendorClient, VendorError } from "../src/ingestion/vendor-client.js";

const survey = (over: Partial<VendorSurvey> = {}): VendorSurvey => ({
  survey_id: "S-0000001",
  case_id: "C-1",
  responded_at: "2026-11-01T10:00:00.000Z",
  channel: "chat",
  product: "DocFlow",
  language: "en",
  agent_id: "A-MNL-001",
  scores: { csat: 2, ces: 2, fcr: false },
  comment: "Slow",
  ...over,
});
const agents: AgentLookup = new Map([["A-MNL-001", { siteCode: "MNL", managerId: "M-MNL-1" }]]);

describe("mapping", () => {
  it("maps a vendor survey to our row, with site and manager from the roster", () => {
    const row = toResponseRow(survey(), agents, "api");
    expect(row).toMatchObject({ caseId: "C-1", siteCode: "MNL", managerId: "M-MNL-1", csat: 2, isDsat: true, source: "api" });
    expect(row.respondedAt).toEqual(new Date("2026-11-01T10:00:00.000Z"));
  });

  it("keeps surveys for agents the roster doesn't know yet, with no site/manager", () => {
    const row = toResponseRow(survey({ agent_id: "A-NEW-999" }), agents, "api");
    expect(row.siteCode).toBeNull();
    expect(row.managerId).toBeNull();
  });

  it("keeps only the newest survey per case in a batch, and counts the submissions", () => {
    const rows = [
      survey({ survey_id: "S-1", responded_at: "2026-11-01T10:00:00.000Z", scores: { csat: 1, ces: 1, fcr: false } }),
      survey({ survey_id: "S-2", responded_at: "2026-11-01T12:00:00.000Z", scores: { csat: 5, ces: 7, fcr: true } }),
      survey({ survey_id: "S-1" }), // the first survey again (overlap): not a new submission
      survey({ case_id: "C-2", survey_id: "S-3" }),
    ].map((s) => toResponseRow(s, agents, "api"));

    const result = latestPerCase(rows);
    expect(result).toHaveLength(2);
    const c1 = result.find((r) => r.caseId === "C-1")!;
    expect(c1.surveyId).toBe("S-2");
    expect(c1.csat).toBe(5);
    expect(c1.submissions).toBe(2);
  });
});

describe("CSV parsing", () => {
  const generated = generateDataset({ seed: 5, surveys: 200, end: new Date("2026-12-01T00:00:00Z") }).history.map((g) => g.survey);

  it("reads the generator's CSV back into identical surveys (BOM, quotes, Japanese)", () => {
    const parsed = parseSurveyCsv(surveysToCsv(generated));
    expect(parsed.errors).toEqual([]);
    expect(parsed.surveys).toEqual(generated);
  });

  it("reports bad rows with their line number and keeps the good ones", () => {
    const csv = surveysToCsv(generated.slice(0, 3)).replace(",chat,", ",carrier-pigeon,");
    const parsed = parseSurveyCsv(csv);
    const badLine = parsed.errors[0]!;
    expect(parsed.surveys.length + parsed.errors.length).toBe(3);
    expect(badLine.line).toBeGreaterThan(1);
    expect(badLine.reason).toMatch(/channel/);
  });

  it("rejects a file with missing columns", () => {
    expect(() => parseSurveyCsv("survey_id,case_id\nS-1,C-1\n")).toThrow(CsvFormatError);
  });
});

describe("VendorClient retries", () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const page = { data: [survey()], next_cursor: null };

  function client(responses: (() => Response | Promise<Response>)[], waits: number[] = []) {
    let call = 0;
    return new VendorClient({
      baseUrl: "http://vendor.test",
      apiKey: "k".repeat(10),
      fetchImpl: async () => responses[Math.min(call++, responses.length - 1)]!(),
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
  }

  it("retries a 503 and succeeds, waiting as long as Retry-After says", async () => {
    const waits: number[] = [];
    const c = client([() => new Response("busy", { status: 503, headers: { "retry-after": "2" } }), () => ok(page)], waits);
    const result = await c.getResponses({});
    expect(result.surveys).toHaveLength(1);
    expect(c.retries).toBe(1);
    expect(waits).toEqual([2000]);
  });

  it("retries network errors with growing waits, then gives up after 4 attempts", async () => {
    const waits: number[] = [];
    const c = client([() => Promise.reject(new TypeError("fetch failed"))], waits);
    await expect(c.getResponses({})).rejects.toThrow(/after 4 attempts/);
    expect(waits).toHaveLength(3);
    expect(waits[1]!).toBeGreaterThan(waits[0]!); // exponential backoff
  });

  it("does not retry a wrong API key", async () => {
    const c = client([() => new Response("no", { status: 401 })]);
    await expect(c.getRoster()).rejects.toThrow(VendorError);
    expect(c.retries).toBe(0);
  });

  it("rejects bad rows one by one instead of failing the whole page", async () => {
    const bad = { ...survey(), scores: { csat: 9, ces: 1, fcr: true } };
    const c = client([() => ok({ data: [survey(), bad], next_cursor: null })]);
    const result = await c.getResponses({});
    expect(result.surveys).toHaveLength(1);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]!.reason).toMatch(/csat/);
  });
});
