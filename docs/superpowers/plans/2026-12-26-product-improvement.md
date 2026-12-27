# PatternGrow Product Improvement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Open the dashboard, see the price and what changed, and be able to trust every number on it.

**Architecture:** Keep React + Vite and the single Express function. Replace the main Recharts price chart with TradingView Lightweight Charts, reorganise the dashboard around it, and make every model read the same one-year daily history. TimesFM 2.5 and news scoring run in a scheduled Python job that writes to Supabase; the site only reads the results.

**Tech Stack:** React 19, Vite 7, Tailwind 3, `lightweight-charts` 5.4.x, Express 4, Vitest 5, Supabase, GitHub Actions, Python 3.12 (`timesfm[torch]`, `transformers`).

**Spec:** the Contracts and Global Constraints below are the spec.

## Global Constraints

- Never show an invented number. Missing data is blank with a short reason, and an error is never shown as "no data".
- Copy is plain and short. Allowed wording for the score: **"Signal score"**, range −1 to +1, everywhere. Not "conviction", "historical indicator state" or "ensemble" in user-visible text. API field names stay as they are.
- The forecast band drawn on the chart and the band in the forecast card are the same 80% band.
- No live trading. Do not touch order placement beyond the label and confirmation in F4.
- No secrets, project references, e-mail addresses or personal data in the repository. It is public.
- New runtime dependency allowed: `lightweight-charts` only (frontend). None for the backend.
- Keep TradingView attribution on (`layout.attributionLogo: true`).
- Existing colours: zinc surfaces, amber accent, emerald up, red down. Up/down is never shown by colour alone (use + / − or an arrow).
- Every control is reachable by keyboard, has an accessible name and a visible focus ring, and is at least 40 px tall on phones.
- Tests: Vitest in `backend/tests`. Pure frontend helpers live in `frontend/src/utils/*.js` and are tested from `backend/tests/frontend*.test.js`, the pattern `researchWorkspace.test.js` already uses.
- The site must work before the new database tables exist: every reader of them returns `status: 'missing'`, never a 500.

## Contracts

- `GET /api/analytics/search?q=` → `{ query, results: [{ symbol, name, exchange, type }] }`, at most 8, stocks/ETFs/indices/crypto only.
- Unknown ticker on `/insights`, `/research`, `/history` → HTTP 404 `{ error: 'No stock found for "ZZZZQ". Check the ticker or search by company name.', code: 'SYMBOL_NOT_FOUND' }`. Provider trouble stays 503 with `code: 'PROVIDER_UNAVAILABLE'`.
- `GET /api/analytics/news?symbol=` → always 200: `{ symbol, status: 'ok'|'empty'|'unavailable', fetchedAt, news: [{ title, url, publishedAt, source, summary }] }`, newest first, at most 20.
- `GET /api/analytics/insights` → adds `modelBasis: { range: '1y', interval: '1d', bars, asOf }`. `forecast` and `conviction` always come from that basis; `history`, `signals`, `simulation`, `indicatorSnapshots`, `momentum` still follow the chart range.
- `GET /api/watchlist/quotes` (signed in) → `{ fetchedAt, rows: [{ symbol, price, changePercent, currency, asOf, status: 'ok'|'not_found'|'unavailable' }] }`.
- `GET /api/analytics/fundamentals` → existing fields plus `sources: { [field]: 'yahoo'|'sec'|'derived' }` and `filing: { form, periodEnd, filed, url } | null`. `filingsUnavailable: true` is added while the SEC cannot be read.
- `GET /api/analytics/second-opinion?symbol=` → `{ symbol, status: 'ok'|'stale'|'missing', model: 'timesfm-2.5', asOf, lastClose, points: [{ date, value, lower, upper }] }`.
- `GET /api/analytics/news-sentiment?symbol=` → `{ symbol, status: 'ok'|'not_enough'|'stale'|'missing', sentiment, articleCount, asOf }`, `sentiment` in −1..+1.
- URL state: `/dashboard?tab=overview&symbol=AAPL&range=1y`. URL beats saved preferences; preferences beat defaults.

## Review Focus

- A ticker with a share class (`BRK.B`) or foreign suffix (`RY.TO`): the first maps to `BRK-B`, the second is left alone.
- A stock listed a few weeks ago: price still draws; score and forecast say there is not enough history.
- Settings changed while a request is in flight: the old chart stays visible, dimmed, and the newest request wins.
- A company that split its stock after its last filing: market cap, EPS and P/E are blank, not off by the split ratio.
- A headline containing HTML, entities or a `javascript:` link: shown as plain text, and the unsafe link is dropped.

---

## Part 1 and 2, backend

### B1: Ticker errors, normalisation and search

