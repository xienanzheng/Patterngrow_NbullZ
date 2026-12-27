"""Tests for the daily job. They need no network, no secrets and no models.

    python -m unittest discover -s jobs/daily
"""
import contextlib
import io
import json
import math
import re
import shutil
import subprocess
import unittest
import urllib.error
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest import mock
from zoneinfo import ZoneInfo

import run

REPO = Path(__file__).resolve().parents[2]
UTC = timezone.utc
NEW_YORK = ZoneInfo('America/New_York')
# Christmas Eve 2026 closed early at 13:00 New York time. The next session is Monday the 28th.
EVENING = datetime(2026, 12, 24, 22, 20, tzinfo=UTC)


def sessions(last, count):
    """The `count` US trading days ending on `last`."""
    days, day = [], last
    while len(days) < count:
        if run.is_trading_day(day):
            days.append(day)
        day -= timedelta(days=1)
    return days[::-1]


def chart(days, closes, *, zone='America/New_York', opens=(9, 30), shuts=(13, 0), kind='EQUITY', session=None):
    """A Yahoo chart answer in the shape the live endpoint returns."""
    tz = ZoneInfo(zone)
    at = lambda day, clock: int(datetime(day.year, day.month, day.day, *clock, tzinfo=tz).timestamp())
    session = session or days[-1]
    return json.dumps({'chart': {'error': None, 'result': [{
        'meta': {
            'exchangeTimezoneName': zone, 'instrumentType': kind,
            'currentTradingPeriod': {'regular': {'start': at(session, opens), 'end': at(session, shuts)}},
        },
        'timestamp': [at(day, opens) for day in days],
        'indicators': {'quote': [{'close': closes}]},
    }]}}).encode()


def feed(*items):
    rows = ''.join(f'<item><title>{title}</title><pubDate>{when}</pubDate></item>' for title, when in items)
    return f'<?xml version="1.0"?><rss version="2.0"><channel>{rows}</channel></rss>'.encode()


def rfc(when):
    return when.strftime('%a, %d %b %Y %H:%M:%S +0000')


def drift_model(series):
    """Stands in for TimesFM: the median starts at the last log price and rises 0.001 a step, 0.1 either side."""
    def step(middle):
        # The other places hold values the job must not use.
        return [9.0, middle - 0.1, 9.0, 9.0, 9.0, middle, 9.0, 9.0, 9.0, middle + 0.1]
    return [[step(one[-1] + ahead / 1000) for ahead in range(run.HORIZON)] for one in series]


class TradingCalendar(unittest.TestCase):
    def test_matches_the_published_nyse_holidays(self):
        published = {
            2026: ['01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25'],
            2027: ['01-01', '01-18', '02-15', '03-26', '05-31', '06-18', '07-05', '09-06', '11-25', '12-24'],
            # New Year's Day 2028 is a Saturday, which the exchange does not make up.
            2028: ['01-17', '02-21', '04-14', '05-29', '06-19', '07-04', '09-04', '11-23', '12-25'],
        }
        for year, days in published.items():
            closed, day = [], date(year, 1, 1)
            while day.year == year:
                if day.weekday() < 5 and not run.is_trading_day(day):
                    closed.append(day.strftime('%m-%d'))
                day += timedelta(days=1)
            self.assertEqual(closed, days, year)

    def test_a_saturday_new_year_leaves_the_friday_before_open(self):
        self.assertTrue(run.is_trading_day(date(2027, 12, 31)))
        self.assertNotIn(date(2027, 12, 31), run.us_market_holidays(2028))

    def test_next_days_skip_weekends_and_holidays(self):
        self.assertEqual(run.next_trading_days(date(2026, 12, 24), 5), [
            date(2026, 12, 28), date(2026, 12, 29), date(2026, 12, 30), date(2026, 12, 31), date(2027, 1, 4)])

    def site_days(self, starts, count):
        """What backend/utils/tradingDays.js answers for the same question."""
        node = shutil.which('node')
        if not node:
            self.skipTest('node is not installed')
        module = (REPO / 'backend/utils/tradingDays.js').as_uri()
        script = (f'import {{ addTradingDays as add }} from {json.dumps(module)};'
                  f'const starts = {json.dumps([str(day) for day in starts])};'
                  f'console.log(JSON.stringify(starts.map((s) => Array.from({{ length: {count} }}, (_, i) => add(s, i + 1)))));')
        done = subprocess.run([node, '--input-type=module', '-e', script], capture_output=True, text=True, check=True)
        return json.loads(done.stdout)

    def test_agrees_with_the_site_where_no_holiday_falls(self):
        start = date(2026, 9, 8)  # the day after Labor Day; 55 weekdays end two days before Thanksgiving
        self.assertEqual(self.site_days([start], 55), [[str(day) for day in run.next_trading_days(start, 55)]])

    def test_agrees_with_the_site_across_holidays(self):
        starts = [date(2026, 1, 2) + timedelta(days=9 * step) for step in range(100)]
        ours = [[str(day) for day in run.next_trading_days(start, run.HORIZON)] for start in starts]
        self.assertEqual(self.site_days(starts, run.HORIZON), ours)


