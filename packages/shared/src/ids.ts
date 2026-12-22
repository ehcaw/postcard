/** Random IDs from DESIGN.md ("D1"): lowercase letters and digits, so they are DNS-safe. */

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** 20 characters from 36 gives log2(36) * 20 ≈ 103 bits, over the 100-bit minimum. */
export const ID_LENGTH = 20;

export const ID_PATTERN = /^[a-z0-9]{20}$/;

// 252 is the largest multiple of 36 that fits in a byte. Bytes at or above it
// are thrown away, so every character is equally likely (no modulo bias).
const UNBIASED_LIMIT = 256 - (256 % ALPHABET.length);

/** Returns a random ID that matches ID_PATTERN and CONTENT_ID_PATTERN. */
export function randomId(): string {
  let id = "";
  while (id.length < ID_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(ID_LENGTH))) {
      if (byte < UNBIASED_LIMIT && id.length < ID_LENGTH) id += ALPHABET[byte % ALPHABET.length];
    }
  }
  return id;
}

/** Milestone 1 has one workspace and one user. Milestone 3 replaces these with real rows. */
export const DEFAULT_WORKSPACE_ID = "w0000000000000000001";
export const DEFAULT_USER_ID = "u0000000000000000001";
