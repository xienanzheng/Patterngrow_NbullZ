/**
 * The accounts that the Telegram messages and the daily summary are for: the user IDs in OWNER_USER_IDS, separated
 * by commas. Empty means every account, so set it when others can sign up.
 */
export function ownerIds() {
  return (process.env.OWNER_USER_IDS ?? '').split(',').map((id) => id.trim()).filter(Boolean);
}
