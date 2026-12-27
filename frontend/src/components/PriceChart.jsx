import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  createTextWatermark,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  TickMarkType,
} from 'lightweight-charts';
import {
  alignCompare,
  axisDecimals,
  barSummary,
  barTime,
  buildMarkers,
  chartHeight,
  chartPanes,
  chartTimes,
  describeView,
  forecastLine,
  formatBarTime,
  formatIntradayTick,
  headlineCounts,
  indicatorSeries,
  isIntraday,
  logicalToTime,
  moveView,
  toBars,
  viewChange,
} from '../utils/chartData';
import { BandPrimitive, DrawingsPrimitive, setScaleModes } from '../utils/chartPrimitives';
import { addPoint, describeDrawing, hasOneBar, isComplete, MAX_DRAWINGS, moveHandle } from '../utils/drawings';
import { formatChange, formatCompact, formatNumber, formatPrice } from '../utils/format';
import { SECOND_OPINION_NAME } from '../utils/secondOpinion';

const NONE = [];
const FONT = 'ui-sans-serif, system-ui, sans-serif';
const MAIN_COLOR = '#e4e4e7';
const COMPARE_COLOR = '#60a5fa';
const FORECAST = { label: 'Forecast', color: '#fbbf24', dash: 'dashed' };
const SECOND_OPINION = { label: SECOND_OPINION_NAME, color: '#d4d4d8', dash: 'dotted' };
const LINE_STYLES = { dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };
const PANE_LABELS = { volume: 'Volume', rsi: 'RSI 14', macd: 'MACD 12, 26, 9', stochastic: 'Stochastic 14, 3' };

const SCROLL = { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false }; // vertical swipes scroll the page
const SCALE = { mouseWheel: true, pinch: true, axisPressedMouseMove: true, axisDoubleClickReset: true };
const CHART_OPTIONS = {
  autoSize: true,
  layout: {
    attributionLogo: true,
    background: { type: ColorType.Solid, color: 'transparent' },
    textColor: '#a1a1aa',
    fontFamily: FONT,
    panes: { separatorColor: '#3f3f46', separatorHoverColor: 'rgba(251, 191, 36, 0.25)' },
  },
  grid: { vertLines: { color: '#1f1f23' }, horzLines: { color: '#1f1f23' } },
  crosshair: { mode: CrosshairMode.Normal },
  rightPriceScale: { borderColor: '#3f3f46', scaleMargins: { top: 0.08, bottom: 0.08 } },
  timeScale: { borderColor: '#3f3f46', minBarSpacing: 0.2, maxBarSpacing: 40, lockVisibleTimeRangeOnResize: true },
  localization: { locale: 'en-US' },
  handleScroll: SCROLL,
  handleScale: SCALE,
};


const extent = (values) => (values.length ? [Math.min(...values), Math.max(...values)] : null);

// Characters the longest value needs. The numbers in the legend keep this width, so
// its lines do not wrap differently, and move the chart, from one bar to the next.
const widest = (values, format) => Math.max(2, ...(extent(values) ?? []).map((value) => format(value).length));

function legendWidths(bars, dateOf) {
  const priced = bars.filter((bar) => bar.close != null);
  const changes = priced.slice(1).map((bar, index) => (bar.close / priced[index].close - 1) * 100);
  return {
    date: bars.length ? dateOf(bars.at(-1).time).length + 1 : 0,
    price: widest(priced.flatMap((bar) => [bar.low, bar.high]), formatPrice),
    change: widest(changes, formatChange),
    volume: 6, // 999.9M
  };
}

