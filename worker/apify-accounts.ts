type Account = { name: string; token: string };

export function parseApifyAccounts(value: string): Account[] {
  if (!value.trim().startsWith("{")) return [{ name: "default", token: value }];
  const input: unknown = JSON.parse(value);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid APIFY_ACCOUNTS");
  const accounts = Object.entries(input).map(([name, token]) => {
    if (!/^[a-zA-Z0-9_-]+$/.test(name) || typeof token !== "string" || !token.trim()) {
      throw new Error("Invalid named Apify account");
    }
    return { name, token };
  });
  if (!accounts.length || new Set(accounts.map(a => a.token)).size !== accounts.length) {
    throw new Error("APIFY_ACCOUNTS requires distinct credentials");
  }
  return accounts;
}

export class ApifyHttpError extends Error {
  constructor(readonly status: number, readonly account: string, readonly path: string, readonly creditLimit: boolean) {
    super(`Apify account ${account}: HTTP ${status} for ${path}${creditLimit ? " (credit or usage limit reached)" : ""}`);
  }
}

export function isCreditLimit(status: number, body: string): boolean {
  if (status === 402) return true;
  if (status !== 403 && status !== 429) return false;
  return /monthly[- ]usage[- ]limit|monthly[- ]spend[- ]limit|insufficient[- ](?:credit|funds|balance)|(?:usage|spending|credit|spend|billing|monthly) (?:limit|quota).{0,50}(?:exceeded|reached|exhausted)|not enough (?:credit|funds)|free (?:plan|usage) credits.{0,40}(?:exhausted|used)|platform-feature-disabled.*monthly/i.test(body);
}

// Shared across all provider clients in this worker. Recheck exhausted
// accounts after an hour so replenished balances can become usable again.
const exhaustedUntil = new Map<string, number>();
let preferred: string | undefined;
export function orderedAccounts(accounts: Account[]) {
  const index = Math.max(0, accounts.findIndex(account => account.name === preferred));
  return [...accounts.slice(index), ...accounts.slice(0, index)]
    .filter(a => (exhaustedUntil.get(a.name) ?? 0) <= Date.now());
}
export function accountExhausted(account: string) {
  exhaustedUntil.set(account, Date.now() + 60 * 60_000);
  console.warn(`Apify account ${account}: credit limit reached; switching to the next available account`);
}
export function accountSelected(account: string) {
  if (preferred !== account) console.info(`Apify active account: ${account}`);
  preferred = account;
}

export function splitApifyRunRef(ref: string) {
  const index = ref.indexOf("~");
  return index < 0 ? { id: ref, name: undefined } : { name: ref.slice(0,index), id: ref.slice(index+1) };
}

