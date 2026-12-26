import { createClient, isAuthSessionMissingError } from '@supabase/supabase-js';
import { within } from './within.js';

const supabaseUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_KEY;

// Public historical research does not require an account service. Private routes
// still require verified authentication and fail closed when it is unconfigured.
export const supabaseAdmin = supabaseUrl && serviceKey ? createClient(supabaseUrl, serviceKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
}) : null;

export function extractBearerToken(req) {
  const header = req.headers?.authorization ?? '';
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  return header.slice(7).trim();
}

const CHECK_TIMEOUT_MS = 5_000;

/** `unavailable` marks a sign-in that could not be checked, as opposed to one that was refused. */
export async function getUserFromRequest(req) {
  const token = extractBearerToken(req);
  if (!token) {
    return { user: null, error: 'Missing bearer token' };
  }
  if (!supabaseAdmin) {
    return { user: null, error: 'Sign-in is unavailable on this server.', unavailable: true };
  }
  const check = supabaseAdmin.auth.getUser(token).catch((thrown) => ({ error: thrown }));
  const { data, error } = await within(CHECK_TIMEOUT_MS, check, {});
  if (data?.user && !error) return { user: data.user, token };
  // The sign-in service refuses a bad or expired token with a 4xx and a code of its own, which the library
  // turns into its own error for a session that has ended. A 4xx without one is about this server's access.
  const refused = isAuthSessionMissingError(error)
    || (error?.code && error.status >= 400 && error.status < 500 && error.status !== 429);
  if (refused) return { user: null, error: error.message };
  return { user: null, error: 'Your sign-in could not be checked. Please try again shortly.', unavailable: true };
}
