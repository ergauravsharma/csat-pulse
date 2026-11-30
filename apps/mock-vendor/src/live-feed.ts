/**
 * Simulates customers submitting surveys "live".
 *
 * Surveys are scheduled from a fixed starting point (the anchor): one every
 * ~N seconds, with some randomness. advanceTo(now) creates every survey
 * whose scheduled time has passed.
 *
 * Because the schedule comes from a seeded generator and a fixed anchor,
 * restarting the vendor at 3 PM re-creates exactly the same surveys as an
 * uninterrupted run would have by 3 PM (same IDs, scores and times). So
 * restarting it never confuses the ingestion job.
 */
import { createRng, type Rng, type SurveyFactory } from "@csat-pulse/fake-data";
import type { ResponseStore } from "./store.js";

export class LiveFeed {
  private readonly gaps: Rng;
  private nextAt: number; // ms timestamp of the next scheduled survey

  constructor(
    private readonly factory: SurveyFactory,
    private readonly store: ResponseStore,
    anchor: Date,
    private readonly everySeconds: number,
    seed: number,
  ) {
    // Separate random sequence just for the gaps between surveys
    this.gaps = createRng(seed + 1);
    this.nextAt = anchor.getTime() + this.gapMs();
  }

  /** Time until the next survey: between 0.5x and 1.5x the average gap. */
  private gapMs(): number {
    return Math.round(this.everySeconds * 1000 * (0.5 + this.gaps.next()));
  }

  /** Create every survey scheduled at or before `now`. Returns how many were added. */
  advanceTo(now: Date): number {
    if (this.everySeconds <= 0) return 0; // live feed turned off
    let added = 0;
    while (this.nextAt <= now.getTime()) {
      this.store.add(this.factory.make(new Date(this.nextAt)).survey);
      this.nextAt += this.gapMs();
      added += 1;
    }
    return added;
  }
}
