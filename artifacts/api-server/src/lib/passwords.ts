import crypto from "node:crypto";

const HASH_PREFIX = "scrypt$";
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };

export function isHashedPassword(stored?: string | null): boolean {
  return typeof stored === "string" && stored.startsWith(HASH_PREFIX);
}

/**
 * Hash a password using Node's built-in scrypt KDF with a random per-password salt.
 * Output format: scrypt$<saltHex>$<hashHex>
 */
export function hashPassword(password: string): string {
  const clean = password.trim();
  if (!clean) {
    throw new Error("Password cannot be empty");
  }
  const salt = crypto.randomBytes(SALT_BYTES).toString("hex");
  const derived = crypto.scryptSync(clean, salt, KEY_BYTES, SCRYPT_PARAMS).toString("hex");
  return `${HASH_PREFIX}${salt}$${derived}`;
}

export interface VerifyPasswordResult {
  valid: boolean;
  needsUpgrade: boolean;
}

/**
 * Constant-time password verification supporting both new scrypt hashes
 * and legacy plaintext records (signaling needsUpgrade=true so callers can
 * transparently upgrade stored plaintext passwords on successful unlock).
 */
export function verifyPassword(provided: string | undefined | null, stored: string | undefined | null): VerifyPasswordResult {
  if (!stored || !stored.trim()) {
    return { valid: true, needsUpgrade: false };
  }
  if (!provided || typeof provided !== "string") {
    return { valid: false, needsUpgrade: false };
  }

  const candidate = provided.trim();
  if (!candidate) {
    return { valid: false, needsUpgrade: false };
  }

  if (isHashedPassword(stored)) {
    const parts = stored.split("$");
    if (parts.length !== 3) {
      return { valid: false, needsUpgrade: false };
    }
    const [, salt, storedHex] = parts;
    if (!salt || !storedHex) {
      return { valid: false, needsUpgrade: false };
    }
    try {
      const storedBuf = Buffer.from(storedHex, "hex");
      const derivedBuf = crypto.scryptSync(candidate, salt, storedBuf.length, SCRYPT_PARAMS);
      if (storedBuf.length !== derivedBuf.length) {
        return { valid: false, needsUpgrade: false };
      }
      return {
        valid: crypto.timingSafeEqual(storedBuf, derivedBuf),
        needsUpgrade: false,
      };
    } catch {
      return { valid: false, needsUpgrade: false };
    }
  }

  // Legacy plaintext record — constant-time byte comparison + signal auto-upgrade
  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(stored, "utf8");
  if (a.length !== b.length) {
    // Still burn minimal constant time against self so timing isn't skewed trivially
    crypto.timingSafeEqual(a, a);
    return { valid: false, needsUpgrade: false };
  }
  const match = crypto.timingSafeEqual(a, b);
  return { valid: match, needsUpgrade: match };
}

/**
 * Constant-time token comparison for share tokens and secrets.
 */
export function timingSafeEqualString(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b || typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
