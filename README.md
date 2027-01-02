# PatternGrow

Modernised full-stack workspace for the StockDashboard project. The legacy Streamlit app has been replaced with a React + Vite frontend and a Node.js + Express analytics API that integrate with Supabase for authentication, database, and storage. The repository matches Vercel's hybrid deployment model so the same codebase can be deployed locally or on Vercel with minimal configuration changes.

## Research workspace

Production: **https://trading.night-zone.com/research**. Cloudflare provides domain DNS; the frontend and API deploy through Vercel.

The public `/research` page shows daily prices and volume on the dashboard's chart, volume against the 20 sessions before, returns, volatility, ATR and drawdown, company figures and the data sources. It uses the dashboard's search, and a ticker that does not exist gets a "not found" message with similar ones. CSV downloads use the same bars as the calculations.

The terminal workspace adds a fixed six-fund market overview, indexed benchmark comparisons, rolling correlation, historical beta and tracking error. Comparisons align exchange session dates and never bridge an intervening missing or unmatched observation when calculating daily return pairs. At least 20 pairs are required for relationship statistics. All returns are native-currency price returns; fund proxies are not spot markets or total-return indexes.

Use `/` to focus symbol search. Save up to 12 research views in the current browser, or copy a URL that preserves the symbol, benchmark, period and active view. JSON research/comparison snapshots retain the actual returned data, source metadata, definitions and retrieval times; CSV exports retain currency and session-date provenance. Saved views are navigation presets, not frozen datasets or synced account data.

Provider outages return an unavailable state; generated sample prices are never silently substituted. Yahoo and Twelve Data failures are isolated, with `MARKET_DATA_PROVIDER` selecting the primary historical source. Public research runs without Supabase; authentication and account features remain unavailable until configured.

Use **Node.js 24 LTS** (`.nvmrc`), or a Node version accepted by `backend/package.json`. The upgraded test runner requires Node 22.12+ on its supported release lines.

```sh
# Terminal 1
cd backend
npm ci
npm run dev

# Terminal 2, from the repository root
cd frontend
npm ci
npm run dev
```

Open **http://localhost:5173/research**. Vite proxies `/api` to port 4000. Optional configuration templates are [backend/.env.example](backend/.env.example) and [frontend/.env.example](frontend/.env.example); copy them to `.env` in the corresponding directory when needed. Provider keys belong only on the backend.

The research read endpoints are `GET /api/analytics/research?symbol=AAPL&range=1y&interval=1d`, `GET /api/analytics/providers`, `GET /api/analytics/comparison?symbol=AAPL&benchmark=SPY&range=1y` (404 with `code: "SYMBOL_NOT_FOUND"` when either ticker does not exist), and `GET /api/analytics/overview`. Research responses use a bounded in-process 60-second cache with simultaneous-request deduplication; this is not a distributed provider quota system. Research and `/insights` contain at most the latest 5,000 bars; comparison is daily-only, up to two years and 520 bars per input, with truncation disclosed. Overview is a fixed universe with at most three concurrent history fetches and an independent 60-second summary cache.

`GET /api/analytics/search?q=apple` finds stocks, ETFs, indices and crypto by name or ticker (at most 8; `type` is `Stock`, `ETF`, `Index` or `Crypto`). A ticker nobody knows returns 404 with `code: "SYMBOL_NOT_FOUND"` on `/research`, `/history` and `/insights`; a period without any price, such as today for an index on a holiday, returns 404 with `code: "NO_PRICES"`, and provider trouble returns 503 with `code: "PROVIDER_UNAVAILABLE"`. `GET /api/analytics/news?symbol=AAPL` returns up to 20 headlines from Yahoo Finance's public feed, no key needed, with `status` `ok`, `empty` or `unavailable`; a failed feed is never reported as empty. US share classes use a hyphen, so `BRK.B` is read and returned as `BRK-B`; exchange suffixes such as `RY.TO` are left alone.

