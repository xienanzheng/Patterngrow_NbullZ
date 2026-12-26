import { timeToLogical } from './chartData.js';
import { drawingShape, hitDrawing } from './drawings.js';

/**
 * Sets the mode of every pane's price scale: `price` for the first pane, `others` below it.
 * The chart also gives the mode set last, on any pane, to the panes added at the next
 * redraw. So no pane is left out, and `others` comes last.
 */
export function setScaleModes(panes, { price, others }) {
  panes.forEach((pane, index) => pane.priceScale('right').applyOptions({ mode: index === 0 ? price : others }));
}

// Series primitives for Lightweight Charts 5 (ISeriesPrimitive in its typings):
// shapes drawn by us on the chart's own canvas and scales.

/** Shades the area between `lower` and `upper` and keeps it inside the price scale. */
export class BandPrimitive {
  constructor({ color }) {
    this.color = color;
    this.points = [];
    this.views = [{ zOrder: () => 'bottom', renderer: () => ({ draw: (target) => this.draw(target) }) }];
  }

  attached({ chart, series, requestUpdate }) {
    Object.assign(this, { chart, series, requestUpdate });
  }

  /** `points` are `{ logical, lower, upper }`, left to right. */
  setPoints(points) {
    this.points = points.filter((point) => point.lower != null && point.upper != null);
    this.requestUpdate?.();
  }

  paneViews() {
    return this.views;
  }

  autoscaleInfo(from, to) {
    const visible = this.points.filter((point) => point.logical >= from && point.logical <= to);
    if (!visible.length) return null;
    return {
      priceRange: {
        minValue: Math.min(...visible.map((point) => point.lower)),
        maxValue: Math.max(...visible.map((point) => point.upper)),
      },
    };
  }

  draw(target) {
    if (this.points.length < 2) return;
    const timeScale = this.chart.timeScale();
    const edge = (side) => this.points.map((point) => [
      timeScale.logicalToCoordinate(point.logical), this.series.priceToCoordinate(point[side]),
    ]);
    const outline = [...edge('upper'), ...edge('lower').reverse()];
    if (outline.some((corner) => corner.includes(null))) return;
    target.useMediaCoordinateSpace(({ context }) => {
      context.beginPath();
      outline.forEach(([x, y]) => context.lineTo(x, y));
      context.closePath();
      context.fillStyle = this.color;
      context.fill();
    });
  }
}

const LINE_COLOR = '#fbbf24';
const SURFACE = '#18181b';

/** The user's lines, the line being drawn, and price labels for horizontal lines. */
export class DrawingsPrimitive {
  constructor() {
    this.state = { lines: [], times: [], selectedId: null, pending: null, pointer: null, interactive: true };
    this.views = [{ renderer: () => ({ draw: (target) => this.draw(target) }) }];
  }

  attached({ chart, series, requestUpdate }) {
    Object.assign(this, { chart, series, requestUpdate });
  }

  update(change) {
    this.state = { ...this.state, ...change };
    this.requestUpdate?.();
  }

  paneViews() {
    return this.views;
  }

  /** `{ time, price }` to pixels, also between bars and off screen. */
  project = ({ time, price }) => {
    const timeScale = this.chart.timeScale();
    const logical = timeToLogical(time, this.state.times);
    const first = timeScale.logicalToCoordinate(0);
    const second = timeScale.logicalToCoordinate(1);
    const y = this.series.priceToCoordinate(price);
    if (logical == null || first == null || second == null || y == null) return null;
    return { x: first + logical * (second - first), y };
  };

  size() {
    const { width, height } = this.chart.paneSize(0);
    return { width, height };
  }

  /** The line at a point in the price pane: `{ id, handle }`, or null. */
  find(pointer) {
    return hitDrawing(this.state.lines, this.project, this.size(), pointer, this.state.selectedId);
  }

  // The chart calls this on every pointer move, for the cursor.
  hitTest(x, y) {
    const hit = this.state.interactive ? this.find({ x, y }) : null;
    return hit && { externalId: hit.id, zOrder: 'normal', cursorStyle: hit.handle == null ? 'pointer' : 'grab' };
  }

  priceAxisViews() {
    return this.state.lines.filter((line) => line.type === 'horizontal').map((line) => {
      const [{ price }] = line.points;
      return {
        coordinate: () => this.series.priceToCoordinate(price) ?? -100,
        text: () => this.series.priceFormatter().format(price),
        textColor: () => SURFACE,
        backColor: () => LINE_COLOR,
      };
    });
  }

  draw(target) {
    const { lines, selectedId, pending, pointer } = this.state;
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const stroke = ({ from, to }) => {
        context.beginPath();
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();
      };
      const dot = ({ x, y }) => {
        context.beginPath();
        context.arc(x, y, 5, 0, 2 * Math.PI);
        context.fill();
        context.strokeStyle = SURFACE;
        context.lineWidth = 2;
        context.stroke();
      };
      const begin = (width, dash = []) => {
        Object.assign(context, { strokeStyle: LINE_COLOR, fillStyle: LINE_COLOR, lineWidth: width, lineCap: 'round' });
        context.setLineDash(dash);
      };

      for (const line of lines) {
        const shape = drawingShape(line, this.project, mediaSize);
        if (!shape) continue;
        const selected = line.id === selectedId;
        begin(selected ? 3 : 2);
        stroke(shape);
        if (selected) shape.handles.forEach(dot);
      }

      const start = pending && this.project(pending.points[0]);
      if (!start) return;
      const end = pointer && this.project(pointer);
      if (end) {
        begin(1.5, [6, 4]);
        stroke({ from: start, to: end });
      }
      begin(1.5);
      dot(start);
    });
  }
}
