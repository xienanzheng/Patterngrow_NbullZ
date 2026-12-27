import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const { routes } = JSON.parse(read('vercel.json'));

describe('vercel.json', () => {
  it('sends the security headers with every answer and then goes on to the other routes', () => {
    const [first] = routes;
    expect(first).toMatchObject({ src: '/(.*)', continue: true, headers: { 'X-Content-Type-Options': 'nosniff' } });
    expect(first.dest).toBeUndefined();
    const policy = first.headers['Content-Security-Policy'];
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("script-src 'self';");
    expect(policy).toContain("frame-ancestors 'none'");
  });

  it('has a page without inline scripts, which the policy would block', () => {
    const scripts = read('frontend/index.html').match(/<script[^>]*>[^<]*/g);
    expect(scripts.every((tag) => /src="[^"]+"[^>]*>\s*$/.test(tag))).toBe(true);
  });
});