class Symbols(unittest.TestCase):
    def test_only_a_us_class_share_dot_becomes_a_hyphen(self):
        for raw, wanted in {' brk.b ': 'BRK-B', 'BF.A': 'BF-A', 'RY.TO': 'RY.TO', 'VOD.L': 'VOD.L',
                            '^GSPC': '^GSPC', 'BTC-USD': 'BTC-USD', 'TOOLONG.B': 'TOOLONG.B'}.items():
            self.assertEqual(run.normalize_symbol(raw), wanted)

    def test_each_company_is_fetched_once_and_keeps_every_spelling(self):
        self.assertEqual(run.group_symbols(['BRK.B', 'AAPL', 'brk-b', 'AAPL', '', 'not a ticker', None]),
                         {'AAPL': ['AAPL'], 'BRK-B': ['BRK-B', 'BRK.B']})


class Prices(unittest.TestCase):
    def setUp(self):
        self.days = sessions(date(2026, 12, 24), 200)
        self.closes = [100 + step / 10 for step in range(200)]

    def test_uses_the_exchange_date_of_the_last_finished_bar(self):
        prices = run.parse_chart(chart(self.days, self.closes), EVENING)
        self.assertEqual((prices.as_of, prices.closes), (date(2026, 12, 24), self.closes))

    def test_a_holiday_run_keeps_the_same_date(self):
        for later in (datetime(2026, 12, 25, 22, 20, tzinfo=UTC), datetime(2026, 12, 27, 3, tzinfo=UTC)):
            self.assertEqual(run.parse_chart(chart(self.days, self.closes), later).as_of, date(2026, 12, 24))

    def test_a_bar_still_in_session_is_left_out(self):
        body = chart(self.days, self.closes)
        for clock in ((12, 0), (13, 5)):  # open, then closed but inside the quote delay
            now = datetime(2026, 12, 24, *clock, tzinfo=NEW_YORK)
            prices = run.parse_chart(body, now)
            self.assertEqual((prices.as_of, prices.closes[-1]), (date(2026, 12, 23), self.closes[-2]))

    def test_before_the_open_yesterday_is_the_last_bar(self):
        body = chart(self.days, self.closes, session=date(2026, 12, 28))
        now = datetime(2026, 12, 28, 8, 0, tzinfo=NEW_YORK)
        self.assertEqual(run.parse_chart(body, now).as_of, date(2026, 12, 24))

    def test_a_far_eastern_bar_keeps_its_own_date(self):
        # 10:00 in Sydney is still the previous evening in UTC.
        body = chart(self.days, self.closes, zone='Australia/Sydney', opens=(10, 0), shuts=(16, 0))
        self.assertEqual(run.parse_chart(body, EVENING).as_of, date(2026, 12, 24))

    def test_a_repeated_day_counts_once(self):
        body = chart([*self.days, self.days[-1]], [*self.closes, 555.0])
        prices = run.parse_chart(body, EVENING)
        self.assertEqual((len(prices.closes), prices.closes[-1]), (200, 555.0))

    def test_crypto_weekends_are_left_out_so_one_step_is_one_trading_day(self):
        days = [date(2026, 12, 24) - timedelta(days=back) for back in range(300)][::-1]
        prices = run.parse_chart(chart(days, [float(d.toordinal()) for d in days], kind='CRYPTOCURRENCY'), EVENING)
        self.assertEqual(prices.closes, [float(d.toordinal()) for d in days if run.is_trading_day(d)])

    def test_a_few_gaps_are_dropped_and_many_reject_the_symbol(self):
        gaps = lambda count: [None if 10 <= step < 10 + count else close for step, close in enumerate(self.closes)]
        self.assertEqual(len(run.parse_chart(chart(self.days, gaps(10)), EVENING).closes), 190)
        with self.assertRaisesRegex(run.JobError, 'too many missing'):
            run.parse_chart(chart(self.days, gaps(11)), EVENING)

    def test_a_close_under_a_cent_rejects_the_symbol(self):
        self.closes[50] = 0.0099
        with self.assertRaisesRegex(run.JobError, 'under 0.01'):
            run.parse_chart(chart(self.days, self.closes), EVENING)

    def test_an_answer_without_prices_is_an_error(self):
        for body in (b'{"chart":{"result":null,"error":{"code":"Not Found"}}}', b'<html>', b'{}', chart(self.days, [None] * 200)):
            with self.assertRaises(run.JobError):
                run.parse_chart(body, EVENING)


