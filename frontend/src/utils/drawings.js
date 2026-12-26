import { formatBarTime, timeToLogical } from './chartData.js';
import { formatPrice } from './format.js';

// A drawing is `{ id, type, points: [{ time, price }] }`: one point for a
// horizontal line, two for the others. Times are chart times (see chartData.js).

export const DRAWING_TOOLS = [
  { value: 'trend-line', label: 'Trend', name: 'Trend line', points: 2 },
  { value: 'horizontal', label: 'Horizontal', name: 'Horizontal line', points: 1 },
  { value: 'extended-line', label: 'Extended', name: 'Extended line', points: 2 },
];
export const MAX_DRAWINGS = 50;

const LINE_REACH = 6; // px around a line that still count as a click on it
const HANDLE_REACH = 12;

const toolFor = (type) => DRAWING_TOOLS.find((tool) => tool.value === type);
const storageKey = (symbol) => `pg:drawings:v1:${symbol}`;

const isTime = (time) => (typeof time === 'string'
  ? /^\d{4}-\d{2}-\d{2}$/.test(time) && Number.isFinite(Date.parse(time)) : Number.isInteger(time));

const isDrawing = (line) => typeof line?.id === 'string' && Array.isArray(line.points) && isComplete(line)
  && line.points.every((point) => isTime(point?.time) && Number.isFinite(point.price) && point.price > 0);

/** The lines saved for a symbol. Anything that cannot be drawn is left out. */
export function loadDrawings(symbol) {
  try {
    const seen = new Set();
    return JSON.parse(localStorage.getItem(storageKey(symbol)))
      .filter((line) => isDrawing(line) && !seen.has(line.id) && seen.add(line.id))
      .slice(0, MAX_DRAWINGS);
  } catch {
    return []; // nothing saved, damaged, or storage is blocked
  }
}

export function saveDrawings(symbol, lines) {
  try {
    if (lines.length) localStorage.setItem(storageKey(symbol), JSON.stringify(lines.slice(0, MAX_DRAWINGS)));
    else localStorage.removeItem(storageKey(symbol));
  } catch {
    // Storage is full or blocked: the lines stay on screen until the page closes.
  }
}

export function isComplete(line) {
  return line.points.length === toolFor(line.type)?.points;
}

/** The line after one more click. `pending` is the unfinished line, or null. */
export function addPoint(pending, type, point) {
  if (pending?.type !== type) {
    return { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, type, points: [point] };
  }
  const [start] = pending.points;
  if (start.time === point.time && start.price === point.price) return pending;
  const line = { ...pending, points: [start, point] };
  return hasOneTime(line) ? pending : line;
}

/** The line with one end somewhere else; unchanged where it could not be drawn. */
export function moveHandle(line, handle, point) {
  const moved = { ...line, points: line.points.map((current, index) => (index === handle ? point : current)) };
  return hasOneTime(moved) ? line : moved;
}

// An extended line gets its slope from two different bars.
const hasOneTime = ({ type, points: [start, end] }) => type === 'extended-line' && start.time === end.time;

/** Whether an extended line cannot be drawn on this chart, because one bar covers both of its ends. */
export function hasOneBar({ type, points: [start, end] }, times) {
  return type === 'extended-line' && timeToLogical(start.time, times) === timeToLogical(end.time, times);
}

/**
 * Where a line runs on screen, or null where the chart cannot place it.
 * `project` turns `{ time, price }` into `{ x, y }`, or null.
 */
export function drawingShape(line, project, { width }) {
  const [start, end] = line.points.map(project);
  if (!start || (line.points.length > 1 && !end)) return null;
  if (line.type === 'horizontal') return { from: { x: 0, y: start.y }, to: { x: width, y: start.y }, handles: [] };
  const handles = [start, end];
  if (line.type !== 'extended-line') return { from: start, to: end, handles };
  if (start.x === end.x) return null; // one bar covers both ends, so there is no slope to extend
  const slope = (end.y - start.y) / (end.x - start.x);
  const yAt = (x) => start.y + slope * (x - start.x);
  return { from: { x: 0, y: yAt(0) }, to: { x: width, y: yAt(width) }, handles };
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function distanceToSegment(point, from, to) {
  const length = distance(from, to);
  if (!length) return distance(point, from);
  const along = ((point.x - from.x) * (to.x - from.x) + (point.y - from.y) * (to.y - from.y)) / length ** 2;
  const nearest = Math.min(1, Math.max(0, along));
  return distance(point, { x: from.x + nearest * (to.x - from.x), y: from.y + nearest * (to.y - from.y) });
}

/**
 * The line under the pointer: `{ id, handle }`, or null. `handle` is the point a
 * drag would move, or null. Only the selected line can be dragged, so a pan or a
 * swipe that starts on another line cannot change it. A horizontal line moves
 * wherever it is held.
 */
export function hitDrawing(lines, project, size, pointer, selectedId) {
  const shapes = lines.map((line) => ({ line, shape: drawingShape(line, project, size) }))
    .filter(({ shape }) => shape).reverse(); // the line drawn last is on top
  const endAt = ({ shape }) => shape.handles.findIndex((point) => distance(point, pointer) <= HANDLE_REACH);
  const isOn = ({ shape }) => distanceToSegment(pointer, shape.from, shape.to) <= LINE_REACH;

  const selected = shapes.find(({ line }) => line.id === selectedId);
  if (selected) {
    const handle = endAt(selected);
    if (handle >= 0) return { id: selectedId, handle };
    if (isOn(selected)) return { id: selectedId, handle: selected.line.type === 'horizontal' ? 0 : null };
  }
  const hit = shapes.find((item) => endAt(item) >= 0) ?? shapes.find(isOn);
  return hit ? { id: hit.line.id, handle: null } : null;
}

export function describeDrawing(line, timeZone) {
  const { name } = toolFor(line.type);
  if (line.type === 'horizontal') return `${name} at ${formatPrice(line.points[0].price)}`;
  const [start, end] = line.points.map((point) => `${formatBarTime(point.time, { timeZone })} at ${formatPrice(point.price)}`);
  return `${name}, ${start} to ${end}`;
}
