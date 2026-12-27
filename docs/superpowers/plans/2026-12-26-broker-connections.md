# Broker Connections Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The reader connects a broker they already use, sees their holdings, and sends an order they typed, reviewed and confirmed.

**Architecture:** One small adapter per broker in `backend/brokers/`, all with the same methods, behind one order service that owns every safety rule. Orders are stored as a preview first and claimed once when confirmed. Credentials are sealed before they are stored.

**Tech Stack:** Express 4, Node's own `crypto` and `fetch`, zod 4, Supabase, Vitest 5, React 19.

**Spec:** `docs/superpowers/specs/2026-12-26-my-page-and-brokers-design.md`

## Global Constraints

- Nothing is ever sent to a real broker while building or testing. Tests replace `fetch` or use a server on localhost.
- An order goes out only through `confirmOrder` in `backend/brokers/orderService.js`. Nothing in `backend/mcp`, `backend/routes/analytics.js` or the assistant imports from `backend/brokers`.
- Real accounts: only user IDs in `BROKER_OWNER_IDS` (separated by commas). Real orders also need `LIVE_ORDERS` to be exactly `on`. Both unset means practice accounts only. Limits: `ORDER_MAX_USD` (default 1000) and `ORDER_DAILY_MAX_USD` (default 3000, over the last 24 hours, sales included).
- Credentials and tokens are sealed with `BROKER_ENCRYPTION_KEY` before they are stored, never sent to the browser, never in a log line, an error message or a test snapshot. No new plain-text credential is ever written.
- After a request that places an order: a 4xx answer is a refusal; no answer, a 5xx or an unreadable success is "not known". Never send a placing request a second time.
- A user only ever reads and changes rows with their own `user_id`. Every query filters on it, because the backend uses the service key.
- The site works before `backend/sql/broker_accounts.sql` has been run and without any of the new settings: an Alpaca paper account that is already connected keeps working, everything new says that it is not set up, nothing answers 500.
- Broker text shown to the reader is plain text, at most 300 characters. Codes, tokens and addresses from a broker are not shown.
- The Trading page shows no score, forecast, sentiment or suggested amount. The ticker may be filled in; nothing else is.
- Copy is plain, short sentences. No em dash. Numbers go through `frontend/src/utils/format.js`. Styles from `frontend/src/utils/ui.js` and `components/Card.jsx`. Every control is reachable by keyboard, has an accessible name and a visible focus ring, and is at least 40 px tall on phones. Nothing scrolls sideways at 360 px.
- The repository is public: no secrets, project references, e-mail addresses or personal data in code, tests or text.

## Review Focus

- The reader presses Confirm twice, or in two tabs: one order, and the second press shows the first one's result.
- The connection drops after the broker took the order: the page says it is not known, names the broker's own app as the place to check, and offers no "try again".
- A share class (`BRK-B` on this site) or a foreign listing (`RY.TO`): the first reaches the broker in the broker's own spelling and comes back as `BRK-B`; the second is refused before anything is sent.
- The broker names another instrument than the one asked for, or one not in US dollars: refused.
- The encryption key is changed or lost: the page asks to connect again, and nothing crashes.

## The shape every adapter has

```js
export default {
  id: 'alpaca',                 // also the value in broker_connections.broker
  name: 'Alpaca',
  kind: 'keys',                 // 'keys' | 'oauth'
  fields: [{ name, label, secret }],   // kind 'keys' only
  verify(credentials),          // keys only -> { isPaper, label }; throws BrokerError
  listAccounts(ctx),            // -> Account[]
  listPositions(ctx, accountId),// -> Position[]
  listOrders(ctx, accountId),   // -> BrokerOrder[], newest first, at most 25
  preview(ctx, accountId, order),                 // -> Preview; places nothing
  latestPrice(ctx, accountId, preview),           // -> number | null
  place(ctx, accountId, order, preview, orderId), // -> Placed; called once
  cancel(ctx, accountId, brokerOrderId),          // -> void
}
```

