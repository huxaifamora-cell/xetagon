// Belt by live balance: [balance in USD, belt number 1-17]. Keep the amounts equal to BELT_USD in web/rank.js. (The stored "xp" column holds the belt number.)
export const BALANCE_XP = [
  [50, 1], [100, 2], [250, 3], [500, 4], [1000, 5], [2500, 6], [5000, 7], [10000, 8], [20000, 9], [35000, 10], [50000, 11], [100000, 12], [250000, 13], [500000, 14], [1000000, 15], [5000000, 16], [10000000, 17],
];

// The highest belt a balance earns (0 below $50).
export function balanceXp(usd) {
  let xp = 0;
  if (Number.isFinite(usd)) for (const [b, x] of BALANCE_XP) if (usd >= b) xp = x;
  return xp;
}

// What one LIVE account is worth in dollars. A USD account counts as it is. An account in another currency counts through `usd`, its balance already converted
// to dollars by the platform (Deriv's wallet answer carries it; for cTrader the link converts it with the broker's own rates). No usable `usd` = it does not count,
// so a missing rate can never invent a rank. Demo accounts never count.
function accountUsd(balance, currency, usd) {
  if (String(currency || '').toUpperCase() === 'USD') return Number.isFinite(balance) ? balance : 0;
  return Number.isFinite(usd) && usd > 0 ? usd : 0;
}

// The same for cTrader: the row has `live` (true/false), `currency` (read from the account's deposit asset) and, for a non-USD account, `usd`.
export function ctLiveUsd(accounts) {
  let t = 0;
  for (const a of Array.isArray(accounts) ? accounts : []) if (a && a.live === true) t += accountUsd(a.balance, a.currency, a.usd);
  return t;
}

// Total of the person's LIVE Deriv accounts in dollars (demo accounts never count; a wallet in another currency counts by its USD-converted figure).
export function liveUsd(accounts) {
  let t = 0;
  for (const a of Array.isArray(accounts) ? accounts : []) if (a && a.type === 'live') t += accountUsd(a.balance, a.currency, a.usd);
  return t;
}
