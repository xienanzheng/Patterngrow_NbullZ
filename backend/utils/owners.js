const listOf = (setting) => (process.env[setting] ?? '').split(',').map((id) => id.trim()).filter(Boolean);

/**
 * The accounts that the Telegram messages and the daily summary are for: the user IDs in OWNER_USER_IDS, separated
 * by commas. Empty means every account, so set it when others can sign up.
 */
export function ownerIds() {
  return listOf('OWNER_USER_IDS');
}

/** Whether this is a person whom the site is for: a user ID in BROKER_OWNER_IDS. Empty means nobody. */
export const isSiteOwner = (userId) => listOf('BROKER_OWNER_IDS').includes(userId);