- `ctx = { credentials, isPaper, save(credentials) }`
- `Account = { id, name, institution, lastDigits, currency, totalValue, cash, buyingPower, isPaper, canTrade, reason }`; `reason` says why it cannot trade
- `Position = { symbol, name, quantity, averageCost, price, value, gain, gainPercent, currency }`
- `order = { symbol, side: 'buy'|'sell', quantity, type: 'limit'|'market', limitPrice: number|null }`; always for the day, regular hours
- `BrokerOrder = { id, symbol, side, quantity, type, limitPrice, status, filledQuantity, averagePrice, submittedAt, canCancel }`; `status` one of `open`, `partly filled`, `filled`, `cancelled`, `rejected`, `expired`, `waiting for you`, `other`
- `Preview = { instrument: { symbol, name, exchange, currency }, price, fees, warnings: string[], expiresAt: ISO|null, ref: object }`; `ref` is what `place` needs and never leaves the server
- `Placed = { status: 'sent'|'waiting'|'drafted', brokerOrderId, url: string|null }`; `waiting` needs a press in the broker's app
- Unknown numbers are null. Symbols are in this site's spelling (`BRK-B`).

---

### Task 1: Sealed connections

**Files:**
- Create: `backend/sql/broker_accounts.sql`, `backend/brokers/secretBox.js`, `backend/brokers/access.js`, `backend/brokers/errors.js`, `backend/brokers/connections.js`
- Test: `backend/tests/setupSql.test.js` (add a `describe`), `backend/tests/secretBox.test.js`, `backend/tests/brokerConnections.test.js`

**Interfaces:**
- Produces:
  - `secretBox.js`: `isSecretBoxReady(): boolean`, `seal(value, context): string`, `unseal(text, context): value`. AES-256-GCM, a fresh 12-byte nonce each time, `context` as additional data, output `v1.<nonce>.<tag>.<data>` in base64url. `BROKER_ENCRYPTION_KEY` is 32 bytes in base64; anything else means not ready. A wrong key, context, tag length or version throws `BrokerError('SIGN_IN_AGAIN')`.
  - `errors.js`: `class BrokerError extends Error { constructor(code, message, { cause } = {}) }`, `code` one of `NOT_SET_UP`, `SIGN_IN_AGAIN`, `REFUSED`, `NOT_TRADABLE`, `UNKNOWN_OUTCOME`, `UNREACHABLE`, `RATE_LIMITED`. `sendBrokerError(res, error)`: 503, 409, 422, 422, 502, 502, 429 with `{ error, code }`; any other error goes to `sendServerError`. `cleanText(value)`: a broker's sentence as plain text, one line, at most 300 characters.
  - `access.js`: `mayUseRealAccounts(userId): boolean`, `liveOrdersOn(): boolean`, `orderLimits(): { perOrder, perDay }` (a value that is not a number above 0 falls back to the default). Read at call time.
  - `connections.js`: `listConnections(userId) -> [{ broker, isPaper, label, connectedAt, needsSignIn }]`, `openConnection(userId, broker) -> { broker, isPaper, label, credentials, save } | null`, `saveConnection(userId, broker, { credentials, isPaper, label })`, `markSignInNeeded(userId, broker)`, `deleteConnection(userId, broker)`. The seal's context is `<userId>:<broker>`.

The SQL: `broker_connections` gains `credentials text`, `label text`, `needs_sign_in boolean not null default false`, `updated_at timestamptz`; `key_id` and `secret_key` may be null. New `broker_oauth_states` (`state_hash text` primary key, `user_id uuid` references `auth.users` on delete cascade, `broker text`, `sealed text`, `expires_at timestamptz`, all not null). New `broker_oauth_clients` (`broker`, `redirect_uri`, `sealed`, `created_at`, primary key `(broker, redirect_uri)`). New `broker_orders`: `id uuid` default `gen_random_uuid()` primary key, `user_id uuid not null` references `auth.users` on delete cascade, `broker text not null`, `account_id text not null`, `account_name text`, `is_paper boolean not null`, `symbol text not null`, `instrument jsonb not null`, `side text` in `('buy','sell')`, `quantity numeric` above 0, `order_type text` in `('limit','market')`, `limit_price numeric`, `price numeric not null`, `value numeric not null`, `fees numeric`, `sealed_ref text`, `status text not null` in `('previewed','sending','sent','waiting','drafted','refused','unknown')`, `message text`, `broker_order_id text`, `url text`, `created_at`, `expires_at`, `confirmed_at`, `updated_at`. Index on `(user_id, created_at desc)`. A limit order needs a `limit_price`.

