/**
 * Tests for the mock vendor: paging never skips or repeats a survey,
 * the API rules (auth, validation, failures) behave like a real vendor,
 * and the live feed gives the same result however it's advanced.
 */
import { describe, expect, it } from "vitest";
import request from "supertest";
import { VendorResponsesPageSchema, type VendorSurvey } from "@csat-pulse/shared";
import { generateDataset } from "@csat-pulse/fake-data";
import { createVendorApp } from "../src/app.js";
import { loadVendorConfig } from "../src/config.js";
import { LiveFeed } from "../src/live-feed.js";
import { decodeCursor, ResponseStore } from "../src/store.js";

const END = new Date("2026-12-01T00:00:00Z");
const KEY = "test-key-123";
const AUTH = { Authorization: `Bearer ${KEY}` };

function setup(options: { failureRate?: number; random?: () => number } = {}) {
  const dataset = generateDataset({ seed: 42, surveys: 1000, months: 6, end: END });
  const store = new ResponseStore(dataset.history.map((g) => g.survey));
  const app = createVendorApp({
    store,
    roster: dataset.roster,
    factory: dataset.factory,
    apiKey: KEY,
    failureRate: options.failureRate ?? 0,
    random: options.random,
    now: () => new Date("2026-12-01T10:00:00Z"),
  });
  return { dataset, store, app };
}

/** Follow next_cursor until the end; returns every survey received. */
async function fetchAll(app: ReturnType<typeof setup>["app"], query: Record<string, string>) {
  const received: VendorSurvey[] = [];
  let cursor: string | null = null;
  do {
    const res = await request(app).get("/v1/responses").set(AUTH).query(cursor ? { ...query, cursor } : query);
    expect(res.status).toBe(200);
    const page = VendorResponsesPageSchema.parse(res.body);
    received.push(...page.data);
    cursor = page.next_cursor;
  } while (cursor);
  return received;
}

describe("ResponseStore", () => {
  const s = (id: string, t: string) => ({ survey_id: id, responded_at: t }) as VendorSurvey;

  it("keeps rows sorted even when a late survey arrives", () => {
    const store = new ResponseStore([s("S-1", "2026-01-01T10:00:00.000Z"), s("S-3", "2026-01-01T12:00:00.000Z")]);
    store.add(s("S-2", "2026-01-01T11:00:00.000Z")); // arrives late, belongs in the middle
    expect(store.page({ limit: 10 }).data.map((r) => r.survey_id)).toEqual(["S-1", "S-2", "S-3"]);
  });

  it("treats `since` as inclusive", () => {
    const store = new ResponseStore([s("S-1", "2026-01-01T10:00:00.000Z"), s("S-2", "2026-01-01T11:00:00.000Z")]);
    const page = store.page({ since: "2026-01-01T11:00:00.000Z", limit: 10 });
    expect(page.data.map((r) => r.survey_id)).toEqual(["S-2"]);
    expect(page.next).toBeNull();
  });
});

describe("GET /v1/responses", () => {
  it("pages through every survey exactly once, in time order", async () => {
    const { app, store } = setup();
    const all = await fetchAll(app, { limit: "137" }); // odd size on purpose

    expect(all).toHaveLength(store.size);
    expect(new Set(all.map((r) => r.survey_id)).size).toBe(store.size); // no repeats
    const times = all.map((r) => r.responded_at);
    expect(times).toEqual([...times].sort());
  });

  it("returns 100 rows by default and caps the page size at 500", async () => {
    const { app } = setup();
    const res = await request(app).get("/v1/responses").set(AUTH);
    expect(res.body.data).toHaveLength(100);

    const tooBig = await request(app).get("/v1/responses").set(AUTH).query({ limit: "501" });
    expect(tooBig.status).toBe(400);
  });

  it("filters by `since`, accepting time zone offsets", async () => {
    const { app, dataset } = setup();
    // 05:30 in India = 00:00 UTC on 1 Nov
    const recent = await fetchAll(app, { since: "2026-11-01T05:30:00+05:30", limit: "500" });
    const expected = dataset.history.filter((g) => g.survey.responded_at >= "2026-11-01T00:00:00.000Z");

    expect(recent.length).toBe(expected.length);
    expect(recent.length).toBeGreaterThan(0);
  });

  it("rejects a bad `since` and a tampered cursor with 400", async () => {
    const { app } = setup();
    expect((await request(app).get("/v1/responses").set(AUTH).query({ since: "yesterday" })).status).toBe(400);
    expect((await request(app).get("/v1/responses").set(AUTH).query({ cursor: "not-a-cursor" })).status).toBe(400);
  });

  it("hands out cursors that decode to the last row of the page", async () => {
    const { app } = setup();
    const res = await request(app).get("/v1/responses").set(AUTH).query({ limit: "5" });
    const last = res.body.data[4];
    expect(decodeCursor(res.body.next_cursor)).toEqual({ t: last.responded_at, id: last.survey_id });
  });
});

