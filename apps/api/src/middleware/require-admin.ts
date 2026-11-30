/**
 * Temporary protection for admin actions (run now, backfill, CSV upload):
 * the caller must send "Authorization: Bearer <INGEST_ADMIN_TOKEN>".
 * M3 replaces this with real logins and an "admin" role.
 */
import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

export function requireAdminToken(token: string): RequestHandler {
  const expected = Buffer.from(token);
  return (req, res, next) => {
    const header = req.headers.authorization ?? "";
    const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
    // Constant-time compare, so timing can't reveal the token
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.status(401).json({ error: "Admin token required" });
      return;
    }
    next();
  };
}