class Forecasts(unittest.TestCase):
    def prices(self, count=200, last=150.0):
        return run.Prices(date(2026, 12, 24), [last] * count)

    def test_the_model_sees_log_prices_and_at_most_1024_bars(self):
        seen = []
        model = lambda series: seen.extend(series) or drift_model(series)
        run.forecast([[float(price) for price in range(1, 1301)]], model)
        self.assertEqual(len(seen[0]), 1024)
        self.assertAlmostEqual(seen[0][0], math.log(277))
        self.assertAlmostEqual(seen[0][-1], math.log(1300))

    def test_points_carry_prices_on_the_next_sixty_trading_days(self):
        [bands] = run.forecast([self.prices().closes], drift_model)
        model_row, _ = run.forecast_rows('AAPL', self.prices(), bands, EVENING)
        points = model_row['points']
        self.assertEqual([point['date'] for point in points],
                         [str(day) for day in run.next_trading_days(date(2026, 12, 24), 60)])
        self.assertEqual(points[0], {'date': '2026-12-28', 'value': 150.0,
                                     'lower': round(150 * math.exp(-0.1), 6), 'upper': round(150 * math.exp(0.1), 6)})
        self.assertEqual({key: model_row[key] for key in ('symbol', 'as_of', 'model', 'last_close')},
                         {'symbol': 'AAPL', 'as_of': '2026-12-24', 'model': 'timesfm-2.5', 'last_close': 150.0})

    def test_the_log_row_is_the_sixtieth_point(self):
        [bands] = run.forecast([self.prices().closes], drift_model)
        model_row, log_row = run.forecast_rows('AAPL', self.prices(), bands, EVENING)
        last = model_row['points'][-1]
        self.assertEqual(log_row, {
            'symbol': 'AAPL', 'snapshot_date': '2026-12-24', 'last_close': 150.0, 'forecast_model': 'timesfm-2.5',
            'horizon': 60, 'base': last['value'], 'lower': last['lower'], 'upper': last['upper']})

    def test_a_broken_number_gives_no_forecast(self):
        def one_bad(series):
            rows = drift_model(series)
            rows[0] = [[float('nan')] * 10] * run.HORIZON
            return rows
        bad, good = run.forecast([[1.0] * 126, [1.0] * 126], one_bad)
        self.assertIsNone(bad)
        self.assertEqual(len(good), 60)


