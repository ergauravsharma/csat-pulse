/**
 * Builds the fake organisation: sites -> managers -> agents.
 * Default: 5 sites x 2 managers x 6 agents = 10 managers, 60 agents.
 */
import type { VendorRoster } from "@csat-pulse/shared";
import { FIRST_NAMES, JA_FIRST_NAMES, JA_LAST_NAMES, LAST_NAMES, SITES, type SiteSpec } from "./catalog.js";
import type { Rng } from "./rng.js";

export interface Manager {
  id: string;
  name: string;
  email: string;
  site: SiteSpec;
}

export interface Agent {
  id: string;
  name: string;
  firstName: string;
  email: string;
  site: SiteSpec;
  manager: Manager;
  /**
   * Hidden "how good is this agent" score, roughly -2 (struggling) to +2 (star).
   * It changes how likely their surveys are to be DSATs. The vendor never
   * sends it: it's there so the data has real patterns for dashboards to find.
   */
  skill: number;
}

export interface Org {
  sites: readonly SiteSpec[];
  managers: Manager[];
  agents: Agent[];
}

export interface OrgOptions {
  managersPerSite?: number;
  agentsPerManager?: number;
}

export function buildOrg(rng: Rng, options: OrgOptions = {}): Org {
  const managersPerSite = options.managersPerSite ?? 2;
  const agentsPerManager = options.agentsPerManager ?? 6;

  // Names already used, so nobody gets the same name twice
  const usedNames = new Set<string>();

  function uniqueName(site: SiteSpec): { first: string; full: string } {
    const firsts = site.language === "ja" ? JA_FIRST_NAMES : FIRST_NAMES;
    const lasts = site.language === "ja" ? JA_LAST_NAMES : LAST_NAMES;
    // Try random combinations until we find an unused one
    for (let attempt = 0; attempt < 1000; attempt++) {
      const first = rng.pick(firsts);
      const full = `${first} ${rng.pick(lasts)}`;
      if (!usedNames.has(full)) {
        usedNames.add(full);
        return { first, full };
      }
    }
    throw new Error(`Ran out of unique names for site ${site.code}`);
  }

  // "Maya Santos" + northgate.example -> "maya.santos@northgate.example"
  function emailFor(fullName: string, site: SiteSpec): string {
    return `${fullName.toLowerCase().replace(/\s+/g, ".")}@${site.emailDomain}`;
  }

  const managers: Manager[] = [];
  const agents: Agent[] = [];

  for (const site of SITES) {
    for (let m = 1; m <= managersPerSite; m++) {
      const name = uniqueName(site).full;
      const manager: Manager = { id: `M-${site.code}-${m}`, name, email: emailFor(name, site), site };
      managers.push(manager);

      for (let a = 1; a <= agentsPerManager; a++) {
        const { first, full } = uniqueName(site);
        // Agent number across the whole site: 001, 002, ...
        const number = String((m - 1) * agentsPerManager + a).padStart(3, "0");
        agents.push({
          id: `A-${site.code}-${number}`,
          name: full,
          firstName: first,
          email: emailFor(full, site),
          site,
          manager,
          // Most agents are average; a few are much better or worse
          skill: Math.max(-2, Math.min(2, rng.normal(0, 0.8))),
        });
      }
    }
  }

  return { sites: SITES, managers, agents };
}

/** The org in the vendor's roster format (hidden fields like skill are left out). */
export function toVendorRoster(org: Org): VendorRoster {
  return {
    sites: org.sites.map((s) => ({ site_code: s.code, name: s.name, city: s.city, timezone: s.timezone })),
    managers: org.managers.map((m) => ({ manager_id: m.id, name: m.name, email: m.email, site_code: m.site.code })),
    agents: org.agents.map((a) => ({
      agent_id: a.id,
      name: a.name,
      email: a.email,
      site_code: a.site.code,
      manager_id: a.manager.id,
    })),
  };
}
