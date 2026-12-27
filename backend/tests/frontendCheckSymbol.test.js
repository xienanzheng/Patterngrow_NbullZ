import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkSymbol } from '../../frontend/src/services/api.js';

const answer = (status, body) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
})));

afterEach(() => vi.unstubAllGlobals());

describe('checking a ticker before an alert is saved', () => {
  it('stops at a ticker that does not exist', async () => {
    answer(404, { error: 'No prices for "ZZZZQ".', code: 'SYMBOL_NOT_FOUND' });
    await expect(checkSymbol('ZZZZQ')).rejects.toThrow('No prices for "ZZZZQ".');
  });

  it('lets a real ticker through, and any ticker while prices cannot be loaded', async () => {
    answer(200, { symbol: 'AAPL', rows: [] });
    await expect(checkSymbol('AAPL')).resolves.toBeUndefined();
    answer(502, { error: 'Price provider unavailable.' });
    await expect(checkSymbol('AAPL')).resolves.toBeUndefined();
  });
});
