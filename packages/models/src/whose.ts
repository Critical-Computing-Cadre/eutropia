import { createHash } from "node:crypto";

/**
 * A key's fingerprint: `sha256:` and the first 12 hex digits of its hash. A researcher can work
 * out which key a call used, by hashing the keys they have, but the fingerprint can't be used as a
 * key, or turned back into one.
 */
export function keyId(key: string): string {
  return `sha256:${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
}
