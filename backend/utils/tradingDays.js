import { sessionDate } from './backtesting.js';

function parseDate(dateInput) {
  const date = dateInput instanceof Date ? new Date(dateInput.getTime()) : new Date(dateInput);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError(`Invalid date: ${dateInput}`);
  }
  return date;
}

function formatUtcDate(date) {
  return date.toISOString().slice(0, 10);
}

const NEW_YORK = 'America/New_York';
// Chicago is the time zone of Cboe, whose indices (^VIX) keep the same holidays.
const US_ZONES = [NEW_YORK, 'America/Chicago'];

// US market holidays: a port of us_market_holidays in jobs/daily/run.py, whose tests compare the two.

// Weekdays as in getUTCDay: 0 is Sunday.
function nthWeekday(year, month, weekday, nth) {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return Date.UTC(year, month - 1, 1 + ((weekday - first + 7) % 7) + 7 * (nth - 1));
}

function goodFriday(year) {
  // Easter Sunday by the Meeus/Jones/Butcher method, less two days.
  const div = (a, b) => Math.floor(a / b);
  const [a, b, c] = [year % 19, div(year, 100), year % 100];
  const h = (19 * a + b - div(b, 4) - div(b - div(b + 8, 25) + 1, 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * div(c, 4) - h - (c % 4)) % 7;
  const m = div(a + 11 * h + 22 * l, 451);
  const days = h + l - 7 * m + 114;
  return Date.UTC(year, div(days, 31) - 1, (days % 31) + 1 - 2);
}

// A holiday on a Saturday is kept on the Friday before, one on a Sunday on the Monday after.
function observed(year, month, day) {
  const shift = { 6: -1, 0: 1 }[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? 0;
  return Date.UTC(year, month - 1, day + shift);
}

const holidays = new Map();

/** Scheduled full-day NYSE closures as YYYY-MM-DD. One-off closures cannot be known in advance. */
export function usMarketHolidays(year) {
  if (!holidays.has(year)) {
    const mayEnds = new Date(Date.UTC(year, 4, 31)).getUTCDay();
    const days = [
      nthWeekday(year, 1, 1, 3), nthWeekday(year, 2, 1, 3), goodFriday(year),
      Date.UTC(year, 4, 31 - ((mayEnds + 6) % 7)), observed(year, 6, 19), observed(year, 7, 4),
      nthWeekday(year, 9, 1, 1), nthWeekday(year, 11, 4, 4), observed(year, 12, 25),
    ];
    // A Saturday New Year's Day is not made up.
    if (new Date(Date.UTC(year, 0, 1)).getUTCDay() !== 6) days.push(observed(year, 1, 1));
    holidays.set(year, new Set(days.map((day) => formatUtcDate(new Date(day)))));
  }
  return holidays.get(year);
}

/** Whether a daily bar is dated on a day the US exchanges are closed. Never for another exchange. */
export function isUsHoliday(bar) {
  const day = sessionDate(bar);
  return US_ZONES.includes(bar.exchangeTimezone) && usMarketHolidays(Number(day.slice(0, 4))).has(day);
}

const EVERY_DAY = 'every day';

/**
 * The calendar that daily bars follow, for addTradingDays: every day for crypto, else the exchange's time zone.
 * Crypto is told by its bars: one in seven is a Saturday. Sundays do not tell, because Riyadh trades on them, and
 * neither does a single Saturday, because Mumbai opens on one now and then.
 */
export function tradingCalendar(bars) {
  const saturdays = bars.filter((bar) => new Date(sessionDate(bar)).getUTCDay() === 6).length;
  return saturdays > bars.length / 20 ? EVERY_DAY : bars.at(-1).exchangeTimezone ?? null;
}

/** Whether addTradingDays is exact for this calendar. Other exchanges' holidays are not known here. */
export const holidaysKnown = (calendar) => calendar === EVERY_DAY || US_ZONES.includes(calendar);

/**
 * The date `days` sessions after a date, by a calendar from tradingCalendar or else the US one, which leaves
 * out holidays. For an exchange whose holidays are not known this counts weekdays and can be a few sessions early.
 */
export function addTradingDays(dateInput, days, calendar = NEW_YORK) {
  const steps = Number(days);
  if (!Number.isInteger(steps) || steps < 0) {
    throw new TypeError('Trading-day steps must be a non-negative integer.');
  }

  const date = parseDate(dateInput);
  let remaining = steps;
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const closed = calendar !== EVERY_DAY && ([0, 6].includes(date.getUTCDay())
      || (US_ZONES.includes(calendar) && usMarketHolidays(date.getUTCFullYear()).has(formatUtcDate(date))));
    if (!closed) remaining -= 1;
  }
  return formatUtcDate(date);
}

const newYorkTime = new Intl.DateTimeFormat('sv-SE', { timeZone: NEW_YORK, timeStyle: 'short' });

// Whether a daily bar is final. US trading ends at 16:00 in New York and prices can reach us
// late, so allow 20 minutes. Other exchanges' hours are not known here: their sessions count
// as finished once the date has passed there.
export function isFinishedSession(bar, now = new Date()) {
  const { exchangeTimezone } = bar;
  if (!exchangeTimezone) return false;
  const session = sessionDate(bar);
  const today = sessionDate({ date: now.toISOString(), datePrecision: 'timestamp', exchangeTimezone });
  return session < today
    || (session === today && exchangeTimezone === NEW_YORK && newYorkTime.format(now) >= '16:20');
}

/**
 * Whether US stocks trade now: from 9:30 AM to 4 PM in New York on a trading day, and to 1 PM on the Friday after
 * Thanksgiving, 24 December and 3 July. A one-off closure cannot be known in advance.
 */
export function usMarketOpen(now) {
  const day = sessionDate({ date: now, datePrecision: 'timestamp', exchangeTimezone: NEW_YORK });
  const year = Number(day.slice(0, 4));
  if ([0, 6].includes(new Date(day).getUTCDay()) || usMarketHolidays(year).has(day)) return false;
  const afterThanksgiving = formatUtcDate(new Date(nthWeekday(year, 11, 4, 4) + 24 * 3_600_000));
  const closes = [afterThanksgiving, `${year}-12-24`, `${year}-07-03`].includes(day) ? '13:00' : '16:00';
  const time = newYorkTime.format(now);
  return time >= '09:30' && time < closes;
}

/** Daily bars without the newest one while its session is still open. */
export function finishedSessions(bars, now = new Date()) {
  const latest = bars.at(-1);
  return latest && !isFinishedSession(latest, now) ? bars.slice(0, -1) : bars;
}
