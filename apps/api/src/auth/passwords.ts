/**
 * Password hashing with scrypt (built into Node, so nothing native to
 * compile on Windows, unlike bcrypt/argon2 packages).
 *
 * We never store a password. We store:  scrypt$N$r$p$<salt>$<hash>
 *   - salt: 16 random bytes per user, so two users with the same password
 *     get different hashes, and pre-computed "rainbow tables" are useless
 *   - scrypt is deliberately SLOW and memory-hungry (~50 ms per guess), so
 *     an attacker with a stolen database can't try billions of passwords
 * The parameters are saved with the hash, so they can be raised later
 * without breaking existing users.
 */
import { randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from "node:crypto";

// scrypt with a promise instead of a callback
function scrypt(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keylen, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

const KEY_LENGTH = 64;
// N = cost (CPU + memory), r = block size, p = parallelism. N=2^15 ~ 32 MB per hash
const DEFAULTS = { N: 32768, r: 8, p: 1 };

export async function hashPassword(password: string, params = DEFAULTS): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, { ...params, maxmem: 128 * params.N * params.r * 2 });
  return ["scrypt", params.N, params.r, params.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, saltB64, keyB64] = stored.split("$");
  if (algo !== "scrypt" || !saltB64 || !keyB64) return false;
  const params = { N: Number(n), r: Number(r), p: Number(p) };
  const expected = Buffer.from(keyB64, "base64");

  const actual = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length, {
    ...params,
    maxmem: 128 * params.N * params.r * 2,
  });
  // Constant-time compare: how long this takes says nothing about how close the guess was
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * A real hash of a random password, used when the email doesn't exist:
 * we still run one verify, so "no such user" takes as long as "wrong
 * password" and the response time can't reveal which emails have accounts.
 */
let dummyHash: Promise<string> | null = null;
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(16).toString("hex"));
  return dummyHash;
}
