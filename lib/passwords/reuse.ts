/**
 * The local password health check: which saved passwords are used on more than one site.
 *
 * Local only: the values are compared in the extension's memory and nothing leaves the machine.
 * A breach check against Have I Been Pwned (k-anonymity range queries) is a later, opt-in decision.
 *
 * Two entries of one site (one signon realm: `example.com` and `accounts.example.com`) sharing a
 * password are one account seen twice, not reuse.
 *
 * Pure and client-safe.
 *
 * @module
 */

/** What the check needs of an entry. */
export interface ReuseInput {
  id: string;
  signonRealm: string;
  password: string;
}

/**
 * For each entry whose password is also saved for another site: how many other sites have it.
 * Entries whose password is theirs alone are not in the map.
 */
export function reusedPasswords(
  entries: readonly ReuseInput[],
): Map<string, number> {
  const realms = new Map<string, Set<string>>();
  for (const e of entries) {
    let set = realms.get(e.password);
    if (!set) realms.set(e.password, set = new Set());
    set.add(e.signonRealm);
  }
  const out = new Map<string, number>();
  for (const e of entries) {
    const sites = realms.get(e.password)!.size;
    if (sites > 1) out.set(e.id, sites - 1);
  }
  return out;
}