/** Everything the chart draws, worked out from the props. */
function buildModel({ history, warmup, interval, indicators, forecast, secondOpinion, signals, news, compare, chartType, symbol }) {
  const bars = toBars(history, interval);
  const timeZone = history.at(-1)?.exchangeTimezone ?? null;
  const comparePoints = compare ? alignCompare(compare.history, bars, interval) : NONE;
  // In % mode every line starts from its own first value, so an average or a
  // forecast would no longer sit where it belongs on the price.
  const comparing = comparePoints.some((point) => point.value != null);
  const lines = indicatorSeries(bars, indicators, { warmup: toBars(warmup, interval), interval }).map((line) => {
    const range = extent(line.points.map((point) => point.value));
    const decimals = line.pane === 'macd' && range ? axisDecimals(...range) : 2;
    const format = line.pane === 'price' ? formatPrice : (value) => formatNumber(value, decimals, { fixed: true });
    return { ...line, decimals, format, width: widest(range ?? [], format) };
  });
  const source = { history, bars, interval };
  const forecastPoints = comparing ? NONE : forecastLine(forecast, source);
  const secondPoints = comparing ? NONE : forecastLine(secondOpinion?.points, { ...source, made: secondOpinion });
  return {
    bars,
    interval,
    timeZone,
    chartType,
    symbol,
    panes: chartPanes(indicators),
    lines: comparing ? lines.filter((line) => line.pane !== 'price') : lines,
    linesHidden: comparing && (Boolean(forecast?.length || secondOpinion?.points.length) || lines.some((line) => line.pane === 'price')),
    forecast: forecastPoints,
    secondOpinion: secondPoints,
    compare: comparing ? { symbol: compare.symbol, points: comparePoints } : null,
    markers: buildMarkers({
      signals: signals.map(({ signal }, index) => ({ signal, time: barTime(history[index], interval) })),
      news,
      bars,
      timeZone,
    }),
    headlines: headlineCounts(news, bars, timeZone),
    times: chartTimes(bars, forecastPoints, secondPoints),
    widths: legendWidths(bars, (time) => formatBarTime(time, { interval, timeZone })),
    viewKey: `${symbol} ${interval} ${bars[0]?.time}`,
  };
}

const axisFormat = (decimals) => ({
  type: 'custom', formatter: (value) => formatNumber(value, decimals, { fixed: true }), minMove: 10 ** -decimals,
});

/** Gives the price axis the decimals that the prices in view need. */
function fitAxis(handle) {
  const { view, bars } = handle;
  const inView = view ? bars.slice(Math.max(Math.ceil(view.from), 0), Math.max(Math.floor(view.to) + 1, 0)) : bars;
  const range = extent(inView.flatMap((bar) => (bar.close == null ? [] : [bar.low, bar.high])));
  const decimals = range ? axisDecimals(...range) : handle.decimals; // only the forecast is in view
  if (decimals === handle.decimals) return;
  handle.decimals = decimals;
  handle.priceSeries.forEach((series) => series.applyOptions({ priceFormat: axisFormat(decimals) }));
}