**Files:** Modify `backend/utils/marketData.js`, `backend/utils/researchService.js`, `backend/routes/analytics.js`, `backend/utils/computeSignals.js`. Create `backend/utils/symbolSearch.js`. Test `backend/tests/symbolSearch.test.js`, extend `marketData.test.js`, `researchRoute.test.js`.

**Produces:** `normalizeSymbol(raw: string): string`, `class SymbolNotFoundError extends Error { status = 404; code = 'SYMBOL_NOT_FOUND' }` (both exported from `marketData.js`), `searchSymbols(q: string): Promise<Array<{symbol,name,exchange,type}>>`.

- [ ] Test: `normalizeSymbol(' brk.b ')` is `'BRK-B'`; `'RY.TO'`, `'^GSPC'`, `'BTC-USD'`, `'VOD.L'` are unchanged. Only a `.A` or `.B` suffix after 1–5 letters becomes a hyphen.
- [ ] Test: when Yahoo answers 404 for the chart and the fallback has no data, `fetchYahooHistory` rejects with `SymbolNotFoundError`; when Yahoo answers 500 or times out it does not.
- [ ] Test: `/research`, `/history` and `/insights` return the 404 contract for the first case and 503 with `PROVIDER_UNAVAILABLE` for the second. No upstream text or URL leaks.
- [ ] Test: `/search?q=apple` maps Yahoo's `v1/finance/search` answer to the contract, drops other instrument types, caps at 8, returns 400 for an empty or over-50-character query, and caches the same query for 10 minutes.
- [ ] Implement, run `npx vitest run`, commit.

### B2: News that works

**Files:** Modify `backend/utils/marketData.js` (`fetchNews`), `backend/routes/analytics.js`, `backend/utils/computeSignals.js`, `backend/utils/providerStatus.js`, `backend/utils/assistantContext.js` if it reads news. Create `backend/utils/news.js`. Test `backend/tests/news.test.js`.

**Produces:** `parseNewsFeed(xml: string): Article[]`, `getNews(symbol: string): Promise<{ status, fetchedAt, news }>`.

- [ ] Test: `parseNewsFeed` decodes entities and CDATA, strips tags, keeps only `http:`/`https:` links, drops items without a title or date, removes duplicate links, sorts newest first.
- [ ] Test: `getNews` reads `https://feeds.finance.yahoo.com/rss/2.0/headline?s=SYM&region=US&lang=en-US`, caches 15 minutes per symbol, shares one in-flight request, returns `unavailable` on failure (cached 1 minute) and `empty` when the feed has no items.
- [ ] Test: `/news` sends `Cache-Control: public, s-maxage=900, stale-while-revalidate=3600` for `ok`, and `no-store` for `unavailable`.
- [ ] `/insights` no longer fetches news. The Alpha Vantage news call is removed.
- [ ] Implement, run tests, commit.

### B3: One basis for every model

**Files:** Modify `backend/utils/computeSignals.js`, `backend/utils/indicators.js`, `backend/utils/predictions.js`, `backend/routes/watchlist.js`, `backend/routes/alerts.js`, `backend/routes/preferences.js`, `backend/utils/recordedHistory.js`, and `frontend/src/lib/indicators.js` only if it has its own ADX. Tests: extend `computeSignals.test.js`, `predictions.test.js`, `alertRules.test.js`; create `backend/tests/adx.test.js`.

**Produces:** `MODEL_BASIS = { range: '1y', interval: '1d' }` exported from `computeSignals.js`; `calculationVersion: 'ensemble-conviction.v3'`.

- [ ] Test: `computeSignals(sym, { range: '1d', interval: '5m' })` and `{ range: '3mo', interval: '1d' }` return identical `forecast`, `conviction` and `directional`, and `modelBasis.interval` is `'1d'`. Chart `history` still follows the request.
- [ ] Test: ADX uses Wilder smoothing (1/n), checked against a hand-computed 14-period series in the test. Existing behaviour on short or flat input (no crash, nulls) stays.
- [ ] Scan, alerts and the daily summary use `MODEL_BASIS`, so one stock has one score everywhere.
- [ ] Holt is retired: `FORECAST_MODEL_IDS` is `['drift', 'ar']`; `holt` and `prophet` map to `drift` in `LEGACY_MODEL_MAP`; a saved `holt` preference reads back as `drift`. Graded history rows with model `holt` still display.
- [ ] Monte Carlo drift: `meanReturn` is already the mean log return, so `predictions.js` must not subtract `0.5 * dailyVol ** 2` again. Test: with a seeded or stubbed random source and many paths, the median at day 60 is within 1% of `last * exp(60 * meanLogReturn)` for a series with 4% daily volatility (today it is about 5% too low).
- [ ] `directional` is `null` only when one year of daily history is genuinely too short.
- [ ] Implement, run tests, commit.

