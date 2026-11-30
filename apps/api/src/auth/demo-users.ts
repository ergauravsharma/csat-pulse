/**
 * Demo logins, so anyone can try every role (and the M8 live demo can show
 * them). Switched on by DEMO_USERS (on by default outside production).
 *
 * Created idempotently, so running this again never duplicates anyone:
 *   admin@demo.example                 admin, all sites
 *   siteadmin.<site>@demo.example      site admin, one site
 *   qa.<site>@demo.example             QA, one site
 *   viewer.<site>@demo.example         viewer, one site
 *   <manager's roster email>           manager, their own team
 * Site and manager accounts need the roster, so this runs again after
 * every roster sync and fills in anyone new.
 */
import type { DemoAccounts } from "@csat-pulse/shared";
import { asc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { managers, sites, users } from "../db/schema.js";
import { hashPassword } from "./passwords.js";

export class DemoUsers {
  // All demo accounts share one password, so hash it once (scrypt is slow on purpose)
  private hash: Promise<string> | null = null;

  constructor(
    private readonly db: Db,
    readonly password: string,
  ) {}

  /** Make sure every demo account exists. Returns how many were added. */
  async ensure(): Promise<number> {
    this.hash ??= hashPassword(this.password);
    const passwordHash = await this.hash;

    const siteRows = await this.db.select().from(sites).orderBy(asc(sites.code));
    const managerRows = await this.db.select().from(managers).orderBy(asc(managers.id));

    const wanted: Omit<typeof users.$inferInsert, "passwordHash">[] = [
      { email: "admin@demo.example", name: "Demo Admin", role: "admin", siteCode: null, managerId: null },
    ];
    for (const s of siteRows) {
      const site = s.code.toLowerCase();
      wanted.push(
        { email: `siteadmin.${site}@demo.example`, name: `${s.name} Site Admin`, role: "site_admin", siteCode: s.code, managerId: null },
        { email: `qa.${site}@demo.example`, name: `${s.name} QA`, role: "qa", siteCode: s.code, managerId: null },
        { email: `viewer.${site}@demo.example`, name: `${s.name} Viewer`, role: "viewer", siteCode: s.code, managerId: null },
      );
    }
    for (const m of managerRows) {
      wanted.push({ email: m.email.toLowerCase(), name: m.name, role: "manager", siteCode: m.siteCode, managerId: m.id });
    }

    const added = await this.db
      .insert(users)
      .values(wanted.map((u) => ({ ...u, passwordHash, isDemo: true })))
      .onConflictDoNothing({ target: users.email }) // already there: leave it alone
      .returning({ id: users.id });
    return added.length;
  }

  /** The list shown on the login page */
  async list(): Promise<DemoAccounts> {
    const rows = await this.db
      .select({ email: users.email, name: users.name, role: users.role, siteCode: users.siteCode })
      .from(users)
      .where(eq(users.isDemo, true))
      // Admin (no site) first, then site by site
      .orderBy(sql`${users.siteCode} asc nulls first`, asc(users.role), asc(users.email));
    return { password: this.password, accounts: rows as DemoAccounts["accounts"] };
  }
}
