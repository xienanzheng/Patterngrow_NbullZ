import express from 'express';
import {
  backtestStrategy,
  hasClose,
  POSITION_SIZING,
  runBuyAndHoldSimulationDetailed,
  runTradingSimulationDetailed,
  sessionDate,
  STRATEGIES,
} from '../utils/backtesting.js';
import { maxDrawdownPct } from '../utils/evaluation.js';
import { fetchYahooHistory } from '../utils/marketData.js';
import { evaluateLimiter } from '../utils/rateLimits.js';
import { sendMarketDataError, sendServerError } from '../utils/routeErrors.js';

const router = express.Router();

// Each period loads the next longer range, so the indicators have settled before it starts.
// Yahoo answers `max` with monthly bars even when daily ones are asked for, so the two
// longest ask for a number of years instead.
const RANGE_TO_LOAD = {
  '1mo': '3mo', '3mo': '6mo', '6mo': '1y', '1y': '2y', '2y': '5y', '5y': '10y', '10y': '11y', max: '100y',
};

// First calendar date of a period that ends on `lastDate`.
function periodStart(lastDate, period) {
  if (period === 'max') return '';
  const months = parseInt(period, 10) * (period.endsWith('y') ? 12 : 1);
  const start = new Date(`${lastDate}T00:00:00Z`);
  const day = start.getUTCDate();
  start.setUTCMonth(start.getUTCMonth() - months);
  // 31 March less one month is the end of February, not 3 March.
  if (start.getUTCDate() !== day) start.setUTCDate(0);
  return start.toISOString().slice(0, 10);
}

function normalizeTrades(trades) {
  return trades.map((t) => ({
    type: t.type.toUpperCase(),
    date: t.date,
    price: t.price,
    changePct: t.pnlPct ?? null,
  }));
}

function buildResult(sim, capital) {
  const equity = sim.portfolio;
  const finalValue = equity.at(-1)?.value ?? capital;
  return {
    equity,
    trades: normalizeTrades(sim.trades),
    metrics: {
      finalValue,
      totalReturn: ((finalValue / capital) - 1) * 100,
      maxDrawdown: maxDrawdownPct(equity, capital),
    },
  };
}

router.post('/run', evaluateLimiter, async (req, res) => {
  try {
    const {
      symbol,
      benchmark = 'SPY',
      period = '1y',
      strategy = 'sma',
      initialCapital = 10000,
      stopLossPct = 0,
      takeProfitPct = 0,
    } = req.body ?? {};

    if (!symbol || typeof symbol !== 'string') {
      return res.status(400).json({ error: 'symbol is required' });
    }
    if (typeof benchmark !== 'string') {
      return res.status(400).json({ error: 'benchmark must be a string' });
    }
    const capital = Number(initialCapital);
    if (!Number.isFinite(capital) || capital <= 0) {
      return res.status(400).json({ error: 'initialCapital must be a positive number' });
    }

    if (!STRATEGIES.includes(strategy)) {
      return res.status(400).json({ error: `strategy must be one of: ${STRATEGIES.join(', ')}` });
    }
    if (!Object.hasOwn(RANGE_TO_LOAD, period)) {
      return res.status(400).json({ error: `period must be one of: ${Object.keys(RANGE_TO_LOAD).join(', ')}` });
    }

    const simOpts = {
      stopLossPct: Number(stopLossPct) > 0 ? Number(stopLossPct) / 100 : null,
      takeProfitPct: Number(takeProfitPct) > 0 ? Number(takeProfitPct) / 100 : null,
    };
    if (Number(stopLossPct) >= 100 || Number(takeProfitPct) >= 100) {
      return res.status(400).json({ error: 'stopLossPct and takeProfitPct must be less than 100' });
    }

    let loaded;
    try {
      loaded = await Promise.all([symbol, benchmark].map((ticker) => fetchYahooHistory(ticker.toUpperCase(), RANGE_TO_LOAD[period], '1d')));
    } catch (error) {
      return sendMarketDataError(res, error, 'Prices are unavailable. Please try again shortly.');
    }
    // Dated by the exchange's calendar, so the rows of the result agree with its `from` and `to`.
    const [target, bench] = loaded.map((history) => history.filter(hasClose).map((row) => ({ ...row, date: sessionDate(row), datePrecision: 'date' })));

    if (!target.length) {
      return res.status(422).json({ error: `No price data found for ${symbol}` });
    }
    if (!bench.length) {
      return res.status(422).json({ error: `No price data found for benchmark ${benchmark}` });
    }

    // Both start and end on a day when both have a price.
    const targetDates = target.map(sessionDate);
    const benchDates = bench.map(sessionDate);
    const inBench = new Set(benchDates);
    const common = targetDates.filter((date) => inBench.has(date));
    if (!common.length) {
      return res.status(422).json({ error: `${symbol} and ${benchmark} have no dates in common.` });
    }
    const to = common.at(-1);
    const firstDate = periodStart(to, period);
    const from = common.find((date) => date >= firstDate);

    const { signals } = backtestStrategy(target, strategy);
    const start = targetDates.indexOf(from);
    const end = targetDates.lastIndexOf(to) + 1;
    const targetSim = runTradingSimulationDetailed(
      target.slice(start, end), signals.slice(start, end), capital, { ...simOpts, priorSignal: signals[start - 1] },
    );
    const benchSim = runBuyAndHoldSimulationDetailed(
      bench.slice(benchDates.indexOf(from), benchDates.lastIndexOf(to) + 1), capital,
    );

    res.json({
      symbol: symbol.toUpperCase(),
      benchmarkSymbol: benchmark.toUpperCase(),
      strategy,
      period,
      from,
      to,
      sizing: POSITION_SIZING,
      target: buildResult(targetSim, capital),
      benchmark: buildResult(benchSim, capital),
    });
  } catch (err) {
    sendServerError(res, err);
  }
});

export default router;