### B4: Alerts, recording and watchlist prices

**Files:** Modify `backend/utils/alertRules.js`, `backend/routes/alerts.js`, `backend/routes/analytics.js`, `backend/routes/watchlist.js`, `backend/utils/rateLimits.js`, `vercel.json`. Tests: extend `alertRules.test.js`, `recordingStatus.test.js`, `watchlistRoute.test.js`, `scanRoute.test.js`.

- [ ] Test: Buy → Neutral → Sell across three runs fires once, on Sell; Buy → Neutral → Buy never fires. `last_state` keeps the last non-neutral side.
- [ ] Test: `/insights` without a valid bearer token never calls `logForecastSnapshot` and reports `recording.forecast.status: 'sign_in_required'`; with one it records as today.
- [ ] Crons: alerts `0 22 * * 1-5`, daily summary `30 22 * * 1-5`, both after the US close all year.
- [ ] Telegram sending returns whether Telegram accepted the message, and the summary route's `sent` reports that. Alert text says "last price" rather than "closed at" unless the bar is from a finished session.
- [ ] Test: `/api/watchlist/quotes` meets the contract, handles up to 60 symbols with at most 6 requests at once, and marks an unknown ticker `not_found` without failing the rest. Results cached 5 minutes per symbol.
- [ ] Scan covers up to 60 symbols with at most 6 requests at once and returns `notFound: string[]`.
- [ ] `POST /api/watchlist` stores the normalised symbol and answers 404 `SYMBOL_NOT_FOUND` for a ticker Yahoo does not know. If Yahoo is down it still saves.
- [ ] Implement, run tests, commit.

### B5: Company figures from SEC filings

**Files:** Create `backend/utils/secFundamentals.js`. Modify `backend/utils/marketData.js` (`fetchFundamentals`), `backend/routes/analytics.js`, `README.md`. Test `backend/tests/secFundamentals.test.js`.

**Produces:** `getSecFundamentals(symbol, { price, splits }): Promise<{ marketCap, trailingEps, trailingPE, totalRevenue, netIncome, filing, reasons } | null>`, `trailingTwelveMonths(facts): number | null`.

- [ ] Runs only when `SEC_CONTACT` is set; it goes in the `User-Agent` sent to sec.gov and nowhere else. Unset → `null`, page unchanged.
- [ ] Test: `trailingTwelveMonths` = latest annual + current year-to-date − same period last year; equals the annual value right after a 10-K; `null` when a needed period is missing.
- [ ] Test: EPS uses `EarningsPerShareDiluted`; P/E is `null` when EPS ≤ 0; market cap uses `dei:EntityCommonStockSharesOutstanding` and is `null` when a filing reports several share classes.
- [ ] Test: a split dated after the filing leaves all per-share and share-count figures `null` with a reason.
- [ ] Ticker map cached 24 h, company facts 12 h, at most 5 requests per second.
- [ ] Implement, run tests, commit.

---

## Part 1, 2 and 3, frontend

### F1: Stop the page fighting the user

**Files:** Modify `frontend/src/components/Dashboard.jsx`, `frontend/src/hooks/useUserPreferences.js`, `frontend/src/components/MiniAssistant.jsx`, `frontend/src/services/api.js`. Create `frontend/src/components/MetadataExplorer.jsx`, `frontend/src/utils/dashboardState.js`. Test `backend/tests/frontendDashboardState.test.js`.

**Produces:** `parseDashboardUrl(search): { tab, symbol, range }`, `buildDashboardUrl(state): string`, `mergeInitialState({ url, preferences, defaults })`, `forecastForInterval(points, interval)`.

- [ ] Move the whole Metadata Explorer tab, with its state, into `MetadataExplorer.jsx`. No behaviour change except: the Market Cap filter works (compare case-insensitively with stored values) and the IPO slider applies on release.
- [ ] Preferences save only after they have loaded successfully. Test the pure decision `shouldSavePreferences({ loaded, applied })`.
- [ ] Changing settings keeps the last result on screen, dimmed, until the new one arrives. A new symbol clears the numbers but keeps the layout. The payload's `symbol` must match before anything is shown.
- [ ] Capital field applies on blur or Enter. Ticker field no longer loads on blur.
- [ ] Tab, symbol and range live in the URL; back and forward work. Test `parseDashboardUrl` with unknown tabs, bad symbols and bad ranges (each falls back).
- [ ] `getInsights` sends the access token.
- [ ] AI Assistant text: "Your key stays in this browser. Each question sends it through our server to the AI provider; we don't store it."
- [ ] Test: `forecastForInterval` returns `[]` for intraday, all points for `1d`, every 5th for `1wk`, every 21st for `1mo`.
- [ ] Build, lint, run tests, commit.

