/**
 * Who can do what. v2 had 10 roles, mostly one per partner site
 * (e.g. a separate QA role per site). v3 keeps the job-based roles and
 * moves "which site" into the user's site_code, so adding a site is a
 * data change, not a code change.
 *
 *   admin       every site; runs ingestion (poll now, backfill, CSV)
 *   site_admin  one whole site
 *   manager     their own team at one site (the DSATs routed to them)
 *   qa          one whole site (reviews managers' DSAT work in M4)
 *   viewer      one whole site, read-only
 */
import { z } from "zod";

export const ROLES = ["admin", "site_admin", "manager", "qa", "viewer"] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Admin",
  site_admin: "Site admin",
  manager: "Manager",
  qa: "QA",
  viewer: "Viewer",
};