class News(unittest.TestCase):
    def test_keeps_a_week_of_distinct_titles(self):
        body = feed(
            ('Apple beats &amp;amp; raises', rfc(EVENING - timedelta(hours=1))),
            ('APPLE beats &amp; raises!', rfc(EVENING - timedelta(hours=2))),
            ('Six days old', rfc(EVENING - timedelta(days=6))),
            ('Eight days old', rfc(EVENING - timedelta(days=8))),
            ('From tomorrow', rfc(EVENING + timedelta(days=1))),
            ('No date', 'soon'),
            (' ', rfc(EVENING)),
        )
        self.assertEqual(run.parse_headlines(body, EVENING), {
            'Apple beats & raises': EVENING - timedelta(hours=1), 'Six days old': EVENING - timedelta(days=6)})

    def test_an_empty_feed_is_not_an_error_but_a_broken_one_is(self):
        self.assertEqual(run.parse_headlines(feed(), EVENING), {})
        with self.assertRaises(run.JobError):
            run.parse_headlines(b'<html><p>Too many requests', EVENING)

    def test_an_entity_declaration_is_refused(self):
        body = b'<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&x;</title></item></channel></rss>'
        with self.assertRaises(run.JobError):
            run.parse_headlines(body, EVENING)

    def test_sentiment_is_the_mean_and_needs_three_headlines(self):
        prices = run.Prices(date(2026, 12, 24), [1.0])
        row = run.news_row('AAPL', prices, [(0.9, EVENING), (-0.3, EVENING), (0.0, EVENING)], EVENING)
        self.assertEqual((row['sentiment'], row['article_count'], row['as_of']), (0.2, 3, '2026-12-24'))
        for scored in ([], [(0.9, EVENING), (0.9, EVENING)]):
            row = run.news_row('AAPL', prices, scored, EVENING)
            self.assertEqual((row['sentiment'], row['article_count']), (None, len(scored)))

    def test_the_row_says_when_its_headlines_are_from(self):
        prices = run.Prices(date(2026, 12, 24), [1.0])
        days = [EVENING - timedelta(days=2), EVENING, EVENING - timedelta(days=5)]
        row = run.news_row('AAPL', prices, [(0.1, day) for day in days], EVENING)
        self.assertEqual((row['first_headline'], row['last_headline']), (days[2].isoformat(), days[1].isoformat()))
        row = run.news_row('AAPL', prices, [], EVENING)
        self.assertEqual((row['first_headline'], row['last_headline']), (None, None))

    def test_label_order_comes_from_the_model(self):
        self.assertEqual(run.label_positions({0: 'negative', 1: 'neutral', 2: 'positive'}), (2, 0))
        self.assertEqual(run.label_positions({'0': 'Positive', '1': 'Negative', '2': 'Neutral'}), (0, 1))
        with self.assertRaises(run.JobError):
            run.label_positions({0: 'LABEL_0', 1: 'LABEL_1', 2: 'LABEL_2'})


class Database(unittest.TestCase):
    def test_only_a_plain_https_address_is_accepted(self):
        self.assertEqual(run.Database(' https://db.example.co/ \n', 'key').base, 'https://db.example.co/rest/v1/')
        for bad in ('', 'db.example.co', 'http://db.example.co', 'https://user:pw@db.example.co',
                    'https://db.example.co/rest/v1', 'https://db.example.co?x=1', 'postgresql://db.example.co', 'https://['):
            with self.assertRaises(run.JobError) as caught:
                run.Database(bad, 'key')
            self.assertIn('SUPABASE_URL', str(caught.exception))
            self.assertNotIn('example', str(caught.exception))
        with self.assertRaisesRegex(run.JobError, 'SUPABASE_SERVICE_ROLE_KEY'):
            run.Database('https://db.example.co', ' ')

    def test_reads_every_page_of_the_watchlist(self):
        pages = [[{'symbol': 'A'}, {'symbol': 'B'}], [{'symbol': 'C'}], []]
        with mock.patch.object(run, 'request', side_effect=[json.dumps(page).encode() for page in pages]) as sent:
            self.assertEqual(run.Database('https://db.example.co', 'key').watchlist(), ['A', 'B', 'C'])
        self.assertEqual([call.args[0].split('offset=')[1] for call in sent.call_args_list], ['0', '2', '3'])

    def test_reads_only_the_watchlists_of_the_owners_when_they_are_named(self):
        first, second = '0a1b2c3d-0000-4000-8000-000000000001', '0a1b2c3d-0000-4000-8000-000000000002'
        with mock.patch.object(run, 'request', return_value=b'[]') as sent:
            run.Database('https://db.example.co', 'key').watchlist(f' {first}, {second} ')
            self.assertIn(f'&user_id=in.({first},{second})&', sent.call_args.args[0])
            with self.assertRaises(run.JobError) as caught:
                run.Database('https://db.example.co', 'key').watchlist('someone&select=*')
        self.assertEqual(sent.call_count, 1)
        self.assertIn('OWNER_USER_IDS', str(caught.exception))
        self.assertNotIn('someone', str(caught.exception))

    def test_saving_replaces_the_row_with_the_same_key(self):
        with mock.patch.object(run, 'request', return_value=b'') as sent:
            run.Database('https://db.example.co', 'key').save('news_sentiment', [{'symbol': 'A'}])
        (url, body), headers = sent.call_args.args, sent.call_args.kwargs['headers']
        self.assertEqual(url, 'https://db.example.co/rest/v1/news_sentiment?on_conflict=symbol,as_of')
        self.assertEqual(json.loads(body), [{'symbol': 'A'}])
        self.assertIn('resolution=merge-duplicates', headers['Prefer'])
        self.assertEqual((headers['apikey'], headers['Authorization']), ('key', 'Bearer key'))