/** Replaces every series on the chart. The chart itself, its size and its view stay. */
function drawModel(handle, model) {
  const { chart, layer } = handle;
  const keptView = handle.viewKey === model.viewKey && handle.moved ? handle.view : null; // read before it reacts to the emptied chart
  // Lowest pane first: the chart drops an emptied pane, but always keeps the last one left.
  [...chart.panes()].reverse().forEach((pane) => {
    [...pane.getSeries()].forEach((series) => chart.removeSeries(series));
  });

  const { bars, times, timeZone, interval } = model;
  const paneAt = (id) => model.panes.findIndex((pane) => pane.id === id);
  const priceSeries = [];
  handle.priceSeries = NONE; // the view can change while the new series are being added
  const addLine = ({ color, dash, thickness = 2, points, pane = 'price', ...options }) => {
    const series = chart.addSeries(LineSeries, {
      color,
      lineWidth: thickness,
      lineStyle: LINE_STYLES[dash] ?? LineStyle.Solid,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      ...options,
    }, paneAt(pane));
    series.setData(points);
    if (pane === 'price') priceSeries.push(series);
    return series;
  };

  let main;
  if (model.chartType === 'line') {
    main = addLine({
      color: MAIN_COLOR,
      points: bars.map(({ time, close }) => (close == null ? { time } : { time, value: close })),
      lastValueVisible: true,
      priceLineVisible: true,
    });
  } else {
    // Hollow when the price rose, filled when it fell: readable without the colours.
    main = chart.addSeries(CandlestickSeries, {
      upColor: 'rgba(16, 185, 129, 0)',
      borderUpColor: '#10b981',
      wickUpColor: '#10b981',
      downColor: '#ef4444',
      borderDownColor: '#ef4444',
      wickDownColor: '#ef4444',
    }, 0);
    main.setData(bars);
    priceSeries.push(main);
  }

  chart.addSeries(HistogramSeries, {
    color: '#71717a', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false,
  }, paneAt('volume')).setData(bars.map(({ time, volume }) => (volume == null ? { time } : { time, value: volume })));

  for (const { id, pane, color, dash, thickness, points, decimals } of model.lines) {
    const percent = pane === 'rsi' || pane === 'stochastic';
    const series = addLine({
      pane, color, dash, thickness, points,
      ...(pane === 'macd' ? { priceFormat: axisFormat(decimals) } : {}),
      ...(percent ? { autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) } : {}),
    });
    if (id === 'rsi') {
      [70, 30].forEach((level) => series.createPriceLine({
        price: level, color: '#71717a', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false,
      }));
    }
  }

  if (model.forecast.length) {
    const band = new BandPrimitive({ color: 'rgba(251, 191, 36, 0.14)' });
    const series = addLine({ ...FORECAST, points: model.forecast.map(({ time, value }) => ({ time, value })) });
    series.attachPrimitive(band);
    band.setPoints(model.forecast.map((point) => ({ ...point, logical: times.indexOf(point.time) })));
  }
  if (model.secondOpinion.length) {
    addLine({ ...SECOND_OPINION, points: model.secondOpinion.map(({ time, value }) => ({ time, value })) });
  }
  if (model.compare) addLine({ color: COMPARE_COLOR, points: model.compare.points, lastValueVisible: true });

  createSeriesMarkers(main, model.markers);
  main.attachPrimitive(layer);
  layer.update({ times });
  handle.main = main;

  chart.panes().forEach((pane, index) => {
    const { id, height } = model.panes[index];
    pane.setStretchFactor(height);
    if (!PANE_LABELS[id]) return;
    createTextWatermark(pane, {
      horzAlign: 'left',
      vertAlign: 'top',
      lines: [{ text: PANE_LABELS[id], color: '#a1a1aa', fontSize: 11, fontFamily: FONT }],
    });
  });
  setScaleModes(chart.panes(), {
    price: model.compare ? PriceScaleMode.Percentage : PriceScaleMode.Normal,
    others: PriceScaleMode.Normal,
  });
  chart.applyOptions({
    localization: { timeFormatter: (time) => formatBarTime(time, { interval, timeZone }) },
    timeScale: {
      timeVisible: isIntraday(interval),
      // null keeps the chart's own label, which is right for dates
      tickMarkFormatter: (time, type) => (typeof time === 'number'
        ? formatIntradayTick(time, timeZone, type >= TickMarkType.Time) : null),
    },
  });

  if (keptView) {
    chart.timeScale().setVisibleLogicalRange(keptView);
  } else {
    handle.viewKey = model.viewKey;
    resetView(handle);
  }
  Object.assign(handle, { bars, priceSeries, decimals: null });
  fitAxis(handle);
}

function resetView(handle) {
  handle.moved = false;
  handle.chart.panes().forEach((pane) => pane.priceScale('right').setAutoScale(true));
  handle.chart.timeScale().fitContent();
}

function Swatch({ color, dash }) {
  return (
    <svg width="16" height="8" aria-hidden="true" className="shrink-0">
      <line x1="0" y1="4" x2="16" y2="4" stroke={color} strokeWidth="2" strokeDasharray={{ dashed: '5 3', dotted: '2 2' }[dash]} />
    </svg>
  );
}

/** `width` is in characters; see legendWidths. */
function LegendItem({ label, color, dash, width, children }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {color ? <Swatch color={color} dash={dash} /> : null}
      <span className="text-zinc-400">{label}</span>
      <span className="inline-block text-zinc-100" style={{ minWidth: width ? `${width}ch` : undefined }}>{children}</span>
    </span>
  );
}

const pointAt = (points, time) => points.find((point) => point.time === time);

