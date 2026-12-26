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

// Advance by market weekdays. This deliberately does not pretend to model a
// specific exchange's holiday calendar, but it keeps daily-bar horizons from
// counting Saturdays and Sundays as forecast sessions.
export function addTradingDays(dateInput, days) {
  const steps = Number(days);
  if (!Number.isInteger(steps) || steps < 0) {
    throw new TypeError('Trading-day steps must be a non-negative integer.');
  }

  const date = parseDate(dateInput);
  let remaining = steps;
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6) remaining -= 1;
  }
  return formatUtcDate(date);
}

const NEW_YORK = 'America/New_York';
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