class Requests(unittest.TestCase):
    def failing(self, code):
        return urllib.error.HTTPError('https://db.example.co/secret', code, 'reason', {}, io.BytesIO(b'private body'))

    def test_a_refusal_reports_the_status_and_nothing_else(self):
        with mock.patch.object(run.OPENER, 'open', side_effect=self.failing(400)) as opened:
            with self.assertRaises(run.JobError) as caught:
                run.request('https://db.example.co/secret')
        self.assertEqual((str(caught.exception), opened.call_count), ('HTTP 400', 1))

    def test_a_busy_server_is_tried_three_times(self):
        for error in (self.failing(429), self.failing(503), urllib.error.URLError('db.example.co'), TimeoutError()):
            with mock.patch.object(run.OPENER, 'open', side_effect=error) as opened, mock.patch.object(run.time, 'sleep'):
                with self.assertRaises(run.JobError) as caught:
                    run.request('https://db.example.co/secret')
            self.assertEqual(opened.call_count, 3)
            self.assertNotIn('example', str(caught.exception))

    def test_redirects_are_not_followed(self):
        # Following one would send the service key to another host.
        self.assertIsNone(run.NoRedirect().redirect_request(None, None, 302, 'Found', {}, 'https://elsewhere.example'))


class FakeDatabase:
    def __init__(self, symbols, broken=()):
        self.symbols, self.broken, self.saved = symbols, broken, {}

    def watchlist(self):
        return self.symbols

    def save(self, table, rows):
        if table in self.broken:
            raise run.JobError('HTTP 404')
        self.saved.setdefault(table, []).extend(rows)


