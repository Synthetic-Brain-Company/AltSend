// Entity IDs. Format: `{prefix}_{24 chars}`. IDs are opaque: never parse or sort by them.
// Add a prefix here and in the table in CLAUDE.md > Conventions when you add a table.
export const ID_PREFIXES = [
  "usr",
  "acc",
  "mem",
  "dom",
  "key",
  "apr",
  "act",
  "tpl",
  "ctc",
  "lst",
  "seg",
  "bct",
  "msg",
  "evt",
  "sup",
  "cns",
  "run",
  "pau",
  "snd",
  "fmd",
  // Sign-in (D-139). Better Auth makes these rows. `usr` is its user table.
  "ses",
  "aut",
  "vrf",
  "rlm",
  // A team invite (D-153).
  "inv",
] as const;

export type IdPrefix = (typeof ID_PREFIXES)[number];

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ID_LENGTH = 24;
// Largest multiple of 62 that fits in a byte. Bytes at or above it are dropped,
// so every character has the same chance (no modulo bias).
const MAX_UNBIASED_BYTE = 256 - (256 % ALPHABET.length);

export function generateId<P extends IdPrefix>(prefix: P): `${P}_${string}` {
  if (!ID_PREFIXES.includes(prefix)) {
    throw new Error(`Unknown ID prefix: ${String(prefix)}. Add it to ID_PREFIXES first.`);
  }
  let id = "";
  while (id.length < ID_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(ID_LENGTH));
    for (const byte of bytes) {
      if (byte >= MAX_UNBIASED_BYTE) continue;
      id += ALPHABET[byte % ALPHABET.length];
      if (id.length === ID_LENGTH) break;
    }
  }
  return `${prefix}_${id}`;
}
