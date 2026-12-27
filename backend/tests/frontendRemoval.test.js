import { describe, expect, it } from 'vitest';
import { pressResult } from '../../frontend/src/utils/removal.js';

describe('a press on a remove button', () => {
  it('asks first and removes on the second press', () => {
    expect(pressResult(null, 1000)).toBe('ask');
    expect(pressResult(1000, 1600)).toBe('confirm');
  });

  it('is ignored when it is the second half of a double tap', () => {
    expect(pressResult(1000, 1080)).toBe('ignore');
    expect(pressResult(0, 499)).toBe('ignore');
    expect(pressResult(1000, 1500)).toBe('confirm');
  });
});