### F2: New price chart

**Files:** Create `frontend/src/components/PriceChart.jsx`, `frontend/src/utils/chartData.js`, `frontend/src/utils/chartPrimitives.js`, `frontend/src/utils/drawings.js`. Modify `Dashboard.jsx`, `frontend/package.json`. Delete `StockChart.jsx`. Test `backend/tests/frontendChartData.test.js`, `backend/tests/frontendDrawings.test.js`.

**Produces:** `<PriceChart history interval indicators forecast secondOpinion signals news compare chartType drawings onDrawingsChange tool symbol dimmed />`, `toBars(history, interval)`, `buildMarkers({ signals, news, bars })`, `loadDrawings(symbol)`, `saveDrawings(symbol, lines)`.

- [ ] One Lightweight Charts instance created once and removed on unmount. Panes: price, volume, then RSI, MACD and Stochastic when selected. All share one time axis and crosshair.
- [ ] Candles or line (toggle), SMA 20, Bollinger, VWAP, forecast line with an 80% band (custom primitive), optional second-opinion line in a different dash and colour.
- [ ] The price scale fits visible prices. It never starts at 0 unless the price is near 0.
- [ ] Hover legend: date, open, high, low, close, change %, volume and each active indicator. With no hover it shows the latest bar.
- [ ] Wheel and pinch zoom, drag to pan, a "Reset view" button. Page scroll on phones still works over the chart (vertical touch drag is left to the page).
- [ ] Markers for buy/sell signals and for days with headlines, each with its own toggle.
- [ ] Compare: a second symbol as a line, both rebased to % change over the visible range.
- [ ] Drawings: trend, horizontal and extended lines, anchored to time and price, saved per symbol in `localStorage` key `pg:drawings:v1:<SYMBOL>`, surviving range changes and reloads. Click selects; Delete key or a "Delete line" button removes; drag moves the ends.
- [ ] Test `toBars`: strictly ascending unique times, `YYYY-MM-DD` for daily and longer, seconds for intraday, bars with missing OHLC become whitespace points.
- [ ] Test drawings: round trip, corrupt storage returns `[]`, at most 50 per symbol.
- [ ] An accessible text summary of the visible range accompanies the canvas.
- [ ] Build, lint, run tests, commit.

### F3: Chart-first layout

**Files:** Modify `Dashboard.jsx`, `FundamentalsCard.jsx`, `RatingAuditPanel.jsx`, `RegimePanel.jsx`, `MarketResearchPanel.jsx`. Create `SymbolSearch.jsx`, `SettingsDrawer.jsx`, `ScoreCard.jsx`, `ForecastCard.jsx`, `NewsPanel.jsx`.

- [ ] Order: header with search → symbol, name, price, change → chart → beside it score, forecast and news (below on phones) → company figures → volume and risk → backtest and track record, collapsed.
- [ ] `SymbolSearch`: combobox on `/search`, 200 ms debounce, arrow keys, Enter, Escape, `/` to focus, recent symbols. Enter on an exact ticker works without waiting for results.
- [ ] Indicator choice, forecast model, weights and capital move into `SettingsDrawer`, opened by a button beside the chart. Focus is trapped and returned. Indicators do not change which strategy is simulated; that is its own labelled choice.
- [ ] `ScoreCard` shows label, score, what pushed it up or down in plain words, and when it was calculated.
- [ ] `ForecastCard` states the model, the 80% range, and its real track record from `/accountability`. It says the forecast uses one year of daily prices whatever the chart shows. On intraday views the chart says why no forecast is drawn.
- [ ] `NewsPanel` shows time, source and headline, with separate loading, empty and unavailable states and a retry.
- [ ] Not-found and provider-down show different messages. Not-found offers search results.
- [ ] Remove the "Prices delayed 15 min" footer claim, repeated "unverified" notes and the duplicate score cards. One line under the chart gives source and time of the last bar.
- [ ] Build, lint, run tests, commit.

### F4: Watchlist, other tabs and phones

**Files:** Modify `WatchlistTable.jsx`, `BrokerPanel.jsx`, `AdvancedBacktest.jsx`, `AlertsPanel.jsx`, `PortfolioPanel.jsx`, `Dashboard.jsx`, `App.jsx`, `MarketResearchPage.jsx`, `index.css`.

- [ ] Watchlist shows price, change and, after a scan, score; sortable by name, change and score. Unknown tickers are flagged with "Not found" and a "Find" action. Accepts names through `SymbolSearch`, and tickers such as `BTC-USD` and `^GSPC`. The Watchlist tab uses the full width; the dashboard shows a compact version.
- [ ] Trading: heading "Paper trade" only for a paper account; for a live account the order form is replaced with a line saying live orders are turned off. An order asks for confirmation showing side, quantity and symbol.
- [ ] Backtest results name the ticker and period they belong to and survive a tab switch.
- [ ] `/research` uses `SymbolSearch` and the not-found message, and drops repeated hedging lines.
- [ ] Tabs scroll into view on phones, use `role="tablist"`, and heavy tabs load on demand with `React.lazy`.
- [ ] No sideways page scroll at 390 px; tap targets at least 40 px high.
- [ ] Build, lint, run tests, commit.