- [ ] **Step 1:** Failing SQL tests with PGlite: on a database made with the `broker_connections` part of `features.sql` holding one plain-text row, the script runs twice, the row is unchanged, a row without `key_id` can be saved, bad `side`, `status`, `order_type`, a quantity of 0 and a limit order without a price are refused, and the public roles have no privileges on any of the four tables.
- [ ] **Step 2:** Failing tests for `secretBox` (round trip; two seals of the same value differ; each of a changed byte, a changed context, another key, a shortened tag and `v2.` throws; not ready for a missing, short or non-base64 key) and for `access`.
- [ ] **Step 3:** Failing tests for `connections`: what is stored holds no part of the credentials; a plain-text row from the earlier version opens, and with a key present is sealed in the same step and its two plain columns set to null, filtered on the row's id and its old `key_id`; without a key it opens and stays as it is; a failed re-save still opens; a row that does not unseal is reported as `needsSignIn` and `openConnection` throws `SIGN_IN_AGAIN`; saving without a key throws `NOT_SET_UP`; saving on a database without the new columns (PGRST204, 42703) throws `NOT_SET_UP`; `listConnections` asks for no credential columns beyond what it needs to tell and returns none.
- [ ] **Step 4:** Implement, run, commit `feat: seal broker credentials before they are stored`.

### Task 2: Orders, and Alpaca as the first broker

**Files:**
- Create: `backend/brokers/orderRules.js`, `backend/brokers/orderService.js`, `backend/brokers/alpaca.js`, `backend/brokers/index.js` (`adapters`, `adapterFor(id)`), `backend/brokers/symbols.js`
- Rewrite: `backend/routes/broker.js`
- Modify: `backend/utils/rateLimits.js`
- Test: `backend/tests/orderRules.test.js`, `backend/tests/orderService.test.js`, `backend/tests/alpacaAdapter.test.js`, `backend/tests/brokerRoute.test.js`, `backend/tests/brokerIsolation.test.js`

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces:
  - `orderRules.js`, all pure: `readOrder(body, { fractions }) -> { order } | { problem }`; `checkInstrument(order, instrument) -> problem | null`; `checkLimitPrice(order, price) -> problem | null` (over 10% worse than the market: a buy above it, a sale below it); `orderValue(order, price) -> number`; `checkLimits({ value, spent, limits }) -> problem | null`; `priceMoved(before, now) -> boolean` (more than 1%).
  - `symbols.js`: `usStock(symbol) -> boolean` for this site's spelling (`^[A-Z]{1,5}(-[A-Z])?$`), `withDot('BRK-B') -> 'BRK.B'`, `fromBroker('BRK.B' | 'BRK/B' | 'BRK B') -> 'BRK-B'`.
  - `orderService.js`: `previewOrder(user, { broker, accountId, ...order }) -> order`, `confirmOrder(user, orderId) -> order`, `getOrder(user, id)`, `listSiteOrders(user) -> order[]` (last 50, without previews that were never confirmed). The order the browser gets: `{ id, broker, accountId, accountName, isPaper, symbol, instrument, side, quantity, type, limitPrice, price, value, fees, warnings, status, message, brokerOrderId, url, expiresAt, confirmedAt }`; `warnings` only from the preview.
  - Routes under `/api/broker`, all signed in:
    - `GET /connections -> { ready, realAccounts, liveOrders, userId, limits: { perOrder, perDay, spent }, connections, brokers: [{ id, name, kind, fields, paperOnly }] }`; `brokers` holds what this user may connect
    - `PUT /connections/:broker { credentials } -> { connection }`, `DELETE /connections/:broker -> 204`
    - `GET /accounts -> { accounts: [{ broker, ...Account }], problems: [{ broker, code, message }] }`
    - `GET /accounts/:broker/:accountId -> { positions, orders, problems }`; a list the broker did not deliver is null
    - `GET /holdings -> { accounts, positions: [{ broker, accountId, ...Position }], problems, asOf }`
    - `POST /orders/preview -> 201 { order }`, `POST /orders/:id/confirm -> { order }`, `GET /orders/:id`, `GET /orders`
    - `POST /accounts/:broker/:accountId/orders/:orderId/cancel -> 204`

