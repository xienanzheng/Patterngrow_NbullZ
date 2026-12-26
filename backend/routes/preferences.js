import express from 'express';
import { resolveForecastModel, SUPPORTED_MODEL_IDS } from '../utils/predictions.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { requireAuth } from '../utils/authMiddleware.js';

const router = express.Router();

router.use(requireAuth);

// Settings saved before a model was retired read back as the model that replaced it.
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
    res.status(500).json({ error: err.message });
  }
});

router.put('/', async (req, res) => {
  try {
    const { lastSymbol, lastRange, selectedIndicators, forecastModel, initialCapital } = req.body ?? {};

    const payload = {
      user_id: req.user.id,
      updated_at: new Date().toISOString(),
    };

    if (typeof lastSymbol === 'string' && lastSymbol.trim()) {
      payload.last_symbol = lastSymbol.trim().toUpperCase().slice(0, 10);
    }
    if (typeof lastRange === 'string' && lastRange.trim()) {
      payload.last_range = lastRange.trim();
    }
    if (Array.isArray(selectedIndicators)) {
      payload.selected_indicators = selectedIndicators;
    }
    const model = typeof forecastModel === 'string' ? resolveForecastModel(forecastModel.trim()) : null;
    if (SUPPORTED_MODEL_IDS.includes(model)) {
      payload.forecast_model = model;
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
    res.status(500).json({ error: err.message });
  }
});

export default router;