---

## Part 4, second opinion and news sentiment

### P1: Tables, job and readers

**Files:** Create `backend/sql/model_outputs.sql`, `jobs/daily/run.py`, `jobs/daily/requirements.txt`, `jobs/daily/test_run.py`, `.github/workflows/daily-models.yml`, `backend/utils/modelOutputs.js`. Modify `backend/routes/analytics.js`, `backend/utils/accountability.js`. Delete `.github/workflows/supabase-keepalive.yml`. Tests `backend/tests/modelOutputs.test.js`, extend `accountability.test.js`.

- [ ] SQL, safe to run twice: `model_forecasts(symbol, as_of, model, last_close, points jsonb, generated_at, primary key (symbol, as_of, model))` and `news_sentiment(symbol, as_of, sentiment, article_count, model, generated_at, primary key (symbol, as_of))`. Row-level security on, no public policies; only the service key reads or writes.
- [ ] Job: weekdays 22:20 UTC and on demand. Reads distinct watchlist symbols, never prints them, forecasts 60 trading days with `google/timesfm-2.5-200m-pytorch` (log prices, context up to 1,024 bars, 10th/50th/90th percentiles), scores headlines from the last 7 days with `mrm8488/distilroberta-finetuned-financial-news-sentiment-analysis`, and upserts. One bad symbol does not stop the rest; the job fails if more than half fail.
- [ ] Model revisions and Python packages are pinned. Models are cached between runs.
- [ ] Sentiment = mean of (P(positive) − P(negative)) over distinct headlines. Fewer than 3 → `not_enough`.
- [ ] The job's daily reads keep the database awake, so the old keepalive, which overwrote the saved symbol, is deleted.
- [ ] The job writes its 60-day endpoint to `forecast_log` as `timesfm-2.5`. Accountability loads and summarises per model, so one model cannot crowd out another, and counts one forecast per price date.
- [ ] Readers: older than 5 trading days is `stale`; table absent or no row is `missing`.
- [ ] Commit.

### P2: Show them

**Files:** Modify `PriceChart.jsx` wiring, `ForecastCard.jsx`, `ScoreCard.jsx`, `api.js`. Create `frontend/src/utils/newsAdjustment.js`. Test `backend/tests/frontendNewsAdjustment.test.js`.

- [ ] "Second opinion (TimesFM)" toggle on the chart, off by default, remembered in this browser. The card says: "In testing it was about level with the built-in models, and no model beat assuming the price stays put."
- [ ] `withNews(score, sentiment)` = `clamp(score + 0.10 * sentiment, -1, 1)`, rounded to 3 places; `null` unless status is `ok`. Shown under the main score as "With news: +0.27 (news +0.04, 8 headlines)". The main score, alerts and backtests never use it.
- [ ] Commit.

---

## Part 5, calculation fixes

An independent audit recomputed every calculation on the site and a second reviewer tried to refute each reported error. 66 calculations were right and 76 reports were confirmed, some of them the same fault seen from two places. The IDs below refer to the audit notes, which stay outside this public repository; the person dispatching a task supplies them. Every fix gets a test with hand-checked numbers. Already covered on the server: IND-E1, IND-E13, FC-P1, FC-P2, FC-P6 (B3, B4).

### C1: Indicators and score wording

**Files:** `backend/utils/indicators.js`, `backend/utils/computeSignals.js`, `frontend/src/lib/indicators.js`, their tests.

- [ ] IND-E8, IND-E10: load earlier bars so indicators settle before the first bar shown, then show only the chosen range. MACD and ADX stay blank until they have enough bars.
- [ ] IND-E3: one shared VWAP rule. Intraday resets each exchange day; daily and longer is a 14-bar rolling average and is named that.
- [ ] IND-E4, IND-E5, IND-E7, MR-2: a missing price is never read as 0 in either copy.
- [ ] IND-E6, IND-E11: flat prices cast no vote; RSI with no losses is 100; stochastic %D waits for three values.
- [ ] IND-E12, IND-E15, IND-E17, IND-E18, IND-E9 (server text), MR-9: sentences say what was measured, in bars when bars are not days, and a withheld score is never written as "Neutral".

