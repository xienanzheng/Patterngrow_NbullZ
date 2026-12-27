import { describe, expect, it } from 'vitest';
import { mapWithin } from '../utils/mapWithLimit.js';

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

describe('mapWithin', () => {
  it('gives what is done in time, in order, and the substitute for the rest', async () => {
    const started = [];
    const slow = async (item) => {
      started.push(item);
      await pause(item === 'slow' ? 1_000 : 1);
      return `${item} done`;
    };
    const begin = Date.now();
    const result = await mapWithin(60, ['a', 'slow', 'b', 'slow', 'never'], 2, slow, (item) => `${item} late`);
    expect(Date.now() - begin).toBeLessThan(500);
    // Two at a time: both places are taken by a slow one until the time is up, so the last is not even started.
    expect(result).toEqual(['a done', 'slow late', 'b done', 'slow late', 'never late']);
    expect(started).toEqual(['a', 'slow', 'b', 'slow']);
  });

  it('is nothing for nothing', async () => {
    expect(await mapWithin(10, [], 6, async () => 1, () => 2)).toEqual([]);
  });
});
