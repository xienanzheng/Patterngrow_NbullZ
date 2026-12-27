import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../index.js';

describe('api smoke', () => {
  it('GET /api/health returns ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.headers).not.toHaveProperty('x-powered-by');
  });

  it('answers 400 to a body that is not JSON and 413 to one that is too large', async () => {
    const post = (body) => request(app).post('/api/watchlist').set('Content-Type', 'application/json').send(body);
    const broken = await post('{"symbol":');
    expect([broken.status, broken.body]).toEqual([400, { error: 'The request could not be read.' }]);
    const large = await post(JSON.stringify({ symbol: 'A'.repeat(200_000) }));
    expect([large.status, large.body]).toEqual([413, { error: 'The request is too large.' }]);
  });
});
