import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../index.js';

const statuses = async (path, address, times) => {
  const seen = new Set();
  for (let i = 0; i < times; i += 1) seen.add((await request(app).get(`/api/analytics/${path}`).set('X-Forwarded-For', address)).status);
  return [...seen];
};

describe('requests in one minute', () => {
  it('are enough to open 40 stocks', async () => {
    // One stock is about seven requests, of which one is /insights. Without a symbol that loads nothing.
    expect(await statuses('health', '203.0.113.1', 40 * 6)).toEqual([200]);
    expect(await statuses('insights', '203.0.113.1', 40)).toEqual([400]);
  });

  it('are limited to 60 for /insights, and the refusal says how long to wait', async () => {
    expect(await statuses('insights', '203.0.113.2', 60)).toEqual([400]);
    const refused = await request(app).get('/api/analytics/insights').set('X-Forwarded-For', '203.0.113.2');
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatch(/^Too many requests\. Please try again in \d+ seconds?\.$/);
    expect(await statuses('health', '203.0.113.2', 1)).toEqual([200]);
  });
});
