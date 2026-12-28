import { readFileSync } from 'node:fs';

// The four tables of the brokers in memory, for the part of the Supabase client that the brokers use.
// Filters are honoured, each request is one step, and broker_orders has the columns of the SQL file.

const sql = readFileSync(new URL('../sql/broker_accounts.sql', import.meta.url), 'utf8');
const ORDER_COLUMNS = /create table if not exists public\.broker_orders \(\n(.*?)\n\);/s.exec(sql)[1]
  .split('\n').map((line) => line.trim()).filter((line) => /^[a-z_]+ (uuid|text|numeric|boolean|jsonb|timestamptz)/.test(line));
const columnName = (line) => line.split(' ')[0];
const REQUIRED = ORDER_COLUMNS.filter((line) => line.includes('not null') && !line.includes('default')).map(columnName);

const TESTS = {
  eq: (value, other) => value === other,
  neq: (value, other) => value !== other,
  lt: (value, other) => value != null && Date.parse(value) < Date.parse(other),
  gt: (value, other) => value != null && Date.parse(value) > Date.parse(other),
  gte: (value, other) => value != null && Date.parse(value) >= Date.parse(other),
  in: (value, others) => others.includes(value),
};
/** One part of an or(): `column.is.null` or `column.lt.<time>`. */
function fitsPart(row, part) {
  const [, column, test, text] = /^(\w+)\.(is|lt)\.(.+)$/.exec(part);
  const value = row[column] ?? null;
  return test === 'is' ? value === JSON.parse(text) : value !== null && Date.parse(value) < Date.parse(text);
}
const fits = (row, [test, column, value]) => (test === 'or' ? column.split(',').some((part) => fitsPart(row, part)) : TESTS[test](row[column] ?? null, value));

function badOrder(values, isNew) {
  const unknown = Object.keys(values).find((column) => !ORDER_COLUMNS.map(columnName).includes(column));
  if (unknown) return { code: 'PGRST204', message: `no column ${unknown}` };
  const empty = isNew && REQUIRED.find((column) => values[column] == null || Number.isNaN(values[column]));
  return empty ? { code: '23502', message: `null in ${empty}` } : null;
}

// Postgres writes a time as +00:00, not as Z.
const asRead = (row) => Object.fromEntries(Object.entries(row)
  .map(([column, value]) => [column, /_(at|until)$/.test(column) && value ? value.replace('Z', '+00:00') : value]));

/** `from` replaces that of the client. `fail(call)` may return the error of a request; `calls` holds every request. */
export function brokerTables() {
  const db = { rows: { broker_connections: [], broker_orders: [], broker_oauth_states: [], broker_oauth_clients: [] }, calls: [], fail: () => null };

  function run(call) {
    const { table, action, values, filters } = call;
    const rows = db.rows[table];
    const error = db.fail(call) ?? (table === 'broker_orders' && values ? badOrder(values, action === 'insert') : null);
    // The answer to a HEAD request has no body, so no code either, and the client takes a table that is missing for no answer.
    if (error && call.head) return { data: null, count: null, error: ['PGRST205', '42P01'].includes(error.code) ? null : { message: '' } };
    if (error) return { data: null, error };
    let found = rows.filter((row) => filters.every((filter) => fits(row, filter)));
    if (call.head) return { data: null, count: found.length, error: null };
    if (action === 'insert') rows.push({ created_at: new Date().toISOString(), ...values });
    if (action === 'update') found.forEach((row) => Object.assign(row, values));
    if (action === 'delete') db.rows[table] = rows.filter((row) => !found.includes(row));
    if (action === 'upsert') {
      const { onConflict, ignoreDuplicates } = call.options;
      const old = rows.find((row) => onConflict.split(',').every((column) => row[column] === values[column]));
      if (!old) rows.push({ ...values });
      else if (!ignoreDuplicates) Object.assign(old, values);
    }
    if (call.order) {
      const [column, { ascending = true } = {}] = call.order;
      const size = (row) => (typeof row[column] === 'number' ? row[column] : Date.parse(row[column]));
      found = found.toSorted((a, b) => (size(a) - size(b)) * (ascending ? 1 : -1));
    }
    found = found.slice(0, call.limit ?? 1000).map(asRead);
    return { data: call.single ? found[0] ?? null : found, error: null };
  }

  db.from = (table) => {
    const call = { table, action: 'select', filters: [] };
    db.calls.push(call);
    const set = (change) => { Object.assign(call, change); return query; };
    const query = {
      select: (_columns, { head = false } = {}) => set({ head }),
      insert: (values) => set({ action: 'insert', values }),
      update: (values) => set({ action: 'update', values }),
      upsert: (values, options) => set({ action: 'upsert', values, options }),
      delete: () => set({ action: 'delete' }),
      order: (...order) => set({ order }),
      limit: (limit) => set({ limit }),
      or: (parts) => { call.filters.push(['or', parts]); return query; },
      maybeSingle: () => set({ single: true }),
      then: (resolve, reject) => Promise.resolve().then(() => run(call)).then(resolve, reject),
    };
    for (const test of Object.keys(TESTS)) query[test] = (column, value) => { call.filters.push([test, column, value]); return query; };
    return query;
  };
  return db;
}

/**
 * For the end of every test: each request was for the rows of one user. Except the site's own registration at a broker,
 * and the start of a sign-in, which may also be found by the hash of a value that only the reader's browser has.
 */
export function namesOneUser({ table, action, values, filters }) {
  if (table === 'broker_oauth_clients') return true;
  if (table === 'broker_oauth_states' && action === 'delete' && filters.some(([test, column]) => test === 'eq' && column === 'state_hash')) return true;
  if (action === 'insert' || action === 'upsert') return typeof values.user_id === 'string';
  return filters.some(([test, column, value]) => test === 'eq' && column === 'user_id' && typeof value === 'string');
}