function Legend({ model, time, view }) {
  const { bars, interval, timeZone, compare, widths } = model;
  const bar = barSummary(bars, time);
  const at = bar?.time;
  const date = (value) => formatBarTime(value, { interval, timeZone });
  const change = bar?.changePercent ?? null;

  // Under the pointer inside the forecast; otherwise where the forecast ends.
  const ahead = ({ label, color, dash }, points) => {
    const text = ({ time: day, value, lower, upper }) => `${formatPrice(value)}${
      lower != null && upper != null ? ` (80% range ${formatPrice(lower)} to ${formatPrice(upper)})` : ''} on ${date(day)}`;
    const point = points.slice(1).find((item) => item.time === time) ?? points.at(-1);
    return point ? (
      <p className="text-zinc-100">
        <span className="mr-1.5 inline-flex items-center gap-1.5 text-zinc-400"><Swatch color={color} dash={dash} />{label}</span>
        {text(point)}
      </p>
    ) : null;
  };

  const compared = compare ? [
    { symbol: model.symbol, color: MAIN_COLOR, points: bars.map((item) => ({ time: item.time, value: item.close })) },
    { symbol: compare.symbol, color: COMPARE_COLOR, points: compare.points },
  ].map((item) => ({ ...item, change: viewChange(item.points, view.from, bars.findIndex((entry) => entry.time === at)) })) : NONE;

  return (
    <div className="space-y-1 text-xs">
      <p className="flex flex-wrap gap-x-3 gap-y-1">
        <span className="font-semibold text-zinc-100" style={{ minWidth: `${widths.date}ch` }}>{date(at)}</span>
        {['Open', 'High', 'Low', 'Close'].map((label) => (
          <LegendItem key={label} label={label} width={widths.price}>{formatPrice(bar?.[label.toLowerCase()])}</LegendItem>
        ))}
        <LegendItem label="Change" width={widths.change}>
          <span className={!change ? '' : change > 0 ? 'text-emerald-400' : 'text-red-400'}>{formatChange(change)}</span>
        </LegendItem>
        <LegendItem label="Volume" width={widths.volume}>{formatCompact(bar?.volume)}</LegendItem>
        {model.headlines.size ? <LegendItem label="Headlines" width={2}>{model.headlines.get(at) ?? '--'}</LegendItem> : null}
      </p>
      <p className="flex flex-wrap gap-x-3 gap-y-1">
        {compared.map((item) => (
          <LegendItem key={item.symbol} label={item.symbol} color={item.color} width={widths.date + 14}>
            {formatChange(item.change?.percent)}{item.change ? ` since ${date(item.change.from)}` : ''}
          </LegendItem>
        ))}
        {model.lines.map((line) => (
          <LegendItem key={line.id} label={line.label} color={line.color} dash={line.dash} width={line.width}>
            {line.format(pointAt(line.points, at)?.value)}
          </LegendItem>
        ))}
      </p>
      {ahead(FORECAST, model.forecast)}
      {ahead(SECOND_OPINION, model.secondOpinion)}
    </div>
  );
}

const CONTROL = 'min-h-10 shrink-0 rounded-md bg-zinc-800 px-3 text-xs font-semibold text-zinc-200 transition hover:bg-zinc-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8';

/**
 * Price, volume and oscillators on one time axis.
 *
 * - `history` and `signals` are the server's rows, one signal for each row.
 * - `warmup` are earlier rows that only settle the indicators; they are never drawn.
 * - `forecast` are points `{ date, value, lower, upper }` already spaced for
 *   `interval` (see forecastForInterval).
 * - `secondOpinion` is `{ asOf, lastClose, points }` with points of the same kind, or null.
 * - `compare` is `{ symbol, history }` or null.
 * - `tool` is a value from DRAWING_TOOLS, or null when not drawing.
 */
