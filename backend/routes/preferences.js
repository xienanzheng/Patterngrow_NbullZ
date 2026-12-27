import express from 'express';
import { normalizeSymbol } from '../utils/marketData.js';
import { FORECAST_MODEL, resolveForecastModel } from '../utils/predictions.js';
import { sendServerError } from '../utils/routeErrors.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { requireAuth } from '../utils/authMiddleware.js';
import { LOADABLE_SYMBOL } from '../utils/symbolSearch.js';

const router = express.Router();

router.use(requireAuth);

// Settings saved under a retired model read back as the one there is now.
const withCurrentModel = (row) => row && { ...row, forecast_model: resolveForecastModel(row.forecast_model) };

router.get('/', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('user_preferences')
      .select('last_symbol, last_range, selected_indicators, forecast_model, initial_capital')
      .eq('user_id', req.user.id)
      .single();

    if (error && error.code !== 'PGRST116') throw error;
    res.json({ preferences: withCurrentModel(data ?? null) });
  } catch (err) {
    sendServerError(res, err);
  }
});

router.put('/', async (req, res) => {
  try {
    const { lastSymbol, lastRange, selectedIndicators, forecastModel, initialCapital } = req.body ?? {};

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

    const { data, error } = await supabaseAdmin
      .from('user_preferences')
      .upsert(payload, { onConflict: 'user_id' })
      .select('last_symbol, last_range, selected_indicators, forecast_model, initial_capital')
      .single();

    if (error) throw error;
    res.json({ preferences: withCurrentModel(data) });
  } catch (err) {
    sendServerError(res, err);
  }
});

export default router;
