import express from 'express';
import { DEFAULT_ENSEMBLE_WEIGHTS, STRATEGIES } from '../utils/backtesting.js';
import { normalizeSymbol } from '../utils/marketData.js';
import { FORECAST_MODEL, resolveForecastModel } from '../utils/predictions.js';
import { isNotSetUp, sendServerError, warnNotSetUp } from '../utils/routeErrors.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { requireAuth } from '../utils/authMiddleware.js';
import { LOADABLE_SYMBOL } from '../utils/symbolSearch.js';
import { HORIZONS } from '../utils/userPredictions.js';

const router = express.Router();

router.use(requireAuth);

const FIELDS = [
  'last_symbol', 'last_range', 'selected_indicators', 'forecast_model', 'initial_capital',
  'horizon_days', 'second_opinion', 'strategy', 'score_weights',
];

/**
 * A row for the browser. Every column is read and the known ones are picked, because a table from before
 * backend/sql/my_page.sql refuses the names of the newer ones.
 */
const toPreferences = (row) => row && {
  ...Object.fromEntries(FIELDS.map((field) => [field, row[field]])),
  // Settings saved under a retired model read back as the one there is now.
  forecast_model: resolveForecastModel(row.forecast_model),
};

const WEIGHT_NAMES = Object.keys(DEFAULT_ENSEMBLE_WEIGHTS);

/** Whether this is a weight from 0 to 100 for each indicator of the score and nothing else, with one above 0. */
const isWeights = (value) => Object.keys(value ?? {}).length === WEIGHT_NAMES.length
  && WEIGHT_NAMES.every((name) => typeof value[name] === 'number' && value[name] >= 0 && value[name] <= 100)
  && WEIGHT_NAMES.some((name) => value[name] > 0);

router.get('/', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('user_preferences')
      .select('*')
      .eq('user_id', req.user.id)
      .single();

    if (error && error.code !== 'PGRST116') throw error;
    res.json({ preferences: toPreferences(data ?? null) });
  } catch (err) {
    sendServerError(res, err);
  }
});

router.put('/', async (req, res) => {
  try {
    const {
      lastSymbol, lastRange, selectedIndicators, forecastModel, initialCapital, horizonDays, secondOpinion, strategy, scoreWeights,
    } = req.body ?? {};

    const payload = {
      user_id: req.user.id,
      updated_at: new Date().toISOString(),
    };

    const ticker = typeof lastSymbol === 'string' ? normalizeSymbol(lastSymbol) : '';
    if (LOADABLE_SYMBOL.test(ticker)) payload.last_symbol = ticker;
    if (typeof lastRange === 'string' && lastRange.trim()) {
      payload.last_range = lastRange.trim();
    }
    if (Array.isArray(selectedIndicators)) {
      payload.selected_indicators = selectedIndicators;
    }
    if (typeof forecastModel === 'string' && resolveForecastModel(forecastModel.trim()) === FORECAST_MODEL) {
      payload.forecast_model = FORECAST_MODEL;
    }
    if (typeof initialCapital === 'number' && initialCapital > 0) {
      payload.initial_capital = initialCapital;
    }

    // The settings whose columns come with backend/sql/my_page.sql.
    const added = {};
    if (HORIZONS.includes(horizonDays)) added.horizon_days = horizonDays;
    if (typeof secondOpinion === 'boolean') added.second_opinion = secondOpinion;
    if (STRATEGIES.includes(strategy)) added.strategy = strategy;
    if (isWeights(scoreWeights)) added.score_weights = scoreWeights;

    const save = (values) => supabaseAdmin
      .from('user_preferences')
      .upsert(values, { onConflict: 'user_id' })
      .select('*')
      .single();
    let { data, error } = await save({ ...payload, ...added });
    // The table does not have those columns yet. The other settings are still saved.
    const notSetUp = isNotSetUp(error);
    if (notSetUp) {
      warnNotSetUp(req, error);
      ({ data, error } = await save(payload));
    }
    if (error) throw error;
    res.json({ preferences: toPreferences(data), ...(notSetUp && { notSetUp }) });
  } catch (err) {
    sendServerError(res, err);
  }
});

export default router;
