import { describe, expect, it } from 'vitest';
import { gradePredictions, HORIZONS, summarise } from '../utils/userPredictions.js';

/** Every weekday session from one day to another at a close of 100, except where `closes` says otherwise. */
function daily(from, to, closes = {}, { splits = [], exchangeTimezone = 'America/New_York', opensUtc = 14.5, weekends = false } = {}) {
  const bars = [];
  for (let time = Date.parse(from); time <= Date.parse(to); time += 86_400_000) {
    const day = new Date(time).toISOString().slice(0, 10);
    if (!weekends && [0, 6].includes(new Date(time).getUTCDay())) continue;
    const date = new Date(time + opensUtc * 3_600_000).toISOString();
    bars.push({ date, close: closes[day] ?? 100, exchangeTimezone, datePrecision: 'timestamp' });
  }
  return Object.defineProperty(bars, 'splits', { value: splits });
}

// Made on Monday 5 January, so due five sessions later, on Monday the 12th.
const call = (changes = {}) => ({ id: 'call-1', direction: 'up', horizon: 5, price_date: '2026-01-05', start_price: 100, ...changes });
const LATER = new Date('2026-12-24T22:00:00Z');

describe('gradePredictions', () => {
  it('knows calls of 5, 20 and 60 trading days', () => {
    expect(HORIZONS).toEqual([5, 20, 60]);
  });

  it.each([
    ['up', 108, 'right', 8],
    ['down', 108, 'wrong', 8],
    ['up', 95, 'wrong', -5],
    ['down', 95, 'right', -5],
    ['up', 100, 'unchanged', 0],
    ['down', 100, 'unchanged', 0],
  ])('marks "%s" with a price of %s on the due day as %s', (direction, close, outcome, changePercent) => {
    const history = daily('2026-01-02', '2026-01-30', { '2026-01-12': close });
    expect(gradePredictions([call({ direction })], history, LATER)).toEqual([
      { id: 'call-1', outcome, actualPrice: close, actualDate: '2026-01-12', changePercent },
    ]);
  });

  it('marks a call that is due today only after the session has closed', () => {
    // The price is 94 at 11:00 in New York, and 102 at the close.
    const during = daily('2026-01-02', '2026-01-12', { '2026-01-12': 94 });
    expect(gradePredictions([call()], during, new Date('2026-01-12T16:00:00Z'))).toEqual([]);
    const closed = daily('2026-01-02', '2026-01-12', { '2026-01-12': 102 });
    expect(gradePredictions([call()], closed, new Date('2026-01-12T21:30:00Z'))).toEqual([
      { id: 'call-1', outcome: 'right', actualPrice: 102, actualDate: '2026-01-12', changePercent: 2 },
    ]);
  });

  it('gives only the calls that are due, each by its own horizon', () => {
    // Twenty sessions from the 5th end on Tuesday 3 February, because Monday 19 January is a holiday.
    const rows = [call({ id: 'week' }), call({ id: 'month', horizon: 20 }), call({ id: 'quarter', horizon: 60 })];
    const marked = (to) => gradePredictions(rows, daily('2026-01-02', to), LATER).map(({ id, actualDate }) => [id, actualDate]);
    expect(marked('2026-02-02')).toEqual([['week', '2026-01-12']]);
    expect(marked('2026-02-03')).toEqual([['week', '2026-01-12'], ['month', '2026-02-03']]);
  });

  it.each([
    ['before the due day', '2026-01-08'],
    ['after it', '2026-02-10'],
  ])('is not changed by a 10 for 1 split %s', (_label, day) => {
    // Called at 1200 a share. Today every price is in the new shares, a tenth of that.
    const splits = [{ date: `${day}T14:30:00.000Z`, ratio: 10 }];
    const outcome = (close, direction = 'up') => gradePredictions([call({ start_price: 1200, direction })],
      daily('2026-01-02', '2026-02-27', { '2026-01-12': close }, { splits }), LATER)[0];
    // In the shares of the call, as its start price: 126 today was 1,260 then.
    expect(outcome(126)).toEqual({ id: 'call-1', outcome: 'right', actualPrice: 1260, actualDate: '2026-01-12', changePercent: 5 });
    expect(outcome(126, 'down').outcome).toBe('wrong');
    expect(outcome(114)).toMatchObject({ outcome: 'wrong', changePercent: -5 });
    expect(outcome(120)).toMatchObject({ outcome: 'unchanged', changePercent: 0 });
  });

  it('counts every split since the call, and none before it', () => {
    const splits = [['2026-01-05', 2], ['2026-01-08', 3], ['2026-02-10', 0.5]].map(([day, ratio]) => ({ date: `${day}T14:30:00.000Z`, ratio }));
    // 150 of the first day is 100 today: three shares for one, then one for two.
    const [result] = gradePredictions([call({ start_price: 150 })], daily('2026-01-02', '2026-02-27', { '2026-01-12': 110 }, { splits }), LATER);
    expect(result).toEqual({ id: 'call-1', outcome: 'right', actualPrice: 165, actualDate: '2026-01-12', changePercent: 10 });
  });

  it('takes a move below a millionth of the price for none, because a restated price is rounded', () => {
    // Called at 100.1 a share, then three shares for one. The price has not moved, but it cannot be written exactly.
    const splits = [{ date: '2026-01-08T14:30:00.000Z', ratio: 3 }];
    const outcome = (close, direction, start = 100.1) => gradePredictions([call({ start_price: start, direction })],
      daily('2026-01-02', '2026-02-27', { '2026-01-12': close }, { splits }), LATER)[0].outcome;
    for (const direction of ['up', 'down']) {
      expect(outcome(100.1 / 3, direction)).toBe('unchanged');
      expect(outcome(33.36666488647461, direction)).toBe('unchanged'); // as Yahoo writes it
      expect(outcome(100.1, direction, 300.29999999999995)).toBe('unchanged');
    }
    expect(outcome(33.3668, 'up')).toBe('right'); // four millionths
    expect(outcome(33.3665, 'up')).toBe('wrong');
  });

  it('counts a call made at a weekend from Friday', () => {
    // Friday the 9th and five sessions on is Friday the 16th. From Monday the 12th it would be the 20th.
    const history = daily('2026-01-02', '2026-01-30', { '2026-01-09': 50, '2026-01-16': 104, '2026-01-20': 90 });
    const [friday, saturday] = gradePredictions([
      call({ id: 'friday', price_date: '2026-01-09' }), call({ id: 'saturday', price_date: '2026-01-10' }),
    ], history, LATER);
    expect(friday).toMatchObject({ outcome: 'right', actualPrice: 104, actualDate: '2026-01-16' });
    expect(saturday).toMatchObject({ outcome: 'right', actualPrice: 104, actualDate: '2026-01-16' });
  });

  it('goes by the calendar of the exchange', () => {
    // Friday 16 January and five sessions on. New York is closed on Monday the 19th; Tokyo is open; crypto
    // trades at the weekend too.
    const rows = [call({ price_date: '2026-01-16' })];
    const dueDay = (options) => gradePredictions(rows, daily('2026-01-01', '2026-01-30', {}, options), LATER)[0].actualDate;
    expect(dueDay({})).toBe('2026-01-26');
    expect(dueDay({ exchangeTimezone: 'Asia/Tokyo', opensUtc: 0 })).toBe('2026-01-23');
    expect(dueDay({ exchangeTimezone: 'UTC', opensUtc: 0, weekends: true })).toBe('2026-01-21');
  });
});