describe("auth, roster and failures", () => {
  it("needs the API key on /v1, but not on /health", async () => {
    const { app } = setup();
    expect((await request(app).get("/health")).status).toBe(200);
    expect((await request(app).get("/v1/roster")).status).toBe(401);
    expect((await request(app).get("/v1/roster").set({ Authorization: "Bearer wrong-key" })).status).toBe(401);
    expect((await request(app).get("/v1/roster").set(AUTH)).status).toBe(200);
  });

  it("serves the roster", async () => {
    const { app } = setup();
    const res = await request(app).get("/v1/roster").set(AUTH);
    expect(res.body.agents).toHaveLength(60);
  });

  it("fails with 503 + Retry-After when the failure simulation triggers", async () => {
    const { app } = setup({ failureRate: 0.5, random: () => 0.1 }); // 0.1 < 0.5 -> fail
    const res = await request(app).get("/v1/responses").set(AUTH);
    expect(res.status).toBe(503);
    expect(res.headers["retry-after"]).toBe("2");
  });

  it("adds surveys 'now' with POST /admin/burst", async () => {
    const { app, store } = setup();
    const before = store.size;
    const res = await request(app).post("/admin/burst").set(AUTH).query({ count: "3" });
    expect(res.status).toBe(201);
    expect(store.size).toBe(before + 3);
  });
});

describe("LiveFeed", () => {
  it("creates the same surveys whether advanced in one jump or many small steps", () => {
    const anchor = new Date("2026-12-01T00:00:00Z");
    const until = new Date("2026-12-01T06:00:00Z");

    // Feed A: one jump to 06:00 (like a restart catching up)
    const a = generateDataset({ seed: 9, surveys: 100, end: anchor });
    const storeA = new ResponseStore();
    new LiveFeed(a.factory, storeA, anchor, 300, 9).advanceTo(until);

    // Feed B: advanced every 7 minutes (like the running timer)
    const b = generateDataset({ seed: 9, surveys: 100, end: anchor });
    const storeB = new ResponseStore();
    const feedB = new LiveFeed(b.factory, storeB, anchor, 300, 9);
    for (let t = anchor.getTime(); t <= until.getTime(); t += 7 * 60 * 1000) feedB.advanceTo(new Date(t));
    feedB.advanceTo(until);

    expect(storeA.size).toBeGreaterThan(40); // ~6 hours / 5 minutes = ~72
    expect(storeB.page({ limit: 1000 }).data).toEqual(storeA.page({ limit: 1000 }).data);
  });

  it("does nothing when turned off (0 seconds)", () => {
    const d = generateDataset({ seed: 1, surveys: 10, end: END });
    const store = new ResponseStore();
    expect(new LiveFeed(d.factory, store, END, 0, 1).advanceTo(new Date("2026-12-02T00:00:00Z"))).toBe(0);
  });
});

describe("config", () => {
  it("defaults history end to today 00:00 UTC", () => {
    const config = loadVendorConfig({}, new Date("2026-11-30T15:45:00Z"));
    expect(config.historyEnd.toISOString()).toBe("2026-11-30T00:00:00.000Z");
    expect(config.VENDOR_PORT).toBe(4010);
  });

  it("refuses the dev API key in production", () => {
    expect(() => loadVendorConfig({ NODE_ENV: "production" })).toThrow(/VENDOR_API_KEY/);
  });
});
