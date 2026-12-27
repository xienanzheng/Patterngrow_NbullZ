# Daily model job

On weekday evenings, GitHub Actions runs `run.py` (`.github/workflows/daily-models.yml`, 22:20 UTC, after the US close). For every symbol on any watchlist, or on those of the accounts in `OWNER_USER_IDS`, it:

1. forecasts the next 60 US trading days with TimesFM 2.5 and saves the median and 80% band to `model_forecasts`,
2. saves day 60 to `forecast_log` as `timesfm-2.5`, so it is graded later,
3. scores the last week's Yahoo headlines and saves the average to `news_sentiment`.

The website only reads these tables. The daily read also keeps the Supabase project awake.

## Set up

1. Run `backend/sql/features.sql`, `backend/sql/forecast_log_model_unique.sql` and `backend/sql/model_outputs.sql`, in that order, in the Supabase SQL editor. Each is safe to run again.
2. The repository needs two Actions secrets: `SUPABASE_URL` (a plain `https://` address with nothing after the host) and `SUPABASE_SERVICE_ROLE_KEY`. If other people can sign up, add a third, `OWNER_USER_IDS`: your user ID from Supabase (Authentication, Users), or several separated by commas. Then the job works only for those watchlists.
3. Start it once by hand: Actions, Daily models, Run workflow.

GitHub runs schedules only from the default branch, and pauses them in a public repository after 60 days without activity.

## Try it locally

Python 3.12. The first run downloads about 1.2 GB of models. This needs no secrets and saves nothing:

```
python -m pip install -r jobs/daily/requirements.txt
python jobs/daily/run.py --dry-run --symbols AAPL,MSFT
```

Tests need no network and no models. The trading-calendar comparison uses `node` and is skipped without it.

```
python -m unittest discover -s jobs/daily
```

## Rules

- **Dates.** `as_of` and `snapshot_date` are the exchange date of the last finished daily bar, never the day the job ran. A run on a holiday updates the same row.
- **Prices.** Closes are adjusted for splits, not dividends. A symbol is skipped if any close is under 0.01 or more than 5% of its bars have no close. Under 126 closes it gets a news score but no forecast.
- **Class shares.** `BRK.B` is requested as `BRK-B` and saved under both spellings.
- **Crypto.** Weekend and US holiday bars are left out, so one step is one trading day, as in the dates.
- **News score.** The average of P(positive) − P(negative) over distinct headlines, from −1 to +1. With fewer than 3 headlines the score is empty and only the count is saved. The times of the oldest and newest headline are saved too. If `news_sentiment` was made before they were, run `backend/sql/model_outputs.sql` again.
- **Failures.** One bad symbol does not stop the rest. The run fails if more than half the symbols fail, a table cannot be written, a model cannot load, or the watchlist comes back empty.
- **Slow hosts.** Prices get ten minutes in total and headlines five. Symbols not reached by then count as failed. Forecasts are saved before any headline is fetched.
- **Logs are public.** Outside `--dry-run`, print counts and fixed messages only: no tickers, addresses, keys or response bodies.

## Limits

- Yahoo's feed returns at most about 20 headlines. For a large company that is one or two days, not a week. Some are about other companies.
- Forecast dates follow the US calendar, so a foreign listing can be a few days out. One-off closures are not known in advance.
- TimesFM is pinned to 2.0.2 and one model revision, the pair that was tested on past prices. Changing either needs a new test. If you change a model revision, change the cache key in the workflow too.
