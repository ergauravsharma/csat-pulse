/**
 * Logins and who-can-see-what (M3), shared by the API and the web app.
 */
import { z } from "zod";
import { ROLES } from "./roles.js";

/** The signed-in user, as the API returns it (never includes the password hash). */
export const AuthUserSchema = z.object({
  id: z.number().int(),
  email: z.string(),
  name: z.string(),
  role: z.enum(ROLES),
  // null for admins, who see every site
  siteCode: z.string().nullable(),
  // set for managers: links the login to their row in the managers table (their team)
  managerId: z.string().nullable(),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;

/** POST /api/auth/login body */
export const LoginRequestSchema = z.object({
  email: z.string().trim().min(3).max(200),
  password: z.string().min(1).max(200),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** GET /api/auth/me and POST /api/auth/login answer */
export const MeResponseSchema = z.object({
  user: AuthUserSchema,
  // In words, what this user can see, e.g. "Site MNL" or "Your team at MNL"
  scopeLabel: z.string(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

/** GET /api/auth/demo-accounts (only when demo users are switched on) */
export const DemoAccountsSchema = z.object({
  password: z.string(),
  accounts: z.array(z.object({ email: z.string(), name: z.string(), role: z.enum(ROLES), siteCode: z.string().nullable() })),
});
export type DemoAccounts = z.infer<typeof DemoAccountsSchema>;
