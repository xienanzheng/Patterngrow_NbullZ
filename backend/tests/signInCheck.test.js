import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The Supabase library keeps the fetch it finds when it is loaded.
const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);
const { getUserFromRequest } = await import('../utils/supabaseClient.js');

const check = () => getUserFromRequest({ headers: { authorization: 'Bearer made-up' } });
const UNAVAILABLE = { user: null, error: 'Your sign-in could not be checked. Please try again shortly.', unavailable: true };

beforeEach(() => { fetchMock.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

describe('checking a sign-in with the real library', () => {
  it('gives the user of a good token', async () => {
    fetchMock.mockResolvedValue(Response.json({ id: 'user-1' }));
    expect(await check()).toEqual({ user: { id: 'user-1' }, token: 'made-up' });
  });

  it.each([
    ['a bad token', { code: 403, error_code: 'bad_jwt', msg: 'invalid JWT' }, 'invalid JWT'],
    ['a deleted user', { code: 403, error_code: 'user_not_found', msg: 'User not found' }, 'User not found'],
    ['a session that has ended', { code: 403, error_code: 'session_not_found', msg: 'Session not found' }, 'Auth session missing!'],
  ])('refuses %s', async (_label, body, error) => {
    fetchMock.mockResolvedValue(Response.json(body, { status: 403 }));
    expect(await check()).toEqual({ user: null, error });
  });

  it.each([
    ['this server\'s own key is refused', 401, { message: 'Invalid API key' }],
    ['the gateway does not know the address', 404, { message: 'no Route matched with those values' }],
    ['there are too many requests', 429, { code: 429, error_code: 'over_request_rate_limit', msg: 'Request rate limit reached' }],
    ['the service has failed', 500, { code: 500, error_code: 'unexpected_failure', msg: 'Unexpected failure' }],
  ])('does not blame the visitor when %s', async (_label, status, body) => {
    fetchMock.mockResolvedValue(Response.json(body, { status }));
    expect(await check()).toEqual(UNAVAILABLE);
  });

  it('stops waiting after five seconds', async () => {
    vi.useFakeTimers();
    fetchMock.mockReturnValue(new Promise(() => {}));
    const settled = vi.fn();
    check().then(settled);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith(UNAVAILABLE);
  });
});
