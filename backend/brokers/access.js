// Who may use real money, and how much. These are settings of the server and not of an account, so a stolen
// sign-in cannot raise them. Read at each call.

/** The user IDs in BROKER_OWNER_IDS, separated by commas. Empty means practice accounts only, for everyone. */
export function mayUseRealAccounts(userId) {
  const listed = (process.env.BROKER_OWNER_IDS ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  return listed.includes(userId);
}

export function liveOrdersOn() {
  return process.env.LIVE_ORDERS === 'on';
}

function dollars(setting, fallback) {
  const value = Number(process.env[setting]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** In US dollars: for one order, and for all orders of the last 24 hours. */
export function orderLimits() {
  return { perOrder: dollars('ORDER_MAX_USD', 1000), perDay: dollars('ORDER_DAILY_MAX_USD', 3000) };
}
