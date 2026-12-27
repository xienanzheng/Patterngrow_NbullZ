import { normalizeSymbol } from './marketData.js';
import { supabaseAdmin } from './supabaseClient.js';

export const SYMBOL_CAP = 60;

/** A user's rows, newest first. Tickers saved before they were normalised (BRK.B) read as BRK-B. */
export async function savedRows(userId) {
  const { data, error } = await supabaseAdmin
    .from('watchlists')
    .select('id, symbol, inserted_at')
    .eq('user_id', userId)
    .order('inserted_at', { ascending: false })
    .order('id');
  if (error) throw error;
  return (data ?? []).map((row) => ({ ...row, symbol: normalizeSymbol(row.symbol) }));
}

/** The first tickers of a watchlist, up to the cap, and how many that leaves out. */
export async function watchlistSymbols(userId) {
  const all = [...new Set((await savedRows(userId)).map((row) => row.symbol))];
  const symbols = all.slice(0, SYMBOL_CAP);
  return { symbols, omitted: all.length - symbols.length };
}