describe('summarise', () => {
  const row = (status, direction, secondOpinion = null) => ({ status, direction, secondOpinion });

  it('counts nothing for an account without calls', () => {
    expect(summarise([])).toEqual({
      open: 0, withdrawn: 0, graded: 0, right: 0, secondOpinion: { graded: 0, right: 0 }, alwaysUp: { graded: 0, right: 0 },
    });
  });

  it('compares the reader, TimesFM and always saying up on the same marked calls', () => {
    expect(summarise([
      row('right', 'up', 'up'), // rose: TimesFM right
      row('right', 'down', 'up'), // fell: TimesFM wrong
      row('wrong', 'down', 'up'), // rose: TimesFM right
      row('wrong', 'down'), // rose, and TimesFM had no view
      row('wrong', 'up', 'down'), // fell: TimesFM right
    ])).toEqual({
      open: 0, withdrawn: 0, graded: 5, right: 2, secondOpinion: { graded: 4, right: 3 }, alwaysUp: { graded: 5, right: 3 },
    });
  });

  it('keeps withdrawn, unmarked and unchanged calls out of the record', () => {
    expect(summarise([
      row('withdrawn', 'up', 'up'), row('withdrawn', 'down'),
      row('open', 'up', 'up'), row('waiting', 'up', 'up'),
      row('unchanged', 'up', 'up'),
      row('right', 'up', 'up'),
    ])).toEqual({
      open: 2, withdrawn: 2, graded: 1, right: 1, secondOpinion: { graded: 1, right: 1 }, alwaysUp: { graded: 1, right: 1 },
    });
  });
});