- [ ] Left from B3: delete the unused `calculateADX` from `frontend/src/lib/indicators.js`; `assistantContext.js` says a score was not calculated instead of "Neutral (score 0)".
- [ ] Left from C3: `computeConvictionScore` uses the exported `side()` so both score functions agree on a flat price; the dashboard simulation returns `POSITION_SIZING` and passes the signal before its first bar as `priorSignal`.

### C2: Forecast ranges, direction model and track record

**Files:** `backend/utils/predictions.js`, `classifier.js`, `accountability.js`, `tradingDays.js`, `backend/routes/analytics.js`, `backend/utils/assistantContext.js`, their tests. Runs after C4, which supplies `splits`.

- [ ] FC-P3, FC-P4: 68, 80 and 95% ranges all use `value * exp(+/- z * sigma * sqrt(h * (1 + h / T)))`, z = 0.994, 1.282, 1.960, with T the number of returns fitted.
- [ ] FC-P9: US forecasts skip NYSE holidays. The rule gives the same dates as `jobs/daily/run.py`.
- [ ] Port `us_market_holidays` from `jobs/daily/run.py`, including that a Saturday New Year's Day is not made up, and remove the skip from `test_agrees_with_the_site_across_holidays` in `jobs/daily/test_run.py`.
- [ ] `/evaluate` with `range=max` loads `100y`, as `backtests.js` does, because Yahoo answers `max` with monthly or quarterly bars. It drops rows without a close before the direction model sees them.
- [ ] FC-P8, FC-P14, FC-P16, FC-P24, FC-P20: one saved forecast per symbol, model and price date, on the shared basis, graded on its own target date only after that session closes; old enough forecasts are selected before any row limit.
- [ ] FC-P10, FC-P11: grading adjusts for splits after the forecast date and never grades against a missing price.
- [ ] FC-P21, FC-P22: the direction model leaves out an unfinished session and rows with no future price. The API returns the share of up days next to its accuracy.

- [ ] Left from B4: a failed sign-in check on `/insights` is reported as `auth_unavailable`, not `sign_in_required`. `docs/market-research-roadmap.md` describes the shared one-year basis and that forecasts are recorded only when signed in.

### C3: Backtests and portfolio

**Files:** `backend/utils/backtesting.js`, `backend/utils/evaluation.js`, `backend/routes/backtests.js`, `backend/routes/positions.js`, `backend/routes/broker.js`, their tests.

- [ ] BT-E1: strategy and benchmark cover the same dates; the response states `from` and `to`.
- [ ] BT-E2: position sizes stay, but a buy signal tops a holding up to its target weight and a holding under 1% of equity is closed. The response states the sizing in one sentence.
- [ ] BT-E3: win rate counts a completed round trip once, total proceeds against total cost; `null` when none is complete, plus `completedTrades`.
- [ ] BT-E4, IND-E14, BT-E9, FC-P12, BT-E18: rows without a valid close are dropped once, before anything uses them.
- [ ] BT-E6: stops and targets use the bar's open, low and high, fill at the open after a gap, and take the stop when both are touched. Bars without them fall back to the close.
- [ ] BT-E7: load the next longer range, settle the indicators on it, simulate only the chosen period.
- [ ] BT-E5: no SPY figure when no bar exists on or after the open date; future open dates are rejected.
- [ ] BT-E13: each position carries its currency, pence become pounds, and totals cover US dollars only with `excludedFromTotals` naming how many were left out.
- [ ] BT-E10, BT-E12, FC-P18, FC-P19: buy and hold has the same dates and costs as the strategy, and drawdown includes the starting capital.
- [ ] BT-E15: a failed broker request is reported, not shown as an empty list. BT-E16, BT-E17: flat prices give no signal, and a cross from exactly equal counts.

### C4: Market data

**Files:** `backend/utils/marketData.js`, `backend/utils/marketResearch.js`, `backend/routes/positions.js` (split notice only), their tests.

- [ ] Histories expose `splits: [{ date, ratio }]` from Yahoo's split events. Positions with a split after they were saved carry `splitNotice` (BT-E14); shares are never changed automatically.
- [ ] MR-4: two rows for the same session, week or month become one.
- [ ] MR-5, MR-6: average volume states its window; company accounts use their reporting currency.
- [ ] MR-11, MR-12: the backup provider returns 1 or 5 sessions rather than calendar days; a price of 0 is missing.
- [x] The full backend suite passes 20 times in a row. Test servers could be given a port another program held on 127.0.0.1; `tests/setup.js` now calls the IPv6 loopback.
- [ ] The ALL range returns the bars its label says: monthly, one per month. Yahoo currently answers with quarterly bars and two rows for the current month.
- [ ] Left from B4: `/watchlist/quotes` and `/scan` take symbols in a fixed order and return `omitted`, the number left out above 60.
- [ ] Left from B5: a ticker the SEC figures do not cover (fund, foreign filer, price not in US dollars) gives a short reason in `reasons`; the company's main share is not decided by list order alone.
- [ ] Left from C3, in `positions.js`: a crypto holding without a quote counts as unpriced, not as foreign; an open date after today in the exchange's own time zone is rejected.
- [ ] Left from B1 and B2: a search Yahoo rejects as invalid returns no results instead of 503; watchlist rows are read, recorded and listed under the normalised symbol, once.