`GET /api/analytics/fundamentals?symbol=AAPL` returns company figures. Yahoo's company endpoint often refuses requests; then volume and price ranges come from the price history and, if `SEC_CONTACT` is set, trailing-twelve-month diluted EPS, revenue and net income come from the company's own 10-K and 10-Q reports at the US SEC. Net income is the company's own share of profit; when the reports do not tag that, it is the figure after preferred dividends, or else the one that includes minority interests. Market cap (price × shares outstanding) and P/E are worked out from both. `sources` names the origin of every figure present: `yahoo` (Yahoo's company endpoint), `sec`, or `derived` (calculated here from prices, or from prices and a filing). `filing` is the latest report used, with a link, and `reasons` says why a filed figure is blank. `filingsUnavailable: true` is added while the SEC cannot be read, when those figures are blank only for the moment. Figures stay blank rather than wrong: market cap, EPS and P/E after a stock split the filings predate, or when the price source does not report splits (Twelve Data); market cap when a filing gives no single share count, as with several share classes; per-share figures for a ticker with a class suffix such as `BRK-B` and for any ticker that is not the company's main share, judged by the SEC's order, the names and whether the filing counts one class of share; market cap, EPS and P/E when one share of the ticker may not be one ordinary share (see below); everything when the latest report is over 200 days past its period. Only companies that file 10-K and 10-Q reports and trade in US dollars are covered; for any other ticker, such as a fund or a foreign filer, `reasons` says so.

`currency` is the currency of the share price. `marketCapCurrency` differs from it when a price is quoted in hundredths (pence and pounds), and `financialCurrency` is the currency the company reports its accounts in, or `null` when that is not known. `averageVolumeWindow` says what `averageVolume` covers: `3 months` from Yahoo's company endpoint, or `30 sessions` before the latest one, worked out from the price history.

A US ticker can also be a depositary share that stands for several ordinary shares, or a subsidiary's listed note, while the filing counts ordinary shares. The SEC data does not mark either, so market cap, EPS and P/E are blank for a short list of known depositary shares (in `backend/utils/secFundamentals.js`), when the last 10-K says the public holds none of the shares, and when price × shares is over five times the value of the public's shares in that 10-K. This also blanks some ordinary shares: ones almost wholly held by one owner, ones listed too recently for the 10-K to give a value, and ones whose price has risen several times since. One gap remains: a depositary share that is not on the list can pass if it stands for only a few ordinary shares or if the filing gives no single share count. Its figures are then off by that ratio.

A local **read-only MCP server** provides historical observations, descriptive analytics, comparisons, market overview and provider configuration through the same service layer. See [MCP setup](backend/mcp/README.md) and the [product review, provider comparison and next milestones](docs/market-research-roadmap.md). No remote MCP endpoint or global client configuration is installed automatically.

## Project Layout

```
stock_dashboard/
├── frontend/              # React (Vite + Tailwind) SPA
│   ├── src/
│   │   ├── components/    # Auth, dashboard, watchlist, chart views
│   │   ├── hooks/         # Supabase auth, PKCE helpers
│   │   ├── lib/           # Shared client-only utilities
│   │   └── services/      # REST client for /api endpoints
│   └── package.json
├── backend/               # Node.js + Express server
│   ├── routes/            # /api/analytics and /api/watchlist routers
│   ├── utils/             # Supabase admin client & analytics helpers
│   ├── index.js           # Express entry (exported for Vercel)
│   └── package.json
├── vercel.json            # Combined frontend + backend deployment config
└── .env.example           # Shared environment variable template
```

## Getting Started (local development)

### 1. Environment variables

For account features, copy `backend/.env.example` to `backend/.env` and `frontend/.env.example` to `frontend/.env`, then fill in the corresponding values:

```
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=anon-public-key
SUPABASE_SERVICE_KEY=service-role-key
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=anon-public-key
VITE_API_BASE_URL=
ALLOWED_ORIGINS=http://localhost:5173
SEC_CONTACT=
```

- `SUPABASE_SERVICE_KEY` is required only by the backend for authenticated account features.
- `VITE_*` variables are consumed by the Vite dev server. Leave `VITE_API_BASE_URL` empty on your computer, because Vite passes `/api` on to the backend at port 4000.
- `SEC_CONTACT` (server only) turns on company figures from SEC filings. Without it, market cap, P/E, earnings and revenue are mostly blank. The SEC asks automated clients to say how to reach their operator, so set it to an e-mail address you read. It is sent to sec.gov in the `User-Agent` header and nowhere else; it is never logged or returned. Without it no request goes to the SEC. Keep the value out of the repository. The ticker list is cached for 24 hours and company figures for 12, with at most 5 requests a second, per server instance.
- The assistant uses the reader's own OpenAI or Google key, entered on its page. The server has none: anybody with an account could spend it. `OPENAI_API_KEY` and `GOOGLE_API_KEY` from an older setup are ignored and can be removed.