export default function PriceChart({
  history = NONE,
  warmup = NONE,
  interval,
  indicators = NONE,
  forecast = NONE,
  secondOpinion = null,
  signals = NONE,
  news = NONE,
  compare = null,
  chartType = 'candles',
  drawings = NONE,
  onDrawingsChange,
  tool = null,
  symbol,
  dimmed = false,
}) {
  const containerRef = useRef(null);
  const handleRef = useRef(null);
  const latest = useRef({});
  const summaryId = useId();
  const [hoverTime, setHoverTime] = useState(null);
  const [visible, setVisible] = useState(null);
  const [pending, setPending] = useState(null); // the line being drawn, after its first click
  const [selectedId, setSelectedId] = useState(null);

  const model = useMemo(
    () => buildModel({ history, warmup, interval, indicators, forecast, secondOpinion, signals, news, compare, chartType, symbol }),
    [history, warmup, interval, indicators, forecast, secondOpinion, signals, news, compare, chartType, symbol],
  );
  const selected = drawings.find((line) => line.id === selectedId) ?? null;
  const noValues = model.bars.length ? model.lines.filter((line) => !line.points.length).map((line) => line.label) : NONE;
  const notDrawn = model.times.length ? drawings.filter((line) => hasOneBar(line, model.times)).length : 0;

  // The chart's own event handlers live as long as the chart and read the newest props here.
  useEffect(() => {
    latest.current = { model, drawings, onDrawingsChange, tool, pending };
  });

  useEffect(() => {
    const container = containerRef.current;
    const chart = createChart(container, CHART_OPTIONS);
    const layer = new DrawingsPrimitive();
    // `moved` means the user zoomed or panned, so a redraw must keep their view.
    const handle = {
      chart, layer, main: null, bars: NONE, priceSeries: NONE, decimals: null, view: null, viewKey: null, moved: false,
    };
    handleRef.current = handle;
    let press = null;

    const locate = (event) => {
      const rect = chart.panes()[0].getHTMLElement()?.getBoundingClientRect();
      if (!rect) return { inside: false };
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      return { x, y, inside: x >= 0 && y >= 0 && x <= chart.timeScale().width() && y <= rect.height };
    };
    const anchorAt = ({ x, y }) => {
      const { times } = latest.current.model;
      const logical = chart.timeScale().coordinateToLogical(x);
      const price = handle.main?.coordinateToPrice(y);
      if (logical == null || price == null || !times.length) return null;
      const rounded = Number(price.toFixed(handle.decimals ?? 2));
      return rounded > 0 ? { time: logicalToTime(logical, times), price: rounded } : null;
    };

    const click = (at) => {
      const { tool: activeTool, pending: started, drawings: lines, onDrawingsChange: change } = latest.current;
      if (!activeTool) {
        const hit = layer.find(at);
        setSelectedId(hit?.id ?? null);
        if (hit) container.focus({ preventScroll: true }); // so the Delete key reaches it
        return;
      }
      const anchor = anchorAt(at);
      if (!anchor || lines.length >= MAX_DRAWINGS) return;
      const line = addPoint(started, activeTool, anchor);
      setPending(isComplete(line) ? null : line);
      if (isComplete(line)) change([...lines, line]);
    };

    const onPointerDown = (event) => {
      if (!event.isPrimary) handle.moved = true; // a second finger: pinch zoom
      if (!event.isPrimary || event.button !== 0 || event.target.closest('a')) return;
      const at = locate(event);
      press = { x: event.clientX, y: event.clientY, inside: at.inside, moved: false, drag: null };
      if (!at.inside || latest.current.tool) return;
      const hit = layer.find(at);
      if (hit?.handle == null) return;
      press.drag = { handle: hit.handle, line: latest.current.drawings.find((line) => line.id === hit.id) };
      chart.applyOptions({ handleScroll: false, handleScale: false });
    };
    const onPointerMove = (event) => {
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4) press.moved = true;
      if (press?.moved && !press.drag) handle.moved = true;
      if (!press?.drag && !latest.current.pending) return;
      const at = locate(event);
      const anchor = at.inside ? anchorAt(at) : null;
      if (!press?.drag) {
        layer.update({ pointer: anchor });
      } else if (press.moved && anchor) {
        press.drag.line = moveHandle(press.drag.line, press.drag.handle, anchor);
        layer.update({
          lines: latest.current.drawings.map((line) => (line.id === press.drag.line.id ? press.drag.line : line)),
        });
      }
    };
    const endPress = () => {
      const ended = press;
      press = null;
      if (ended?.drag) chart.applyOptions({ handleScroll: SCROLL, handleScale: SCALE });
      return ended;
    };
    const onPointerUp = (event) => {
      if (!event.isPrimary) return;
      const ended = endPress();
      if (ended?.inside && !ended.moved) {
        click(locate(event));
      } else if (ended?.drag) {
        const { drawings: lines, onDrawingsChange: change } = latest.current;
        setSelectedId(ended.drag.line.id);
        change(lines.map((line) => (line.id === ended.drag.line.id ? ended.drag.line : line)));
      }
    };
    const onPointerCancel = () => {
      if (endPress()?.drag) layer.update({ lines: latest.current.drawings });
    };
    const onWheel = () => { handle.moved = true; };
    // Holding the end of a line with a finger must not scroll the page.
    const onTouchMove = (event) => { if (press?.drag && event.cancelable) event.preventDefault(); };

    container.addEventListener('pointerdown', onPointerDown, true);
    container.addEventListener('wheel', onWheel, { capture: true, passive: true });
    container.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    chart.subscribeCrosshairMove(({ time, point }) => setHoverTime(point && time != null ? time : null));
    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (!range) return;
      handle.view = range;
      fitAxis(handle);
      setVisible(range);
    });

    return () => {
      container.removeEventListener('pointerdown', onPointerDown, true);
      container.removeEventListener('wheel', onWheel, true);
      container.removeEventListener('touchmove', onTouchMove, true);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      handleRef.current = null;
      chart.remove();
    };
  }, []);

  useEffect(() => {
    drawModel(handleRef.current, model);
  }, [model]);

  useEffect(() => {
    setPending(null);
  }, [tool, symbol]);

  useEffect(() => {
    handleRef.current.layer.update({
      lines: drawings, selectedId, pending, interactive: !tool, ...(pending ? {} : { pointer: null }),
    });
  }, [drawings, selectedId, pending, tool]);

  const deleteSelected = () => {
    if (!selected) return;
    onDrawingsChange(drawings.filter((line) => line !== selected));
    setSelectedId(null);
    containerRef.current.focus({ preventScroll: true });
  };

  const onKeyDown = (event) => {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
    const handle = handleRef.current;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (!selected) return;
      deleteSelected();
    } else if (event.key === 'Escape') {
      setPending(null);
      setSelectedId(null);
    } else if (event.key === '0') {
      resetView(handle);
    } else {
      const next = moveView(handle.view, event.key);
      if (!next) return;
      handle.moved = true;
      handle.view = next; // a held key can repeat before the chart reports the new view
      handle.chart.timeScale().setVisibleLogicalRange(next);
    }
    event.preventDefault();
  };

  const view = visible
    ? { from: Math.floor(visible.from), to: Math.ceil(visible.to) } : { from: 0, to: model.times.length - 1 };
  const shownTime = model.times.includes(hoverTime) ? hoverTime : null;

  return (
    <div aria-busy={dimmed} className={`transition-opacity ${dimmed ? 'opacity-50' : ''}`}>
      <Legend model={model} time={shownTime} view={view} />
      {/* Always one row, so the chart does not move when the first line is drawn. */}
      <div className="my-2 flex items-center justify-end gap-2">
        {drawings.length ? (
          <>
            <select
              aria-label="Selected line"
              value={selected?.id ?? ''}
              onChange={(event) => setSelectedId(event.target.value || null)}
              className={`min-w-0 max-w-56 flex-1 ${CONTROL}`}
            >
              <option value="">Select a line</option>
              {drawings.map((line) => (
                <option key={line.id} value={line.id}>{describeDrawing(line, model.timeZone)}</option>
              ))}
            </select>
            <button type="button" onClick={deleteSelected} disabled={!selected} className={CONTROL}>Delete line</button>
          </>
        ) : null}
        <button type="button" onClick={() => resetView(handleRef.current)} className={CONTROL}>Reset view</button>
      </div>
      <div
        ref={containerRef}
        role="group"
        aria-label={`${symbol} price chart`}
        aria-describedby={summaryId}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className={`price-chart peer w-full rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${tool ? 'cursor-crosshair' : ''}`}
        style={{ height: chartHeight(indicators) }}
      />
      <p className="mt-2 hidden text-xs text-zinc-300 peer-focus-visible:block">
        Arrow keys move the chart, + and − zoom, 0 resets the view.
      </p>
      {model.linesHidden ? (
        <p className="mt-2 text-xs text-zinc-400">Price averages, bands and forecasts are hidden while you compare.</p>
      ) : null}
      {noValues.length ? (
        <p className="mt-2 text-xs text-zinc-400">Not enough data for {new Intl.ListFormat('en-GB').format(noValues)} on this chart.</p>
      ) : null}
      {notDrawn ? (
        <p role="status" className="mt-2 text-xs text-zinc-400">
          {notDrawn === 1 ? '1 extended line is not drawn here, because both of its ends fall on the same bar.'
            : `${notDrawn} extended lines are not drawn here, because both ends of each fall on the same bar.`} Choose a shorter period to see {notDrawn === 1 ? 'it' : 'them'}.
        </p>
      ) : null}
      {compare && !model.compare && model.bars.length ? (
        <p role="status" className="mt-2 text-xs text-amber-200">{compare.symbol} has no prices for the dates on this chart.</p>
      ) : null}
      <p id={summaryId} className="mt-2 min-h-10 text-xs leading-relaxed text-zinc-400">
        {model.bars.length ? describeView({ ...model, ...view }) : ''}
      </p>
    </div>
  );
}