Rules of `confirmOrder`, in this order: read the row by id and user (404); already past `previewed`: return it as it is, with nothing sent; over its `expires_at`: 410 `PREVIEW_EXPIRED`; claim it with one update filtered on id, user, `status = 'previewed'` and `expires_at > now`, and when that changes no row return the row as it now is; for a real account check `mayUseRealAccounts`, `liveOrdersOn` and the limits again with this order counted in `spent`; for a market order compare `latestPrice`, and an unknown price counts as moved; call `place` once; save the outcome. Anything that stops it after the claim and before `place` saves `refused` with the reason. `BrokerError` `REFUSED`, `NOT_TRADABLE`, `SIGN_IN_AGAIN` and `RATE_LIMITED` from `place` save `refused`; everything else saves `unknown`. When saving the outcome fails, the answer still tells it. A row that has been `sending` for over two minutes reads as `unknown`. `spent` is the value of this user's real orders confirmed in the last 24 hours with a status other than `previewed` and `refused`.

Preview expiry: five minutes, or the broker's own `expiresAt` when that is sooner.

Alpaca: paper `https://paper-api.alpaca.markets`, live `https://api.alpaca.markets`, headers as today, prices from `https://data.alpaca.markets/v2/stocks/{symbol}/trades/latest?feed=iex`, instrument from `/v2/assets/{symbol}` (`name`, `exchange`, `tradable`), `client_order_id` is the order's id, `extended_hours: false`. Fields `keyId` and `secretKey`; `verify` tries the paper address first, then the live one, so the reader does not have to say which it is, and a live key of a user who may not use real accounts is refused and not stored. A paper account keeps fractions of a share (nine decimals, `fractions: true`); every other account takes whole shares only. Paper crypto orders are no longer offered.

- [ ] **Step 1:** Failing tests for `orderRules` and `symbols` with exact values, among them: 1.5 shares on a real account, 0, −1, `'1e3'`, 1e10 shares, a limit of 0, a missing limit on a limit order, `RY.TO`, `BTC-USD`, `^GSPC`; an instrument whose symbol differs or whose currency is `CAD`; a buy limit 10% above (allowed) and 10.1% above (refused); a market order's value from the price and a limit order's from the limit.
- [ ] **Step 2:** Failing tests for `orderService` against a fake adapter and an in-memory table whose update honours its filters: two confirms at the same time call `place` once and both answers hold the same order; an expired preview; another user's order 404; each gate switched off between preview and confirm; two different orders confirmed at the same time that together pass the daily limit are not both sent; a market order whose price moved 1.1%, and one whose price is unknown; each error code from `place`; an error that is no `BrokerError`; the outcome that cannot be saved; `sending` for three minutes.
- [ ] **Step 3:** Failing tests for the Alpaca adapter with a fake `fetch`: each method's address, headers and body; amounts as text turned into numbers; `BRK-B` sent as `BRK.B`; 403 on placing is `REFUSED` with Alpaca's sentence; a timeout, a 500 and a 200 that is not JSON are `UNKNOWN_OUTCOME`; the same on reading are `UNREACHABLE`; the secret appears in no error message and no console output.
- [ ] **Step 4:** Failing route tests for every route: 401; an unknown broker 404; a user who may not use real accounts sees only Alpaca with `paperOnly: true`; a problem at one broker leaves the others' accounts in the answer; no answer holds a credential, `ref` or `sealed_ref`. `brokerIsolation.test.js` reads the source and fails when a file outside `backend/brokers` and `backend/routes/broker.js` imports from `backend/brokers`.
- [ ] **Step 5:** Implement. `orderLimiter` stays on preview and confirm, 20 a minute together; add a limiter of 30 a minute for the reading routes that ask brokers.
- [ ] **Step 6:** Run everything, commit `feat: orders are previewed, claimed once and recorded; Alpaca is the first broker`.