### 2. Install dependencies

```
cd frontend
npm install
cd ../backend
npm install
```

### 3. Run the stack locally

```
# Backend (port 4000)
cd backend
npm run dev

# Frontend (port 5173)
cd ../frontend
npm run dev
```

The React app proxies API requests to `http://localhost:4000/api/*` by default (configure via `VITE_API_BASE_URL`). Login with Supabase Google OAuth; the frontend forwards the Supabase session token to the backend for authenticated watchlist requests.

## Supabase configuration checklist

1. **Authentication** – enable Google OAuth and add local/Vercel redirect URLs.
2. **Watchlist table** – use the SQL below and keep RLS enabled:

   ```sql
   create table public.watchlists (
     id uuid default gen_random_uuid() primary key,
     user_id uuid not null references auth.users(id) on delete cascade,
     symbol text not null,
     inserted_at timestamptz default timezone('utc', now())
   );

   create index watchlists_user_symbol_idx on public.watchlists (user_id, symbol);

   alter table public.watchlists enable row level security;

   create policy "Users read their watchlist"
     on public.watchlists for select using (auth.uid() = user_id);

   create policy "Users manage their watchlist"
     on public.watchlists for insert with check (auth.uid() = user_id);

   create policy "Users remove their watchlist items"
     on public.watchlists for delete using (auth.uid() = user_id);
   ```

   Then run `backend/sql/user_preferences.sql` for the dashboard's saved settings (last stock, period, indicators). It changes nothing where that table exists. Without it the dashboard works on its defaults.

   After that, run `backend/sql/my_page.sql` for My page. It is safe to run again. Without it no prediction can be saved. The horizon, the strategy, the score weights and whether the second opinion is shown are not kept in the account, and "Since your last visit" always shows the alerts of the last seven days.

   Then run `backend/sql/broker_accounts.sql` for the Trading page. It needs the tables of `backend/sql/features.sql` ([below](#product-suite-setup-required)) and is safe to run again. Without it no broker can be connected and no order can be placed.

   Last, run `backend/sql/practice_accounts.sql` for the automatic strategy with pretend money. It is safe to run again. Without it the strategy cannot be started.

3. **Service key** – store the service-role key in Vercel / backend `.env` only.
4. **Sign-ups** – with Google sign-in on, anybody can make an account. If the site is only for you, sign in once yourself and then turn off new sign-ups (Authentication, Sign In / Providers, "Allow new users to sign up"). If others may join, set `OWNER_USER_IDS` to your user ID, on the server and as a repository secret. Then Telegram and the [daily job](jobs/daily) follow only your watchlist and alerts. Unset, they follow everybody's.

## Deployment on Vercel

1. Connect the repository to Vercel.
2. Set the following environment variables in the project settings:

   - `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (public: they are built into the page, which needs a new deployment after a change; without them nobody can sign in)
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_KEY` (secret, for **Production only**: it reads and writes every table, and a preview would run any branch with it. Previews then work without accounts)
   - `CRON_SECRET` (secret, for Production: a long random text, for the scheduled alerts and the daily summary)
   - `SEC_CONTACT` (server only: needed in practice for market cap, P/E, earnings and revenue, because Yahoo mostly refuses its company endpoint; without it the card says that reports are not switched on)
   - optional, server only: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `OWNER_USER_IDS`, `METADATA_ADMIN_USER_IDS`, `POLYGON_API_KEY`
   - for the Trading page, server only and for **Production only**: `BROKER_ENCRYPTION_KEY` (secret), `BROKER_OWNER_IDS`, `LIVE_ORDERS`, `ORDER_MAX_USD`, `ORDER_DAILY_MAX_USD`, `IBKR_DRAFTS`, `IBKR_DRAFT_SCOPES`. Do not set them all at once: [Setting up the brokers](docs/broker-setup.md) says what each one does and in which order to switch things on

   Loading a long watchlist can take up to 25 seconds, so the function's maximum duration (Settings, Functions) must be 30 seconds or more. With brokers it must be 120 seconds or more, because an order may wait for a slow broker.

3. Run the scripts of the [checklist](#supabase-configuration-checklist) before a new version goes live, also on a site that is live already. For My page and the brokers these are `backend/sql/user_preferences.sql`, `backend/sql/my_page.sql` and `backend/sql/broker_accounts.sql`, in this order. The version before them keeps working on the new tables. The other way round, no prediction can be saved and no order can be placed until the scripts have run, not even in a practice account that is connected already.
4. Vercel detects `vercel.json` and builds the frontend via `frontend/package.json`. The backend is exposed as serverless functions mounted under `/api/*`.
5. Add OAuth redirect URLs to Supabase for the deployed domain (e.g., `https://your-vercel-app.vercel.app/*`).

## API security

- `POST /api/analytics/chat` requires a verified Supabase bearer token. Shared metadata writes (`metadata/manual`, `metadata/csv`) additionally require a user ID in `METADATA_ADMIN_USER_IDS` or a trusted `app_metadata.role=admin`; user-editable `user_metadata` never authorizes these writes.
- Assistant requests are limited to 8,000 prompt characters, 800 output tokens and a 25-second provider deadline. Summaries describe evidence and uncertainty rather than giving buy/sell instructions. It needs the reader's own key in the request (`apiKey`) and never uses one of the server. Provider errors are sanitized.
- `vercel.json` sends a Content-Security-Policy with every answer: scripts only from the site itself, no frames around it. `connect-src` allows any `https:` address, because the accounts service and `VITE_API_BASE_URL` are settings. The local dev server does not send it, so test a new outside script or image on a preview.
- All `/api/analytics/*` routes are rate-limited to 300 requests/min per IP (opening one stock makes about seven); `/insights` is additionally capped at 60/min per IP and `/chat` at 20 requests/hour per user (limits are per serverless instance — best-effort cost bounds).
- Read endpoints (`search`, `quote`, `history`, `news`, `insights`, `metadata` GET, `evaluate`) stay public. `accountability`, `second-opinion` and `news-sentiment` need sign-in. The daily job works for every watchlist, so what it saved for a ticker is shown only to a person with that ticker on their own watchlist; for others `status` is `missing` and `accountability` leaves out `timesfm-2.5`.

## Analytics & forecasting

- **One basis for every model** (`MODEL_BASIS` in `backend/utils/computeSignals.js`): the signal score and the forecast always read one year of daily prices, whatever range the chart shows. The dashboard, watchlist scan, alerts and daily summary share it, so with the default weights a stock has one score everywhere. `/insights` returns it as `modelBasis: { range, interval, bars, asOf, priceDate, lastClose, source, quality, recentCloses }`; `priceDate` is the exchange day of the last price, and `recentCloses` holds `{ date, close }` for the last 15 finished days, which is how the page finds a second opinion saved before a stock split. With fewer than 34 daily prices, when the MACD signal line does not exist yet, there is no score (`label: "Not enough history"`, `insufficientData: true`). A forecast needs 126 finished days.
- **Forecast** (`backend/utils/predictions.js`): one model, `steady`. It keeps the last price as `value` on all 60 trading days and gives a 68, 80 and 95% range around it, from how much the stock has been moving. In a [test on 112 stocks](docs/forecast-test.md) nothing beat assuming that the price stays put, so the forecast names no direction, and texts give the range and never its middle: "80% range in 60 trading days: $90.00 to $112.00". A session still trading sets the last price but is not measured. `/insights` returns `forecast` (empty without enough history) and `forecastInputs: { validCloseCount, requiredCloseCount, holidaysKnown }`: the finished days there are, the 126 needed, and whether the dates allow for the exchange's holidays. The older models `drift`, `ar`, `montecarlo`, `simple`, `arima`, `holt` and `prophet` are retired: a saved setting reads as `steady`, a `forecastModel` in a link is ignored, and rows already recorded keep their names. Dates skip weekends and, for US stocks and indices, the scheduled NYSE holidays (`backend/utils/tradingDays.js`, the same rule as `jobs/daily/run.py`). Other exchanges' holidays are not known here, so their dates count weekdays, can be a few sessions early, and are given as "about". Crypto has a price every day, so its dates count every day: 60 steps are 60 days, not twelve weeks.
- **Walk-forward evaluation** (`backend/utils/evaluation.js`, `GET /api/analytics/evaluate?symbol=&range=&indicator=&horizon=&folds=`): rolling-origin out-of-sample folds reporting MAE/RMSE/MAPE/directional accuracy for the forecast in use and two old methods, `drift` and `ar`, each with a `label`, plus a naive baseline, and out-of-sample strategy return vs. buy-and-hold (with 0.1% transaction costs + 0.05% slippage) including win rate and max drawdown. Each forecast is made from the 252 daily bars before it and the first one needs 126, so 4 folds of 10 days need 166. A forecast equal to the last price makes no direction call, so `directionalAccuracy` is `null` for `steady`, and its miss is that of the baseline. Days without a price are left out first, and `range=max` reads 100 years of daily bars. Surfaced in the Advanced Lab tab ("Evaluate Models").
- **Up/down model, not used** (`backend/utils/classifier.js`): only `/evaluate` still returns it, as `directional`. In a [test on 112 stocks](docs/forecast-test.md#the-updown-model) it was right 49% of the time, the same as always guessing up. It is a plain-JS logistic regression over lagged returns, RSI, MACD divergence, volatility, and volume ratio → probability the price is higher in 5 days. It learns from whole days only: a session still trading is left out, and so is a day whose price 5 days later is missing. Its accuracy on held-out days (`accuracy`, `testSamples`) always comes with the share of those days that ended in a rise (`baselineUpShare`): a model that does not beat always guessing the more common direction has shown no skill.
- **Ensemble classification** (`backend/utils/computeSignals.js`): a weighted vote across SMA/RSI/MACD/Bollinger/Stochastic/ADX, calculated independently from the supplied history and weights. Earlier labels are not inputs. Two-session confirmation applies to selected narrative conditions and RSI alerts, not to this classification. It normalizes omitted and explicit default weights identically and uses the same score, cleaned to 12 decimal places, for thresholds and display. Version `ensemble-conviction.v4` reads the shared basis above, calculates ADX with Wilder smoothing, waits for 34 closes, and casts no vote on a flat price, a tie or a range of zero; the backtest of the vote uses the same rule on every bar. It describes how the price has moved: in a [test on 112 stocks](docs/forecast-test.md#the-signal-score), those rated Buy did not reliably do better afterwards than those rated Sell. The response includes measurements, votes, normalized weights and contributions.
- **Bars before the chart**: `/insights` returns `warmup`, up to 60 priced bars from before `history` in the same shape, oldest first. Indicators, signals and the summary text are worked out from both, so they have settled by the first bar shown; nothing in `warmup` is drawn or counted. It is empty for `range=max` and when the earlier bars cannot be loaded or are more than two seconds later than the rest. An indicator stays `null` until it has its bars: RSI 15, MACD 26, its signal line 34, ADX 28, stochastic %D 16.
- **One VWAP rule** on the chart and in `indicatorSnapshots.vwap`: on intraday bars it starts again with each exchange day; on daily and longer bars it is a 14-bar rolling average and is named that. It is only drawn: no strategy follows it, so `simulation` is empty and the figures in `simulationSummary` are `null`.
- **Simulation realism** (`backend/utils/backtesting.js`): transaction costs, slippage, and optional stop-loss are modeled; the insights payload reports trade count, total costs paid and how signals size the holding (`simulationSummary.sizing`). A signal on the last bar before the chart is traded at the first open.
- Honest-by-design: none of this predicts the market reliably; the point of the evaluation harness is that every number ships with its out-of-sample track record instead of an in-sample illusion.

## Product suite (setup required)

The alerts, portfolio, and accountability features need two one-time steps:

1. **Supabase tables** — run `backend/sql/features.sql` in the Supabase SQL editor
   (creates `forecast_log`, `alerts`, `alert_events`, `positions`). It is safe to run again,
   and an existing database needs that once for `positions.updated_at`: until then an edited
   holding is saved but its split notice stays. `backend/sql/ticker_metadata_fund_symbols.sql`
   is only for an existing database: it renames `^SPY` and `^QQQ` in `ticker_metadata` to `SPY`
   and `QQQ`, or removes them where those already have a row. It stops with an error if another
   table has a foreign key to `ticker_metadata`. The separate
   `backend/sql/decision_log.sql` defines the daily-rating archive. The archive
   reader reports missing or unreadable tables as unavailable, not empty history.
2. **`CRON_SECRET`** — set this env var in Vercel so the weekday alerts cron
   and daily summary (`vercel.json` → `/api/alerts/run` at 22:00 and
   `/api/alerts/daily-summary` at 22:30 UTC, Mon–Fri, after the US close all year)
   can authenticate. Without it both endpoints reject everything.

Feature map:
- **Grounded assistant** — `/api/analytics/chat` accepts a `symbol`; the server injects live quote/indicators/conviction/forecast/news into the prompt.
- **Watchlist** — adding a ticker Yahoo does not know returns 404 with `code: "SYMBOL_NOT_FOUND"`; if Yahoo is down the ticker is still saved. `GET /api/watchlist/quotes` returns the latest price and change for up to 60 tickers, each with `status` `ok`, `not_found` or `unavailable`, cached for 5 minutes. `GET /api/watchlist/scan` ranks up to 60 tickers by signal score, lists unknown ones in `notFound`, and marks one with too little history `insufficientData`. Each row has `forecastRange: { days, lower, upper, lowerPercent, upperPercent }`, the end of the 80% range as prices and in percent from the last price (-10 is 10% below), or `null` without 126 finished days. A watchlist holds 60 tickers. For an older, longer one, both take the newest 60 and return `omitted`, the number left out. Both need sign-in and send at most 6 requests at once. A ticker saved as `BRK.B` and as `BRK-B` is one ticker, `BRK-B`, everywhere.
- **Forecast accountability** — `/insights` saves the standard 60-day forecast to `forecast_log` for signed-in visitors, whatever range or interval the chart shows: one row per symbol, model and price date (the exchange day of the last price used), replaced by a later one. It needs daily Yahoo prices without gaps. `recording.forecast.status` is `saved`, `failed`, `not_configured`, `not_eligible`, `sign_in_required`, or `auth_unavailable` when a sign-in was sent but could not be checked, or not within five seconds. A score made with custom weights is not saved with it. `prob_up` is no longer filled. The daily job saves its own forecasts as `timesfm-2.5`.
  `GET /api/analytics/accountability?symbol=` grades them. A forecast counts once its own target session has closed with a price (the next session with one if that day has none), each model once per price date. Saved prices are divided by the ratio of every later split, because Yahoo restates earlier prices. At least the newest 120 forecasts old enough to grade are read for each model by itself, those under a retired name (`drift`, `ar`, `montecarlo`, `holt`, `simple`, `arima`, `prophet`) included. The target date follows the calendar the forecast was made with: every day for crypto, but the US calendar for `timesfm-2.5`. The answer is `rows`, newest first, and `models: { [model]: { graded, bandHitRate, directionHitRate, upShare } }`: a good 80% range has a `bandHitRate` near 0.8, and `upShare` is what always saying "up" would have scored. A forecast equal to the last price makes no direction call: its `directionHit` is `null` and both direction figures leave it out, so for `steady` they are `null`. `note` says why nothing could be checked: the table cannot be read, or the prices came without their splits. Rows from before December 2026 carry the UTC day of the request, may come from other chart ranges, and are not a complete request history.
- **Second opinion and news sentiment** — `GET /api/analytics/second-opinion?symbol=` and `GET /api/analytics/news-sentiment?symbol=` read what the [daily job](jobs/daily) saved in the tables of `backend/sql/model_outputs.sql`. The first returns `{ symbol, status, model, asOf, lastClose, points }`, where `points` are 60 trading days of `{ date, value, lower, upper }` with an 80% range. The second returns `{ symbol, status, sentiment, articleCount, asOf, headlinesFrom, headlinesTo }` with `sentiment` from -1 to +1 and the times of the oldest and newest headline, which are `null` for scores saved before those were kept. `status` is `ok`; `stale` when the last price used is more than five trading days old, by the US calendar, so a weekend or holiday does not add to its age; `missing` when the job has not done the symbol, the symbol is not on your watchlist, or a table cannot be read; and, for news, `not_enough` below three headlines.
- **Classification audit** — the dashboard's “Explain this state” panel shows current calculation inputs and recording status. Authenticated `GET /api/analytics/recorded-history?symbol=AAPL` reads up to 60 existing daily-summary and forecast records per archive, with separate availability states and retention limitations. Daily ratings keep the first observation per symbol/UTC date; they are not written by dashboard page requests. Legacy archives lack full settings and source snapshots, so an exact past reversal cannot always be reconstructed. See the [classification audit](docs/market-research-roadmap.md#classification-consistency-and-recording-audit).
- **Alerts** — CRUD under `/api/alerts` (auth), rules: price above/below, confirmed RSI overbought/oversold, and the signal score turning from buy to sell or back (a neutral spell in between does not reset it). Events surface in the Alerts tab and, if `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set, on Telegram. The daily summary gives each stock's price, signal score, 80% range and last signal for the first 20 tickers, says how many more there are and which could not be loaded, and answers `sent: true` only if Telegram accepted it.
- **Ensemble weights** — `?weights={"sma":0.3,...}` on `/insights` and `/evaluate`; `indicator=ensemble` backtests the weighted vote as a strategy (±0.3 score crossings).
- **Portfolio** — `/api/positions` (auth) with live P&L and a same-period SPY benchmark. Each row has `splitNotice`: `null`, or a sentence when Yahoo lists a stock split after the holding was last saved. Shares are never changed automatically; saving an edit clears the notice. A price quoted in hundredths (London pence, Johannesburg cents, Tel Aviv agorot) is converted to the whole currency, and the cost per share is read in it too. A cost saved in pence before this was so makes the gain read about -99%: such a row has a `costNotice`, and you correct it once with Edit, dividing the cost by 100. `notFound` marks a ticker Yahoo does not know, and `summary.spyNote` says why there is no SPY return.
- **Trading page** — `/dashboard?tab=trading`, with `/api/broker` (auth): connect Alpaca, SnapTrade, moomoo or Interactive Brokers, see the accounts and holdings there, and send an order. An order goes out only after the reader has seen a preview from the broker and confirmed it, and at most once. If the broker gives no clear answer, the order is "not known" and is never sent a second time. At Interactive Brokers the site only saves a draft, which the reader submits there. Everybody may connect an Alpaca practice account. Real accounts are only for the user IDs in `BROKER_OWNER_IDS`, and real orders also need `LIVE_ORDERS=on`. The keys and sign-ins are stored sealed with `BROKER_ENCRYPTION_KEY`. See [Setting up the brokers](docs/broker-setup.md), also for practice brokers that run on your own computer.

- **Automatic strategy, pretend money** — on the Trading page, with `/api/practice` (auth, for the user IDs in `BROKER_OWNER_IDS`): `POST` starts it with the watchlist of that moment and a pretend $500, split equally; `DELETE` stops it and deletes its record. Vercel asks `GET /api/practice/run` with `CRON_SECRET` on weekdays after the US close. On the first trading day of a month it holds each stock whose last close of the month before is above the average of the last ten month-ends, and keeps the money of the others in cash. Trades are made at the close of that day and cost 0.1%. The same stocks, bought on the first day and kept, are shown next to it. Dividends, taxes and interest are not counted. The rule is in `backend/utils/practice.js`. It has no connection to a broker and never sends an order.

## Backend tests

```
cd backend
npm test   # vitest: auth, rate-limited routes, simulation, models, evaluation, classifier
```

`tests/setupSql.test.js` runs four of the SQL files in a real Postgres. It is skipped unless `PGLITE` is the path of [PGlite](https://pglite.dev)'s `dist/index.js`, which is not a dependency.

## Notes

- The Streamlit workspace has been removed. All analytics logic was translated to JavaScript (`backend/utils/computeSignals.js` and friends) and reused by the frontend through REST calls.
- The frontend retains client-side indicator overlays for responsive charting while the backend handles data retrieval, signal generation, forecasting, Supabase-authenticated watchlist CRUD, and a textual technical summary surfaced on the dashboard.
- The dashboard opens on My page: what is new since the last visit, the reader's own stocks, holdings, predictions and preferences, and the markets. The Stock tab shows one stock. Other tabs include an advanced backtesting lab and the "Mini NZ Assistant" AI chat (OpenAI/Gemini) powered by the `/api/analytics/chat` endpoint.
- `vercel.json` maps `/api/*` requests to the Express backend and serves the Vite build output from `frontend/dist`.
- **Metadata Explorer**: only the two administrator routes write to `ticker_metadata`; `/insights` shows what Yahoo knows about any other ticker without saving it. `/api/analytics/metadata` returns prototype/periphery scores, region rules, and facet tags (sector, region, market cap bucket, risk bucket, style factors). The tab lists these companies with filters; the scores were typed in by hand and are not shown. No extra env vars are required for this; data is bundled in `backend/utils/metadata.js`.

Have fun. :) 
