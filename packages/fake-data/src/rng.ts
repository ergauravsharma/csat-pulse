/**
 * A seeded random number generator.
 *
 * Math.random() gives different numbers every run, which makes fake data
 * impossible to test ("why did the DSAT count change?") and demos
 * unrepeatable. A SEEDED generator gives the same sequence for the same
 * seed: seed 42 always produces the exact same 5,000 surveys.
 *
 * The algorithm is mulberry32: tiny, fast, and plenty random for fake data
 * (NOT for passwords or security: use crypto for those).
 */

export interface Rng {
  /** A float in [0, 1), like Math.random() */
  next(): number;
  /** A whole number from min to max, both included */
  int(min: number, max: number): number;
  /** True with probability p (0..1) */
  chance(p: number): boolean;
  /** One random item from a non-empty array */
  pick<T>(items: readonly T[]): T;
  /** One item, where heavier weights are picked more often */
  weighted<T>(options: ReadonlyArray<readonly [item: T, weight: number]>): T;
  /** A normally distributed number (bell curve) around mean */
  normal(mean: number, stdDev: number): number;
}

export function createRng(seed: number): Rng {
  // The whole generator "state" is one 32-bit number that changes each call
  let state = seed >>> 0;

  function next(): number {
    // mulberry32: mix the state with shifts and multiplies, return a 0..1 float
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  return {
    next,

    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },

    chance(p) {
      return next() < p;
    },

    pick(items) {
      if (items.length === 0) throw new Error("pick() needs at least one item");
      return items[Math.floor(next() * items.length)]!;
    },

    weighted(options) {
      // Add up the weights, pick a point on that total, walk until we pass it.
      // e.g. [[a,3],[b,1]] -> total 4: a point in [0,3) is a, [3,4) is b.
      const total = options.reduce((sum, [, weight]) => sum + weight, 0);
      if (options.length === 0 || total <= 0) throw new Error("weighted() needs positive weights");
      let point = next() * total;
      for (const [item, weight] of options) {
        point -= weight;
        if (point < 0) return item;
      }
      return options[options.length - 1]![0]; // only reached through float rounding
    },

    normal(mean, stdDev) {
      // Box–Muller: turns two uniform numbers into one bell-curve number
      const u = 1 - next(); // avoid log(0)
      const v = next();
      return mean + stdDev * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    },
  };
}