### C5: What the page says

Done with F3 and F4, which own these files.

- [ ] IND-E2, IND-E16, MR-1, MR-3: volatility comes from the server's 20-day figure and is blank when bars are not daily.
- [ ] IND-E9, FC-P13: "Not enough history" replaces a neutral score or 0%.
- [ ] FC-P5, FC-P23, BT-E21: the shaded range is the 80% one and is labelled; calendar dates never shift by a day.
- [ ] FC-P7, FC-P15, FC-P17, BT-E20: accuracy is compared with always guessing the more common direction, the 80% range with 80%, and no claim of skill from 4 folds.
- [ ] BT-E2, BT-E8, BT-E11, BT-E13, BT-E14, BT-E19: sizing, "excludes dividends", currencies, split notice, and the ticker, dates and strategy behind each result are shown; VWAP offers no simulation.
- [ ] IND-E13, IND-E19, MR-5, MR-7, MR-8, MR-10, MR-13: alert wording, currency symbols, and one price formatter that never rounds a price of 1,000 or more to the nearest 10.
- [ ] Left from F1: no "ENSEMBLE" on screen; the Metadata Explorer finds BRK.B; a ticker that was not found is never saved as the last symbol; a link keeps its symbol and range through sign-in.
- [ ] Left from C3: BrokerPanel shows `errors.positions` and `errors.orders` instead of "No open positions" or "No recent orders"; the SPY caption reads "S&P 500 ETF return since the oldest holding in this gain".
- [ ] Left from B5: FundamentalsCard shows filed figures with their `reasons`, `filing` link and `sources`; the "unavailable" banner appears only when nothing was found.
- [ ] Left from F2: on 1D and 5D, headlines from before the open mark the first bar; an extended line whose ends fall on one bar is hidden on that range with a note; the legend keeps a fixed height while hovering; axis decimals follow the visible prices.
- [ ] Left from B4: signed-out visitors are told that recording needs sign-in; scan rows with `insufficientData` say "Not enough history".
- [ ] The news score says how many headlines it covers and their dates, because Yahoo returns at most 20, which can be a single day.

---

## Part 6, the more accurate forecast

Chosen by a test whose rules were written first. Methods were developed on 112 stocks up to 2021 and scored once on 112 other stocks, 6,720 forecasts from January 2022 to September 2026.

| Method | Average miss, 5 / 20 / 60 days | Price inside the 80% range |
|---|---|---|
| One-year trend continued (the site before) | 4.25% / 8.81% / 16.42% | 83 / 83 / 82% |
| Half of the four-year trend | 4.20% / 8.54% / 15.06% | 83 / 83 / 81% |
| Last price kept, new range (chosen) | 4.19% / 8.50% / 14.90% | 79 / 79 / 79% |

The gain over the old method is beyond chance for the price and for the range. Nothing beat "the price stays put", so the site gives a range and makes no claim about direction.

### A1: Server

**Files:** `predictions.js`, `computeSignals.js`, `evaluation.js`, `accountability.js`, `recordedHistory.js`, `assistantContext.js`, `backend/routes/{analytics,watchlist,alerts,preferences}.js`, `backend/mcp/` where they name a model, README files, tests. Create `docs/forecast-test.md`.

- [x] Model `steady` is the default and the only one offered, recorded and scanned. For h = 1..60, `value` is the last price and the 80% range is `value * exp(-/+ w(h))`, with
      `w(h) = max(0.001, 0.87 * sqrt(h) * sum(g_j * x_j) / sum(g_j))`, `g_j = 1 / (j + h)^2`, j = 1 for the newest day, then a running maximum over h.
      `x_j = ln(max(high, previous close, close, low) / min(high, previous close, close, low)) - 0.5 * ln(close / previous close)`; with no usable high or low, `x_j = 1.75 * |ln(close / previous close)| - 0.5 * ln(close / previous close)`.
      The 68 and 95% ranges scale `w` by 0.994 / 1.282 and 1.960 / 1.282.