class WholeJob(unittest.TestCase):
    def go(self, symbols, *, bad=(), no_news=(), short=(), broken=(), model=lambda: drift_model, news=None, dry=False):
        days = sessions(date(2026, 12, 24), 200)
        titles = feed(*[(f'Headline {n}', rfc(EVENING - timedelta(hours=n))) for n in range(1, 5)])

        def get(url, *_, **__):
            symbol = next(name for name in run.group_symbols(symbols) if f'/{name}?' in url or f's={name}&' in url)
            if symbol in bad or ('rss' in url and symbol in no_news):
                raise run.JobError('HTTP 404')
            if 'rss' in url:
                return titles
            keep = 125 if symbol in short else 200
            return chart(days[-keep:], [150.0] * keep)

        database, out = FakeDatabase(symbols, broken), io.StringIO()
        with mock.patch.object(run, 'request', get), mock.patch.object(run.time, 'sleep'), \
                mock.patch.object(run, 'load_timesfm', model), \
                mock.patch.object(run, 'load_news_model', news or (lambda: lambda batch: [0.5] * len(batch))), \
                contextlib.redirect_stdout(out):
            code = run.run_job(symbols, None if dry else database, EVENING)
        return code, database.saved, out.getvalue()

    def test_saves_one_row_per_spelling_in_every_table(self):
        code, saved, _ = self.go(['BRK.B', 'AAPL'])
        self.assertEqual(code, 0)
        self.assertEqual(set(saved), {'model_forecasts', 'forecast_log', 'news_sentiment'})
        for rows in saved.values():
            self.assertEqual([row['symbol'] for row in rows], ['AAPL', 'BRK-B', 'BRK.B'])

    def test_one_bad_symbol_does_not_stop_the_rest(self):
        code, saved, _ = self.go(['AAPL', 'MSFT', 'NOPE'], bad=['NOPE'])
        self.assertEqual((code, [row['symbol'] for row in saved['model_forecasts']]), (0, ['AAPL', 'MSFT']))

    def test_fails_only_when_more_than_half_fail(self):
        self.assertEqual(self.go(['AAPL', 'NOPE'], bad=['NOPE'])[0], 0)
        self.assertEqual(self.go(['AAPL', 'NOPE', 'NADA'], bad=['NOPE', 'NADA'])[0], 1)
        self.assertEqual(self.go(['AAPL', 'MSFT', 'IBM'], no_news=['AAPL', 'MSFT'])[0], 1)

    def test_a_new_listing_gets_news_but_no_forecast_and_is_not_a_failure(self):
        code, saved, _ = self.go(['NEWCO'], short=['NEWCO'])
        self.assertEqual((code, set(saved)), (0, {'news_sentiment'}))

    def test_a_broken_model_or_table_fails_the_job_but_keeps_the_other_results(self):
        def missing_model():
            raise OSError('https://private.example/model')
        code, saved, out = self.go(['AAPL'], model=missing_model)
        self.assertEqual((code, set(saved)), (1, {'news_sentiment'}))
        self.assertNotIn('private', out)
        code, saved, _ = self.go(['AAPL'], news=missing_model)
        self.assertEqual((code, set(saved)), (1, {'model_forecasts', 'forecast_log'}))
        code, saved, out = self.go(['AAPL'], broken=['model_forecasts'])
        self.assertEqual((code, set(saved)), (1, {'forecast_log', 'news_sentiment'}))
        self.assertIn('model_forecasts', out)

    def test_an_empty_watchlist_is_reported(self):
        # The public key reads an empty list instead of an error, so silence would hide a wrong key.
        self.assertEqual(self.go([])[0], 1)

    def test_the_log_never_names_a_ticker(self):
        _, _, out = self.go(['AAPL', 'BRK.B', 'NOPE', 'NEWCO'], bad=['NOPE'], short=['NEWCO'])
        for name in ('AAPL', 'BRK', 'NOPE', 'NEWCO'):
            self.assertNotIn(name, out)
        self.assertIn('4 symbols', out)
        self.assertNotIn('Left out', out)

    def test_entries_that_cannot_be_tickers_are_counted_not_named(self):
        _, _, out = self.go(['AAPL', 'not a ticker', None])
        self.assertIn('Left out 2 watchlist entries', out)
        self.assertNotIn('not a ticker', out)

    def test_a_dry_run_prints_the_result_and_saves_nothing(self):
        code, saved, out = self.go(['AAPL', 'NOPE'], bad=['NOPE'], dry=True)
        self.assertEqual((code, saved), (0, {}))
        for text in ('AAPL', '150.00', '2026-12-24', '+0.50', 'NOPE'):
            self.assertIn(text, out)


