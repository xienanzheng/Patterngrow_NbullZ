# StockDashboard Backend (Streamlit has been deprecated.)

Express-based API that mirrors the analytics previously implemented in Streamlit. The server exposes these route groups:

- `GET /api/analytics/*` – market data, signal generation, forecasting, and news headlines (see `routes/analytics.js`).
- `POST /api/analytics/chat` – lightweight proxy for OpenAI / Gemini used by the Mini NZ Assistant tab.
- `GET|POST|DELETE /api/watchlist` – authenticated watchlist CRUD via Supabase service role (`routes/watchlist.js`).
- `GET /api/home` – what is new since the last visit: alerts, and what the daily job saved for the user's own stocks (`routes/home.js`). A part that cannot be read is left out and named in `missing`.
- `GET /api/home/stocks` – price, usual day, 80% ranges and `splits` of up to 60 stocks on the watchlist, kept for 5 minutes.
- `POST /api/home/seen` – saves the time of this visit.
- `GET|POST /api/predictions` and `POST /api/predictions/:id/withdraw` – the user's own calls that a stock goes up or down (`routes/predictions.js`). `GET` marks the calls that are due. It returns the newest 200 as `rows`, how many are left out as `older`, and a `summary` that counts all of them.
- `GET|PUT /api/user/preferences` – the settings saved to the account (`routes/preferences.js`).
- `/api/practice` – the strategy that trades by itself with pretend money (`routes/practice.js`, rule in `utils/practice.js`). Needs sign-in and `sql/practice_accounts.sql`; `GET /api/practice/run` is for Vercel's scheduler.
- `/api/broker/*` – connected brokers, their accounts and holdings, and orders: preview, confirm, answer or decline a question of the broker, cancel (`routes/broker.js` and `brokers/`). Needs sign-in, `sql/broker_accounts.sql` and the settings in [Setting up the brokers](../docs/broker-setup.md).

The routes for My page, predictions and preferences need sign-in. Before `sql/my_page.sql` has been run, a call or a visit that cannot be saved is answered with 503 and `code: "NOT_SET_UP"`. `GET /api/predictions`, and `PUT /api/user/preferences` when it had to leave out a new setting, answer with `notSetUp: true`.

## Scripts

```
npm install   # install dependencies
npm run dev   # start in watch mode on http://localhost:4000
npm start     # production mode
npm run fake-brokers   # practice brokers on http://127.0.0.1:4010, see ../docs/broker-setup.md
```

Use Node.js 24 LTS. Public research and the MCP server work without Supabase. Set optional environment variables via `backend/.env` (see `.env.example`). Account features require:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_KEY`
- `SUPABASE_ANON_KEY` (optional fallback)
- `ALLOWED_ORIGINS` (comma separated list of allowed origins)

`SEC_CONTACT` turns on company figures from SEC filings (`utils/secFundamentals.js`); see the [main README](../README.md#1-environment-variables).

Historical data defaults to Yahoo Finance. Set `MARKET_DATA_PROVIDER=twelvedata` and `TWELVE_DATA_API_KEY` to select Twelve Data, with an isolated Yahoo fallback. The returned source always identifies the actual provider. Currency, feed latency, missingness and session completeness are not inferred from configuration. A history has one bar per session, week or month: the separate row Yahoo sends for the latest session is joined to the bar it belongs to. For `range=max` Yahoo is asked for 100 years, because with `max` it chooses its own bar size. From Twelve Data `1d` and `5d` are the last 1 and 5 exchange sessions. A price of 0 is read as missing. A Yahoo history also carries `splits: [{ date, ratio }]`; without it the splits are unknown, not absent.

`METADATA_ADMIN_USER_IDS` is a comma-separated allowlist of verified user IDs allowed to edit shared ticker metadata. Trusted `app_metadata.role=admin` also grants this specific permission. Without either, metadata writes are denied even to signed-in users.

Research endpoints: `GET /api/analytics/research` (symbol/range/interval), `GET /api/analytics/providers`, `GET /api/analytics/comparison` (symbol/benchmark/range; daily-only), and `GET /api/analytics/overview` (no arguments; fixed six-fund universe). All use public request rate limits. Research uses a bounded 60-second process-local cache; provider status reports configuration only, never keys or verified health. Comparison shares the research cache and limits each input to 520 daily observations and two years. Overview coalesces requests into one 60-second summary and caps concurrent history loads at three; individual failures are returned as unavailable rows. See [MCP setup](mcp/README.md) for the five read-only stdio tools.

When deployed on Vercel, the default export in `index.js` is used to mount the serverless function under `/api/*`.

## Classification history

`GET /api/analytics/recorded-history?symbol=AAPL` requires a verified bearer token and returns `Cache-Control: private, no-store`. It reads only existing `decision_log` and `forecast_log` rows, with at most 60 records per archive and independent five-second deadlines. Each archive reports `available`, `unavailable` or `not_configured`; an empty available archive is distinct from a failed read. The response exposes shared symbol observations, not account data, and performs no writes or recomputation.

The legacy daily-summary logger retains the first rating per symbol and UTC date, and writes none for a stock with too little history to score. Forecast logging replaces the row for the same symbol, price date and model (`snapshot_date`; the UTC day of the request in rows from before December 2026); `created_at` is not a last-replacement timestamp. Neither schema retains all calculation settings, source bars or methodology versions. These records cannot establish the exact cause of every past change. The chart's recomputed historical markers are a different dataset from recorded observations.

`/api/analytics/insights` reports forecast save status separately from daily-rating recording, and saves a forecast only for a signed-in user (`sign_in_required` otherwise, or `auth_unavailable` when the sign-in could not be checked). `GET /api/analytics/accountability?symbol=AAPL` grades the saved forecasts; see the [main README](../README.md#product-suite-setup-required). Its `conviction` includes calculation version, measurements, normalized weights, signed contributions and the score actually used for thresholds. This calculation is stateless with respect to earlier labels. See the [audit and remaining work](../docs/market-research-roadmap.md#classification-consistency-and-recording-audit).
