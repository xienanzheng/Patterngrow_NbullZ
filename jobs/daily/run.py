"""Daily second opinion and news score for every watchlist symbol. See README.md.

The repository and its Actions logs are public. Outside --dry-run, print only counts,
table names and fixed messages: never a ticker, an address, a key or a response body.
"""
import argparse
import html
import http.client
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from functools import lru_cache
from typing import NamedTuple
from urllib.parse import quote
from zoneinfo import ZoneInfo

from defusedxml import ElementTree

CHART_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/{}?range=5y&interval=1d'
NEWS_URL = 'https://feeds.finance.yahoo.com/rss/2.0/headline?s={}&region=US&lang=en-US'

# The workflow's cache key holds the first eight characters of both revisions.
TIMESFM_REPO = 'google/timesfm-2.5-200m-pytorch'
TIMESFM_REVISION = '1d952420fba87f3c6dee4f240de0f1a0fbc790e3'
NEWS_REPO = 'mrm8488/distilroberta-finetuned-financial-news-sentiment-analysis'
NEWS_REVISION = 'ae0eab9ad336d7d548e0efe394b07c04bcaf6e91'
MODEL_ID = 'timesfm-2.5'

HORIZON = 60
MAX_CONTEXT = 1024
MIN_CLOSES = 126
MIN_PRICE = 0.01
MAX_MISSING = 0.05
QUOTE_DELAY = timedelta(minutes=20)  # some exchanges reach Yahoo 15 minutes late
NEWS_WINDOW = timedelta(days=7)
MIN_HEADLINES = 3
PRICE_SECONDS = 600  # for all symbols together; a healthy run needs about half a second each
NEWS_SECONDS = 300

TABLE_KEYS = {
    'model_forecasts': 'symbol,as_of,model',
    'forecast_log': 'symbol,snapshot_date,forecast_model',
    'news_sentiment': 'symbol,as_of',
}


class JobError(Exception):
    """A problem whose message is safe to print in a public log."""


def explain(error):
    return str(error) if isinstance(error, JobError) else type(error).__name__


# Trading calendar. The site's copy is backend/utils/tradingDays.js; test_run.py compares them.

def _nth_weekday(year, month, weekday, nth):
    first = date(year, month, 1)
    return first + timedelta(days=(weekday - first.weekday()) % 7 + 7 * (nth - 1))


