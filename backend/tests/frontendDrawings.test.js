import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPoint,
  describeDrawing,
  drawingShape,
  hitDrawing,
  hasOneBar,
  isComplete,
  loadDrawings,
  MAX_DRAWINGS,
  moveHandle,
  saveDrawings,
} from '../../frontend/src/utils/drawings.js';

const trend = { id: 'a', type: 'trend-line', points: [{ time: '2026-03-02', price: 100 }, { time: '2026-06-01', price: 120.5 }] };
const horizontal = { id: 'b', type: 'horizontal', points: [{ time: '2026-03-02', price: 95 }] };
const intraday = { id: 'c', type: 'extended-line', points: [{ time: 1798126200, price: 1 }, { time: 1798126500, price: 2 }] };

let stored;
beforeEach(() => {
  stored = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('saved drawings', () => {
  it('come back as they were, one list for each symbol', () => {
    saveDrawings('AAPL', [trend, horizontal, intraday]);
    saveDrawings('BRK-B', [horizontal]);
    expect(stored.has('pg:drawings:v1:AAPL')).toBe(true);
    expect(loadDrawings('AAPL')).toEqual([trend, horizontal, intraday]);
    expect(loadDrawings('BRK-B')).toEqual([horizontal]);
    expect(loadDrawings('MSFT')).toEqual([]);
  });

  it('leave nothing behind when the last line is deleted', () => {
    saveDrawings('AAPL', [trend]);
    saveDrawings('AAPL', []);
    expect(stored.size).toBe(0);
  });

  it.each([
    ['broken JSON', '[{"id":'],
    ['another type of value', '{"id":"a"}'],
    ['null', 'null'],
    ['text', '"hello"'],
  ])('read as an empty list when storage holds %s', (_label, value) => {
    stored.set('pg:drawings:v1:AAPL', value);
    expect(loadDrawings('AAPL')).toEqual([]);
  });

  it('drop damaged lines and keep the good ones', () => {
    stored.set('pg:drawings:v1:AAPL', JSON.stringify([
      null,
      7,
      { ...trend, id: 5 },
      { ...trend, type: 'circle' },
      { ...trend, points: [trend.points[0]] },
      { ...trend, points: [{ time: '2026-13-45', price: 1 }, trend.points[1]] },
      { ...trend, points: [{ time: '2026-03-02', price: '100' }, trend.points[1]] },
      { ...trend, points: [{ time: null, price: 100 }, trend.points[1]] },
      { ...horizontal, points: 'none' },
      trend,
      { ...horizontal, id: 'a' }, // the id is already taken
      horizontal,
    ]));
    expect(loadDrawings('AAPL')).toEqual([trend, horizontal]);
  });

  it('stop at 50 for each symbol', () => {
    const many = Array.from({ length: MAX_DRAWINGS + 5 }, (_, index) => ({ ...horizontal, id: `line-${index}` }));
    expect(MAX_DRAWINGS).toBe(50);
    saveDrawings('AAPL', many);
    expect(loadDrawings('AAPL')).toHaveLength(50);
    stored.set('pg:drawings:v1:AAPL', JSON.stringify(many));
    expect(loadDrawings('AAPL')).toHaveLength(50);
  });

  it('do not break the page when the browser blocks storage', () => {
    const blocked = () => { throw new Error('SecurityError'); };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(loadDrawings('AAPL')).toEqual([]);
    expect(() => saveDrawings('AAPL', [trend])).not.toThrow();
  });
});

describe('drawing a line', () => {
  const [start, end] = trend.points;

  it('takes one click for a horizontal line and two for the others', () => {
    const level = addPoint(null, 'horizontal', start);
    expect(level).toEqual({ id: expect.any(String), type: 'horizontal', points: [start] });
    expect(isComplete(level)).toBe(true);
    const pending = addPoint(null, 'trend-line', start);
    expect(isComplete(pending)).toBe(false);
    const finished = addPoint(pending, 'trend-line', end);
    expect(finished).toEqual({ id: pending.id, type: 'trend-line', points: [start, end] });
    expect(isComplete(finished)).toBe(true);
    expect(level.id).not.toBe(pending.id);
  });

  it('starts again when the tool changes half way, and ignores a second click on the same spot', () => {
    const pending = addPoint(null, 'trend-line', start);
    expect(addPoint(pending, 'extended-line', end)).toMatchObject({ type: 'extended-line', points: [end] });
    expect(addPoint(pending, 'trend-line', { ...start })).toBe(pending);
  });

  it('needs two different bars for an extended line, because one bar gives it no slope', () => {
    const pending = addPoint(null, 'extended-line', start);
    expect(addPoint(pending, 'extended-line', { ...start, price: 140 })).toBe(pending);
    const line = addPoint(pending, 'extended-line', end);
    expect(moveHandle(line, 1, { ...start, price: 140 })).toBe(line);
  });

  it('moves one end and leaves the other', () => {
    const moved = moveHandle(trend, 1, { time: '2026-07-01', price: 130 });
    expect(moved.points).toEqual([start, { time: '2026-07-01', price: 130 }]);
    expect(trend.points[1]).toEqual(end);
  });
});

describe('line shapes on screen', () => {
  const size = { width: 400, height: 200 };
  // 1 day = 1 px from 1 March; 1 price unit = 1 px, downwards from 200.
  const project = ({ time, price }) => ({ x: (Date.parse(time) - Date.parse('2026-03-01')) / 86_400_000, y: 200 - price });
  const line = (type) => ({ id: 'x', type, points: [{ time: '2026-04-20', price: 100 }, { time: '2026-06-09', price: 125 }] });

  it('draws a trend line between its two ends', () => {
    expect(drawingShape(line('trend-line'), project, size)).toEqual({
      from: { x: 50, y: 100 }, to: { x: 100, y: 75 }, handles: [{ x: 50, y: 100 }, { x: 100, y: 75 }],
    });
  });

  it('carries an extended line to both edges', () => {
    const { from, to } = drawingShape(line('extended-line'), project, size);
    expect([from.x, from.y, to.x, to.y]).toEqual([0, 125, 400, -75]);
  });

  it('does not draw an extended line whose ends fall on one bar, and says which lines those are', () => {
    const extended = line('extended-line'); // 20 April to 9 June
    const oneBar = ({ price }) => ({ x: 50, y: 200 - price });
    expect(drawingShape(extended, oneBar, size)).toBeNull();
    expect(hitDrawing([extended], oneBar, size, { x: 50, y: 90 })).toBeNull();
    const [months, years] = [['2026-04-01', '2026-05-01', '2026-06-01'], ['2025-01-01', '2026-01-01', '2027-01-01']];
    expect(hasOneBar(extended, months)).toBe(false);
    expect(hasOneBar(extended, years)).toBe(true);
    // These still have something to show.
    expect(hasOneBar(line('trend-line'), years)).toBe(false);
    expect(hasOneBar(horizontal, years)).toBe(false);
  });

  it('draws a horizontal line across the chart, without end handles', () => {
    expect(drawingShape(horizontal, project, size)).toEqual({ from: { x: 0, y: 105 }, to: { x: 400, y: 105 }, handles: [] });
  });

  it('draws nothing while the chart cannot place the line', () => {
    expect(drawingShape(line('trend-line'), () => null, size)).toBeNull();
  });

  it('finds the line under the pointer, its ends first, and the top one of two', () => {
    const lines = [{ ...horizontal, id: 'under' }, { ...line('trend-line'), id: 'trend' }, { ...horizontal, id: 'top' }];
    expect(hitDrawing(lines, project, size, { x: 75, y: 90 })).toEqual({ id: 'trend', handle: null });
    expect(hitDrawing(lines, project, size, { x: 98, y: 78 })).toEqual({ id: 'trend', handle: null });
    expect(hitDrawing(lines, project, size, { x: 300, y: 107 })).toEqual({ id: 'top', handle: null });
    expect(hitDrawing(lines, project, size, { x: 300, y: 20 })).toBeNull();
    // Beyond the end of a trend line there is nothing to click.
    expect(hitDrawing([line('trend-line')], project, size, { x: 200, y: 25 })).toBeNull();
  });

  it('lets a drag move only the selected line, so panning or scrolling cannot change a saved one', () => {
    const lines = [horizontal, line('trend-line')];
    const at = (pointer, selectedId) => hitDrawing(lines, project, size, pointer, selectedId);
    const onLevel = { x: 300, y: 107 };
    const onEnd = { x: 98, y: 78 };
    for (const selectedId of [null, 'x', 'gone']) expect(at(onLevel, selectedId)).toEqual({ id: 'b', handle: null });
    for (const selectedId of [null, 'b', 'gone']) expect(at(onEnd, selectedId)).toEqual({ id: 'x', handle: null });
    expect(at(onLevel, 'b')).toEqual({ id: 'b', handle: 0 }); // moves as a whole
    expect(at(onEnd, 'x')).toEqual({ id: 'x', handle: 1 });
    expect(at({ x: 75, y: 90 }, 'x')).toEqual({ id: 'x', handle: null }); // between the ends
  });

  it('gives the selected line the pointer where another line covers it', () => {
    const lines = [{ ...line('trend-line'), id: 'under' }, { ...line('trend-line'), id: 'top' }];
    expect(hitDrawing(lines, project, size, { x: 98, y: 78 }, 'under')).toEqual({ id: 'under', handle: 1 });
    expect(hitDrawing(lines, project, size, { x: 98, y: 78 }, null)).toEqual({ id: 'top', handle: null });
  });
});

describe('names for the list of lines', () => {
  it('describes each kind by date and price', () => {
    expect(describeDrawing(trend)).toBe('Trend line, Mar 2, 2026 at 100.00 to Jun 1, 2026 at 120.50');
    expect(describeDrawing(horizontal)).toBe('Horizontal line at 95.00');
    expect(describeDrawing(intraday)).toMatch(/^Extended line, Dec \d+, .* at 1\.00 to /);
  });
});