- [x] Rows without a close above 0 are dropped first. An unfinished session sets the last price but is not one of the days x_j. Fewer than 126 finished days gives no forecast, with the "not enough history" reason.
- [x] Tests compare with fixed numbers from the reference Python version to 1e-9, on a calm, a volatile, a gapped and a flat series, one with missing highs, and one after a 90% fall. Every range is finite, above 0, ordered and never narrows with h.
- [x] Saved settings and links that say drift, ar, montecarlo, simple, arima, holt or prophet read as `steady`. Old rows in the record keep their names and still display and grade.
- [x] Monte Carlo and its cloud are deleted. Drift and AR stay only as comparisons in `/evaluate`, labelled "One-year trend (old method)" and "Autoregression (old method)", next to `steady`.
- [x] A forecast whose value equals the last price makes no direction call: its direction result is `null` and is left out of the direction rate. Range hits and size of miss are graded as before.
- [x] No text, summary, scan row, alert or assistant context calls the middle of the range a target or gives a 60-day return of 0%. They give the range: "80% range in 60 trading days: $90 to $112".
- [x] `docs/forecast-test.md` states the rules, both stock lists, the results above, and the limits: the stocks are ones still listed today; the 60-day range held 75 to 83% of prices depending on the year; no price-only method sees a crash coming.

### A2: Page

**Files:** `PriceChart.jsx`, `ForecastCard.jsx`, `SettingsDrawer.jsx`, `WatchlistTable.jsx`, `AdvancedBacktest.jsx`, `Dashboard.jsx`, `dashboardState.js`, text helpers, tests.

- [ ] The forecast-model choice is gone from the settings. The chart shades the 80% range around a level line at the last price, labelled "80% range".
- [ ] ForecastCard leads with the range: "In 60 trading days: $90 to $112", "8 times in 10, based on how much this stock has been moving", then the measured record. One line says: "This is a range, not a direction. In our test of 112 stocks, no method beat assuming the price stays put."
- [ ] The scan shows the range as minus and plus percentages instead of a 60-day return.
- [ ] The second-opinion text reads: "TimesFM, an AI model from Google. In testing it missed by slightly more than the main forecast (12.8% against 12.1% at 60 days)."
- [ ] Fields to use: `forecastInputs {validCloseCount, requiredCloseCount}` for "not enough history" (a stock can have a score and no forecast); scan rows' `forecastRange {days, lower, upper, lowerPercent, upperPercent}`; `label` on each `/evaluate` row; `directionHit`, `directionHitRate`, `upShare` and `directionalAccuracy` are `null` for `steady` and read as "no direction call", never as 0% or a miss.
- [ ] Nothing on the page shows `forecast[].value` or `priceTargets.base` as a forecast, a target or a 0.00% change. `forecastCloud`, `forecastVol` and the code that drew them are removed.
- [ ] Evaluate Models shows `steady` and "price stays put" as one row, because they are the same number.
- [ ] If a figure for the range is quoted, it is 79% of prices inside after 60 trading days, 75 to 83% depending on the year.
- [ ] The folded record header, the assistant's suggested questions and the help text no longer mention Drift, AR, Monte Carlo or a price target. Old rows in the record still show the retired model's readable name.

### A3: Say what the up/down estimate and the score are worth

Both were tested as they are, with the rule written first, on the 112 stocks kept aside, from January 2022 on.

| Tested | Result |
|---|---|
| "X% chance of a rise" (5 days), 14,000 forecasts | Right 49.0% of the time; always saying "up" was right 49.4%. When it said about 74%, prices rose 49% of the time. Brier score 0.277, worse than always saying 50% (0.250), beyond chance. |
| Signal score, 13,328 scores | Rank correlation with the next 60 days -0.003 [-0.023, +0.021]. Buy minus Sell +0.3% [-0.6, +1.5]. Within chance at 5, 20 and 60 days. |

**Files:** `assistantContext.js`, `computeSignals.js`, `accountability.js`, `backend/routes/{analytics,watchlist}.js`, `ForecastCard.jsx`, `ScoreCard.jsx`, `WatchlistTable.jsx`, `AdvancedBacktest.jsx`, text helpers, `docs/forecast-test.md`, README, tests.

- [ ] The chance of a rise is gone from the stock page, the scan, the assistant's context and new rows of the record (`prob_up` stays empty; the column stays). `/insights` and `/scan` no longer calculate or send it. `/evaluate` keeps it.
- [ ] Evaluate Models shows it under "Up/down model (not used)", with its record on this stock and: "In our test of 112 stocks since 2022 it was right 49% of the time, the same as always guessing up."
- [ ] ScoreCard has one line: "This describes how the price has moved. In our test of 112 stocks since 2022, stocks rated Buy did not reliably do better afterwards than stocks rated Sell." The assistant is told the same.
- [ ] `docs/forecast-test.md` gets a short section on each test: the rule, the table above, and that nothing was tuned.
- [ ] FundamentalsCard: when a reload fails and there are figures for the same symbol, they stay, dimmed, with "Company figures could not be refreshed. These are from the last time it worked." and the Try again button.