def _good_friday(year):
    # Easter Sunday by the Meeus/Jones/Butcher method, less two days.
    a, b, c = year % 19, year // 100, year % 100
    h = (19 * a + b - b // 4 - (b - (b + 8) // 25 + 1) // 3 + 15) % 30
    l = (32 + 2 * (b % 4) + 2 * (c // 4) - h - c % 4) % 7
    m = (a + 11 * h + 22 * l) // 451
    month, day = divmod(h + l - 7 * m + 114, 31)
    return date(year, month, day + 1) - timedelta(days=2)


@lru_cache(maxsize=None)
def us_market_holidays(year):
    """Scheduled full-day NYSE closures. One-off closures cannot be known in advance."""
    def observed(month, day):
        actual = date(year, month, day)
        return actual + timedelta(days={5: -1, 6: 1}.get(actual.weekday(), 0))

    memorial = date(year, 5, 31)
    days = {
        _nth_weekday(year, 1, 0, 3), _nth_weekday(year, 2, 0, 3), _good_friday(year),
        memorial - timedelta(days=memorial.weekday()), observed(6, 19), observed(7, 4),
        _nth_weekday(year, 9, 0, 1), _nth_weekday(year, 11, 3, 4), observed(12, 25),
    }
    if date(year, 1, 1).weekday() != 5:  # a Saturday New Year's Day is not made up
        days.add(observed(1, 1))
    return frozenset(days)


def is_trading_day(day):
    return day.weekday() < 5 and day not in us_market_holidays(day.year)


def next_trading_days(after, count):
    days, day = [], after
    while len(days) < count:
        day += timedelta(days=1)
        if is_trading_day(day):
            days.append(day)
    return days


# Symbols and prices

def normalize_symbol(raw):
    """Same rule as normalizeSymbol in backend/utils/marketData.js: BRK.B -> BRK-B, RY.TO unchanged."""
    return re.sub(r'^([A-Z]{1,5})\.([AB])$', r'\1-\2', raw.strip().upper())


def group_symbols(raw_symbols):
    """{symbol to request: [every spelling to save it under]}, leaving out what cannot be a ticker."""
    groups = {}
    for raw in raw_symbols:
        own = (raw or '').strip().upper()
        if re.fullmatch(r'[A-Z0-9.^=-]{1,20}', own):
            symbol = normalize_symbol(own)
            groups.setdefault(symbol, {symbol}).add(own)
    return {symbol: sorted(groups[symbol]) for symbol in sorted(groups)}


class Prices(NamedTuple):
    as_of: date  # exchange date of the last finished bar
    closes: list  # adjusted for splits, oldest first


def parse_chart(body, now):
    try:
        result = json.loads(body)['chart']['result'][0]
        meta = result['meta']
        zone = ZoneInfo(meta['exchangeTimezoneName'])
        session_end = datetime.fromtimestamp(meta['currentTradingPeriod']['regular']['end'], zone)
        rows = list(zip(result['timestamp'], result['indicators']['quote'][0]['close'], strict=True))
    except (ValueError, KeyError, IndexError, TypeError):
        raise JobError('no usable price data') from None

    # Crypto trades every day. Keeping only trading days makes one bar one step of the forecast's dates.
    every_day = meta.get('instrumentType') == 'CRYPTOCURRENCY'
    today = now.astimezone(zone).date()
    bars = {}
    for stamp, close in rows:
        day = datetime.fromtimestamp(stamp, zone).date()
        finished = day < today or (day == session_end.date() and now >= session_end + QUOTE_DELAY)
        if not finished or (every_day and not is_trading_day(day)):
            continue
        if close is not None or day not in bars:
            bars[day] = close

    known = {day: float(close) for day, close in sorted(bars.items()) if close is not None}
    if not known:
        raise JobError('no usable price data')
    if (len(bars) - len(known)) / len(bars) > MAX_MISSING:
        raise JobError('too many missing days')
    if min(known.values()) < MIN_PRICE:
        raise JobError('a close under 0.01')
    return Prices(max(known), list(known.values()))


# Forecast

def load_timesfm():
    import numpy as np
    import timesfm

    model = timesfm.TimesFM_2p5_200M_torch.from_pretrained(
        TIMESFM_REPO, revision=TIMESFM_REVISION, torch_compile=False)
    model.compile(timesfm.ForecastConfig(
        max_context=MAX_CONTEXT, max_horizon=64, normalize_inputs=True, use_continuous_quantile_head=True,
        force_flip_invariance=True, infer_is_positive=False,  # log prices can be negative
        fix_quantile_crossing=True, per_core_batch_size=16))
    return lambda series: model.forecast(horizon=HORIZON, inputs=[np.array(one) for one in series])[1].tolist()


def forecast(histories, model):
    """For each history, 60 steps of (10th, 50th, 90th percentile) prices, or None if the model gave a bad number."""
    results = []
    for steps in model([[math.log(close) for close in closes[-MAX_CONTEXT:]] for closes in histories]):
        # Index 0 is the mean; 1 to 9 are the 10th to 90th percentiles.
        logs = [(step[1], step[5], step[9]) for step in steps]
        usable = all(-700 < low <= middle <= high < 700 for low, middle, high in logs)
        results.append([tuple(map(math.exp, step)) for step in logs] if usable else None)
    return results


def forecast_rows(name, prices, bands, now):
    """The model_forecasts row, and the forecast_log row holding its last point."""
    points = [
        {'date': str(day), 'value': round(middle, 6), 'lower': round(low, 6), 'upper': round(high, 6)}
        for day, (low, middle, high) in zip(next_trading_days(prices.as_of, HORIZON), bands, strict=True)
    ]
    last_close, end = round(prices.closes[-1], 6), points[-1]
    return (
        {'symbol': name, 'as_of': str(prices.as_of), 'model': MODEL_ID, 'last_close': last_close,
         'points': points, 'generated_at': now.isoformat()},
        {'symbol': name, 'snapshot_date': str(prices.as_of), 'last_close': last_close, 'forecast_model': MODEL_ID,
         'horizon': HORIZON, 'base': end['value'], 'lower': end['lower'], 'upper': end['upper']},
    )


# News

def parse_headlines(body, now):
    """{title: when it was published} for the last seven days, one per distinct title."""
    try:
        root = ElementTree.fromstring(body)  # defusedxml refuses entity declarations
    except (ElementTree.ParseError, ValueError):
        raise JobError('unreadable news feed') from None
    if root.tag != 'rss':
        raise JobError('unreadable news feed')

    titles = {}
    for item in root.iter('item'):
        title = ' '.join(html.unescape(item.findtext('title') or '').split())
        try:
            published = parsedate_to_datetime(item.findtext('pubDate') or '')
        except ValueError:
            continue
        if published.tzinfo is None:
            published = published.replace(tzinfo=timezone.utc)
        key = re.sub(r'\W+', ' ', title.casefold()).strip()
        if key and now - NEWS_WINDOW <= published <= now:
            titles.setdefault(key, (title, published))
    return dict(titles.values())


def label_positions(id2label):
    """Where 'positive' and 'negative' sit in the model's output, from its own config."""
    where = {str(label).lower(): int(position) for position, label in id2label.items()}
    if set(where) != {'negative', 'neutral', 'positive'}:
        raise JobError('the news model has unexpected labels')
    return where['positive'], where['negative']


def load_news_model():
    import torch
    from transformers import AutoModelForSequenceClassification, AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(NEWS_REPO, revision=NEWS_REVISION)
    model = AutoModelForSequenceClassification.from_pretrained(
        NEWS_REPO, revision=NEWS_REVISION, use_safetensors=True).eval()
    positive, negative = label_positions(model.config.id2label)

    def score(titles):
        scores = []
        for start in range(0, len(titles), 32):
            batch = tokenizer(titles[start:start + 32], padding=True, truncation=True, max_length=512, return_tensors='pt')
            with torch.inference_mode():
                chances = model(**batch).logits.softmax(dim=-1)
            scores += (chances[:, positive] - chances[:, negative]).tolist()
        return scores

    return score


def news_row(name, prices, scored, now):
    """`scored` holds (score, when it was published) for each headline."""
    scores, days = [score for score, _ in scored], [day for _, day in scored]
    enough = len(scores) >= MIN_HEADLINES
    return {'symbol': name, 'as_of': str(prices.as_of), 'sentiment': round(sum(scores) / len(scores), 4) if enough else None,
            'article_count': len(scores), 'first_headline': min(days).isoformat() if days else None,
            'last_headline': max(days).isoformat() if days else None, 'model': NEWS_REPO, 'generated_at': now.isoformat()}


# Network

class NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib would repeat the service key to wherever a redirect points."""

    def redirect_request(self, *_):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def request(url, body=None, headers=None):
    # Yahoo refuses Python's default User-Agent with HTTP 429.
    message = urllib.request.Request(url, data=body, headers={'User-Agent': 'daily-models/1.0', **(headers or {})})
    for wait in (0, 5, 10):
        time.sleep(wait)
        try:
            with OPENER.open(message, timeout=20) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            problem = f'HTTP {error.code}'
            if error.code != 429 and error.code < 500:
                break
        except (OSError, http.client.HTTPException):
            problem = 'no answer'
    raise JobError(problem)


class Database:
    """The few Supabase REST calls the job needs."""

    def __init__(self, url, key):
        url, key = url.strip(), key.strip()
        if not re.fullmatch(r'https://[A-Za-z0-9.-]+(:\d+)?/?', url):
            raise JobError('the SUPABASE_URL secret is missing or is not a plain https address with nothing after the host')
        if not key:
            raise JobError('the SUPABASE_SERVICE_ROLE_KEY secret is missing')
        self.base = f'{url.rstrip("/")}/rest/v1/'
        self.headers = {'apikey': key, 'Authorization': f'Bearer {key}'}

    def watchlist(self, owners=''):
        """The tickers of every watchlist, or of the accounts in `owners`, user IDs separated by commas."""
        ids = [part.strip() for part in owners.split(',') if part.strip()]
        if not all(re.fullmatch(r'[0-9a-fA-F-]{36}', user_id) for user_id in ids):
            raise JobError('the OWNER_USER_IDS secret is not a list of user IDs separated by commas')
        chosen = f'&user_id=in.({",".join(ids)})' if ids else ''
        symbols = []
        while True:  # the server caps a page, so read until one comes back empty
            page = json.loads(request(
                f'{self.base}watchlists?select=symbol&order=id{chosen}&limit=1000&offset={len(symbols)}', headers=self.headers))
            if not page:
                return symbols
            symbols += [row['symbol'] for row in page]

    def save(self, table, rows):
        request(f'{self.base}{table}?on_conflict={TABLE_KEYS[table]}', json.dumps(rows, allow_nan=False).encode(), headers={
            **self.headers, 'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates,return=minimal'})


# The job

def fetch_all(symbols, url, parse, now, seconds):
    """({symbol: parsed answer}, {symbol: what went wrong}). A slow host cannot use up the workflow's 30 minutes."""
    found, failed = {}, {}
    deadline = time.monotonic() + seconds
    for symbol in symbols:
        if time.monotonic() >= deadline:
            failed[symbol] = 'not tried, out of time'
            continue
        try:
            found[symbol] = parse(request(url.format(quote(symbol, safe=''))), now)
        except Exception as error:
            failed[symbol] = explain(error)
        time.sleep(0.3)
    return found, failed


def run_job(raw_symbols, database, now):
    """Forecast and score every symbol. Returns the exit code. Without a database it is a dry run."""
    groups = group_symbols(raw_symbols)
    if not groups:
        print('No symbols to work on. If the watchlist has some, check that SUPABASE_SERVICE_ROLE_KEY is the service key.')
        return 1
    print(f'{len(groups)} symbols to work on.')
    invalid = sum(not group_symbols([raw]) for raw in set(raw_symbols))
    if invalid:
        print(f'Left out {invalid} watchlist entries that cannot be tickers.')
    healthy = True

    def save(table, rows):
        nonlocal healthy
        if not rows or database is None:
            return
        try:
            database.save(table, rows)
            print(f'{table}: {len(rows)} rows saved.')
        except Exception as error:
            healthy = False
            print(f'{table}: not saved ({explain(error)}). HTTP 404 means the table has not been created and HTTP 400 that it is an older version; see jobs/daily/README.md.')

    # Forecasts are saved before any headline is fetched, so trouble with the news cannot lose them.
    prices, problems = fetch_all(groups, CHART_URL, parse_chart, now, PRICE_SECONDS)
    failed = {kind: {symbol: f'prices: {reason}' for symbol, reason in problems.items()} for kind in ('Forecasts', 'News scores')}
    ready = [symbol for symbol in prices if len(prices[symbol].closes) >= MIN_CLOSES]
    forecasts = {}
    if ready:
        try:
            for symbol, bands in zip(ready, forecast([prices[symbol].closes for symbol in ready], load_timesfm()), strict=True):
                if bands:
                    forecasts[symbol] = bands
                else:
                    failed['Forecasts'][symbol] = 'the model gave an unusable number'
        except Exception as error:
            healthy = False
            print(f'Forecasts stopped: {explain(error)}.')
    pairs = [forecast_rows(name, prices[symbol], bands, now) for symbol, bands in forecasts.items() for name in groups[symbol]]
    save('model_forecasts', [model_row for model_row, _ in pairs])
    save('forecast_log', [log_row for _, log_row in pairs])

    headlines, problems = fetch_all(prices, NEWS_URL, parse_headlines, now, NEWS_SECONDS)
    failed['News scores'].update({symbol: f'news: {reason}' for symbol, reason in problems.items()})
    news = {}
    try:
        titles = sorted({title for found in headlines.values() for title in found})
        scores = dict(zip(titles, load_news_model()(titles), strict=True)) if titles else {}
        news = {symbol: [(scores[title], day) for title, day in found.items()] for symbol, found in headlines.items()}
    except Exception as error:
        healthy = False
        print(f'News scores stopped: {explain(error)}.')
    save('news_sentiment', [news_row(name, prices[symbol], found, now) for symbol, found in news.items() for name in groups[symbol]])

    print(f'Too new for a forecast (under {MIN_CLOSES} closes): {len(prices) - len(ready)}.')
    for kind, done in (('Forecasts', forecasts), ('News scores', news)):
        reasons = ', '.join(f'{reason} x{count}' for reason, count in Counter(failed[kind].values()).most_common())
        print(f'{kind}: {len(done)} done, {len(failed[kind])} failed{f" ({reasons})" if reasons else ""}.')
        healthy = healthy and len(failed[kind]) * 2 <= len(groups)

    if database is None:
        print_results(groups, prices, forecasts, news, failed, now)
    return 0 if healthy else 1


def print_results(groups, prices, forecasts, news, failed, now):
    """The dry run's answer, and the only place that prints tickers."""
    for symbol in groups:
        print(f'\n{symbol}')
        for reason in dict.fromkeys(reasons[symbol] for reasons in failed.values() if symbol in reasons):
            print(f'  Failed: {reason}')
        if symbol in prices:
            print(f'  Last close {prices[symbol].closes[-1]:,.2f} on {prices[symbol].as_of}, from {len(prices[symbol].closes)} closes')
        if symbol in forecasts:
            points = forecast_rows(symbol, prices[symbol], forecasts[symbol], now)[0]['points']
            for ahead in (1, 20, HORIZON):
                point = points[ahead - 1]
                print(f'  Day {ahead:>2}, {point["date"]}: {point["value"]:,.2f} (80% band {point["lower"]:,.2f} to {point["upper"]:,.2f})')
        if symbol in news:
            row = news_row(symbol, prices[symbol], news[symbol], now)
            score = 'not enough headlines' if row['sentiment'] is None else f'{row["sentiment"]:+.2f}'
            print(f'  News {score} ({row["article_count"]} headlines)')


def main(argv=None):
    parser = argparse.ArgumentParser(description='Daily TimesFM forecasts and news scores for the watchlist.')
    parser.add_argument('--dry-run', action='store_true', help='save nothing, need no secrets, print the result')
    parser.add_argument('--symbols', default='', help='comma-separated tickers, for --dry-run only')
    args = parser.parse_args(argv)
    symbols = [symbol.strip() for symbol in args.symbols.split(',') if symbol.strip()]
    if args.dry_run != bool(symbols):
        parser.error('--dry-run and --symbols go together')

    now = datetime.now(timezone.utc)
    if args.dry_run:
        return run_job(symbols, None, now)
    try:
        database = Database(os.environ.get('SUPABASE_URL', ''), os.environ.get('SUPABASE_SERVICE_ROLE_KEY', ''))
        try:
            symbols = database.watchlist(os.environ.get('OWNER_USER_IDS', ''))
        except JobError as error:
            raise JobError(f'the watchlist could not be read ({error}). If this repeats, check the SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY secrets') from None
        return run_job(symbols, database, now)
    except Exception as error:  # a traceback could carry an address or a ticker into the public log
        print(f'The job stopped: {explain(error)}.')
        return 1


if __name__ == '__main__':
    sys.exit(main())