class SlowHosts(unittest.TestCase):
    """The whole job over the real request(), on a clock that moves only while something waits."""

    def go(self, count, stalls):
        """`stalls(host, nth symbol)` says which requests time out. Returns what happened, as (minute, event)."""
        clock, events, body = [0.0], [], chart(sessions(date(2026, 12, 24), 200), [150.0] * 200)

        def wait(seconds):
            clock[0] += seconds

        def answer(message, timeout):
            host, nth = re.search(r'(chart/|s=)S(\d+)', message.full_url).groups()
            host = {'chart/': 'prices', 's=': 'news'}[host]
            events.append((clock[0] / 60, f'{host} asked'))
            if stalls(host, int(nth)):
                wait(timeout)
                raise TimeoutError
            return io.BytesIO(body if host == 'prices' else feed(('A headline', rfc(EVENING))))

        database, out = FakeDatabase([]), io.StringIO()
        save = database.save
        database.save = lambda table, rows: (events.append((clock[0] / 60, f'{table} saved')), save(table, rows))
        with mock.patch.object(run.OPENER, 'open', answer), mock.patch.object(run.time, 'sleep', wait), \
                mock.patch.object(run.time, 'monotonic', lambda: clock[0]), \
                mock.patch.object(run, 'load_timesfm', lambda: drift_model), \
                mock.patch.object(run, 'load_news_model', lambda: lambda batch: [0.5] * len(batch)), \
                contextlib.redirect_stdout(out):
            code = run.run_job([f'S{nth:03}' for nth in range(count)], database, EVENING)
        return code, database.saved, events, clock[0] / 60, out.getvalue()

    def test_forecasts_are_saved_before_a_dead_news_feed_is_asked(self):
        code, saved, events, minutes, out = self.go(60, lambda host, nth: host == 'news')
        order = [event for _, event in events]
        self.assertEqual((len(saved['model_forecasts']), len(saved['forecast_log'])), (60, 60))
        self.assertLess(order.index('forecast_log saved'), order.index('news asked'))
        self.assertLess(minutes, 10)
        self.assertEqual(code, 1)  # no news score at all is still a failure
        self.assertIn('not tried', out)

    def test_a_price_host_that_stalls_part_way_keeps_what_arrived(self):
        code, saved, _, minutes, _ = self.go(200, lambda host, nth: host == 'prices' and nth >= 10)
        self.assertEqual([len(saved[table]) for table in ('model_forecasts', 'forecast_log', 'news_sentiment')], [10, 10, 10])
        self.assertLess(minutes, 12)
        self.assertEqual(code, 1)

    def test_a_short_outage_costs_only_the_symbols_it_hit(self):
        code, saved, *_ = self.go(60, lambda host, nth: host == 'prices' and nth in range(3, 8))
        self.assertEqual((code, len(saved['model_forecasts'])), (0, 55))


class CommandLine(unittest.TestCase):
    def call(self, argv, env=None):
        out = io.StringIO()
        with mock.patch.dict(run.os.environ, env or {}, clear=True), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            try:
                code = run.main(argv)
            except SystemExit as stop:
                code = stop.code
        return code, out.getvalue()

    def test_a_dry_run_needs_symbols_and_no_secrets(self):
        with mock.patch.object(run, 'run_job', return_value=0) as job:
            self.assertEqual(self.call(['--dry-run', '--symbols', 'AAPL, msft'])[0], 0)
        self.assertEqual(job.call_args.args[:2], (['AAPL', 'msft'], None))
        self.assertEqual(self.call(['--dry-run'])[0], 2)
        self.assertEqual(self.call(['--symbols', 'AAPL'])[0], 2)

    def test_missing_secrets_stop_the_job_by_name(self):
        code, out = self.call([])
        self.assertEqual(code, 1)
        self.assertIn('SUPABASE_URL', out)

    def test_says_when_it_was_the_watchlist_that_could_not_be_read(self):
        env = {'SUPABASE_URL': 'https://db.example.co', 'SUPABASE_SERVICE_ROLE_KEY': 'top-secret'}
        with mock.patch.object(run, 'request', side_effect=run.JobError('no answer')):
            code, out = self.call([], env)
        self.assertEqual(code, 1)
        self.assertIn('the watchlist could not be read (no answer)', out)
        self.assertIn('SUPABASE_URL', out)
        self.assertNotIn('example', out)

    def test_an_unexpected_error_prints_only_its_type(self):
        env = {'SUPABASE_URL': 'https://db.example.co', 'SUPABASE_SERVICE_ROLE_KEY': 'top-secret'}
        with mock.patch.object(run.Database, 'watchlist', side_effect=ValueError('top-secret https://db.example.co')):
            code, out = self.call([], env)
        self.assertEqual(code, 1)
        self.assertIn('ValueError', out)
        self.assertNotIn('top-secret', out)
        self.assertNotIn('example', out)


class Workflow(unittest.TestCase):
    def test_the_model_cache_changes_with_the_model_revisions(self):
        workflow = (REPO / '.github/workflows/daily-models.yml').read_text()
        self.assertIn(f'{run.TIMESFM_REVISION[:8]}-{run.NEWS_REVISION[:8]}', workflow)


if __name__ == '__main__':
    unittest.main()
