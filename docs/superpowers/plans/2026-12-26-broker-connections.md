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

### Task 2b: Before real brokers

The reviews of Tasks 1 and 2 left points that are small with practice money and not with real money. They are closed here, in the shared code, so that every broker after this gets them.

**Files:**
- Modify: `backend/brokers/orderRules.js`, `orderService.js`, `connections.js`, `secretBox.js`, `errors.js`, `alpaca.js`, `backend/routes/broker.js`, `backend/utils/rateLimits.js`, `backend/utils/tradingDays.js`, `backend/sql/broker_accounts.sql`
- Test: the test files of Tasks 1 and 2, `backend/tests/tradingDays.test.js`

**Interfaces:**
- Produces: `usMarketOpen(now: Date) -> boolean` in `tradingDays.js`; `openConnection` also returns `signInNeeded()`, which marks only the connection it opened, and `markSignInNeeded` goes away.

Orders:
1. A market order on a real account is only taken, in the preview and again before sending, while the US market is open: 9:30 AM to 4 PM in New York on a trading day, to 1 PM on the Friday after Thanksgiving and on 24 December and 3 July when those are trading days. Otherwise: `The US market is closed, so a market order would wait and fill at a price nobody knows yet. Use a limit order.` Practice accounts are not held to it.
2. Directly before `place`, a claim older than 60 seconds is refused with nothing sent.
3. Just before sending, a market order is checked against the limits with the price of that moment. A sale is counted at the higher of its limit and the market price, in the preview too.
4. A limit price has at most two decimals from $1 and four below it.
5. Fractions follow the account and not the connection: only an account with `isPaper === true` takes them.
6. When the broker cannot be reached or asks to slow down before anything was sent, the refusal says so: `The broker could not be reached, so nothing was sent. Please review the order again.` When the price is too old rather than missing, the refusal says that and names a limit order.
7. Alpaca's answer that the `client_order_id` is already used means that an order exists: `UNKNOWN_OUTCOME`.
8. The refusal of a limit price more than 10% off says when the price it was compared with is old.

Connections and errors:
9. No credential, and no part of one, travels in a query address: the re-seal filters on the row's id, the user and "still has plain keys".
10. A `BrokerError` with a cause is logged with its code and the cause's name or code, never a message. `unseal` says in the cause which step failed: no key, unknown version, not authentic. A failed re-seal logs the HTTP status or `no answer`.
11. `cleanText` also removes addresses without `https://`, values after `code=`, `token=` and `key=`, and long random-looking runs of letters, and turns `&lt; &gt; &amp; &quot; &#39; &nbsp;` into their characters after the tags are gone.
12. A row with neither plain nor sealed credentials reads as `needsSignIn` in the list as well, and the SQL refuses such a row, in a way that lets the script run twice.
13. `PUT /connections/:broker` and cancel get the limiter of the reading routes.

- [ ] **Step 1:** Failing tests for each point, with exact times for the first: 9:29 and 9:30, 15:59 and 16:00, a Saturday, Christmas Day, 24 December at 12:59 and 13:00, the week in March when New York has changed its clocks and Europe has not; a clock that moves past 60 seconds between claim and `place`; a sale at a limit of $9 with the market at $10.
- [ ] **Step 2:** Implement, run everything, commit `fix: rules that matter once real money is involved`.

## Additions to the shape, from Task 3 on

- Prices: a real account takes no market order at a price older than five minutes, as `alpaca.js` does it. Where a broker gives no time with its price, the preview warns `This price may be delayed.`
- `terms: { text, url } | null`: what the reader must agree to before connecting. The box starts unticked and the button says `Agree and Continue`.
- `portalLink(ctx, { returnUrl, reconnect: string | null }) -> url`: optional. A page of the service where the reader adds or repairs a brokerage.
- `oauth`: `kind: 'oauth'` only, read by `backend/brokers/oauth.js`.
- `Placed.status` may also be `question`: `{ status: 'question', question, ref }`, when the broker wants the reader to accept a warning first. `answer(ctx, accountId, ref, orderId) -> Placed` then sends the yes, once.
- `Placed.message`: a sentence the reader must see although the order went out. Null otherwise.
- `broker_orders.status` gains `question`. The question's text is in `message`, its `ref` in `sealed_ref`.

---

### Task 3: SnapTrade

**Files:**
- Create: `backend/brokers/snaptrade.js`, `backend/brokers/snaptradeClient.js`
- Modify: `backend/brokers/index.js`, `backend/routes/broker.js`
- Test: `backend/tests/snaptradeClient.test.js`, `backend/tests/snaptradeAdapter.test.js`, `backend/tests/brokerRoute.test.js`

**Interfaces:**
- Consumes: the adapter shape, `BrokerError`, `cleanText`, `symbols.js`.
- Produces: `snaptradeClient(credentials).request(method, path, { query, body, placing })`, the adapter `snaptrade` with `portalLink`, and `POST /api/broker/connections/:broker/portal { reconnect? } -> { url }`.

The wire format is in the contract file named in your dispatch. Use mode A, the personal key, by hand-signed requests (its section 9.4) and no new dependency. Its three worked signatures are unit tests.

- Fields: `clientId` ("Client ID") and `consumerKey` ("Consumer key", secret). `terms` is SnapTrade's End User Terms, `https://snaptrade.com/terms-and-conditions`; the time and address of the agreement are kept with the credentials, and connecting without it answers 400. `verify` asks `GET /snapTrade/partners` and gives `{ isPaper: false, label: 'SnapTrade' }`.
- One account in this site's list per investment account there. `id` is SnapTrade's account ID. `institution` is the brokerage's display name. `canTrade` is true only when every check in section 10 of the contract passes. Otherwise `reason` is the first that fails, in words: this key cannot trade; the brokerage has to be connected again; it was connected for viewing only; the brokerage allows viewing only; the account is closed.
- Values come from balances (amounts as text). Positions with `kind` `stock` or `etf` are listed; other kinds are left out and counted, so the page can say `3 other holdings are not shown here`. For this `listPositions` may return `{ rows, omitted }`; Alpaca returns the same shape with `omitted: 0`.
- Balances and positions are kept in memory for 60 seconds per client ID and account, because a personal key allows ten account requests a minute. A placed or cancelled order clears them. Orders are never kept.
- `preview`: symbol search for that account, exactly one match whose symbol is the one asked for, in USD, with type `cs`, `et` or `ad` (a share class is expected as `BRK.B`; compare through `fromBroker`). When that search is empty, the general search `POST /symbols` is asked once under the same rules, because the account search may not cover Robinhood Agentic. A quote once; `POST /trade/impact` for the fee and the remaining cash. When impact fails with anything but a refusal, the preview goes on without a fee and with the warning `SnapTrade could not check this order with your broker. The value is this site's own estimate.` A refusal (400, 403) stops the preview with the broker's words.
- `ref` keeps the row's `universal_symbol_id`, and preview and order both use that one value. `place`: `POST /trade/place` with `universal_symbol_id` and no `symbol`, `client_order_id` the order's ID, `trading_session: 'REGULAR'`, `time_in_force: 'Day'`. The answer's own status decides: `REJECTED` and `FAILED` are refusals, `AWAITING_USER_APPROVAL` is `waiting`, any other is `sent`. 409 is `UNKNOWN_OUTCOME`. A market order sends no `price`. An answer that names another stock, side or quantity than the preview is kept as `sent` with its order ID and the message `Your broker's answer does not match what you confirmed. Check this order in your broker's app now.`; `Placed` may carry such a `message`, and the order service saves it.
- The error names differ by endpoint; read them all as in section 9.1. No address with the query string, no header and no body of a request in any log or message.

- [ ] **Step 1:** Failing tests for signing (the three examples, and that the signed query is byte for byte the one sent), for each error shape, for a timeout while reading and while placing, and that a 429 is not retried.
- [ ] **Step 2:** Failing tests for every method with the JSON of the contract: a bank account in the list is left out; a disabled connection; `allows_trading: null`; a missing `status`; a search that also returns `AAPL.MX`; `BRK-B`; short positions; each order status in section 8, in both of its lists; the 60 second memory, and that it never crosses client IDs.
- [ ] **Step 3:** Failing route tests for the portal link (only for users who may use real accounts; the return address is this site's own `/dashboard?tab=trading`; the link is not stored or logged).
- [ ] **Step 4:** Implement, run, commit `feat: SnapTrade as a broker connection`.

### Task 4: Signing in at a broker, and moomoo

**Files:**
- Create: `backend/brokers/oauth.js`, `backend/brokers/moomoo.js`
- Modify: `backend/sql/broker_accounts.sql`, `backend/brokers/connections.js`, `backend/brokers/orderService.js`, `backend/brokers/index.js`, `backend/routes/broker.js`
- Test: `backend/tests/brokerOauth.test.js`, `backend/tests/moomooAdapter.test.js`, `backend/tests/orderService.test.js`, `backend/tests/brokerRoute.test.js`, `backend/tests/setupSql.test.js`

**Interfaces:**
- Produces:
  - SQL: `broker_connections` gains `token_version integer not null default 0`, `refresh_lease_until timestamptz`, `sign_in_ends_at timestamptz`; `broker_orders.status` allows `question`.
  - `oauth.js`: `startSignIn(user, adapter, origin) -> { url, cookie }`, `finishSignIn({ query, cookie, origin }) -> { broker, result: 'ok'|'cancelled'|'failed' }`, `freshToken(userId, adapter) -> accessToken`.
  - `adapter.oauth = { registerUrl, authorizeUrl, tokenUrl, revokeUrl: string|null, registration: object, scope, extra: object, issuer: string|null, daysUntilSignIn: number|null, granted(scope) -> { ok, problem, revoke } }`. `extra` is added to the authorize, token and refresh requests.
  - Routes: `POST /connections/:broker/start -> { url }`, `GET /callback` (no bearer token; answers with a redirect to `/dashboard?tab=trading&broker=<id>&signin=<result>`), `POST /orders/:id/answer { questionId } -> { order }`. `connections[]` in `GET /connections` also has `signInEnds`.
  - `orderService.answerOrder(user, orderId, questionId) -> order`; the order the browser gets has `questionId`

Rules for signing in: PKCE S256; `state` is 32 random bytes and only its SHA-256 is stored; the verifier, the hash of a second random value in the cookie, the user, the broker and the redirect address are sealed in `broker_oauth_states`; ten minutes; the row is deleted as it is read, so a state works once. The cookie `pg_broker_signin` is HttpOnly, SameSite=Lax, Secure on https, Path `/api/broker`, ten minutes. A callback whose cookie does not match saves nothing. The site registers itself once per broker and redirect address (`broker_oauth_clients`, sealed); two registrations at the same moment keep the first. The redirect address is `<origin>/api/broker/callback`, where the origin comes from the request's own host as in `isSameOriginRequest`. Only listed accounts may start.

Rules for `freshToken`: used when over 60 seconds are left; otherwise one request takes a lease of 30 seconds with an update filtered on `token_version`, refreshes, and saves both tokens with `token_version + 1` before anything uses them; the others wait up to 10 seconds for it. A new refresh token replaces the old one, none keeps it. `invalid_grant` marks the connection `needs_sign_in` and throws `SIGN_IN_AGAIN`. A lost answer releases the lease and is `UNREACHABLE`.

Rules for `answerOrder`: as for `confirmOrder`, claiming `question` instead of `previewed`, with every gate and limit checked again, and `answer` called once. A second question is possible. A `question` older than ten minutes reads as `refused` with `The broker's question was not answered, so nothing was sent.`

moomoo, with the contract file named in your dispatch: scope `quote:read trade:read trade:write accid:*`; 14 days until the reader has to sign in again; no revoke address, so disconnecting tells the reader to remove the access in moomoo's developer console as well. Before the reader leaves for moomoo the page has to say that the trade boxes there start unticked (Task 6 shows it; the adapter carries the sentence as `beforeSignIn`). Accounts: those with market 2 (US) in `enable_market`, `account_id_str` as the ID and never `account_id`. Accounts of `FUTUJP` are shown and cannot trade here (`Orders for moomoo Japan accounts are not supported here.`), because they need a sub-account on every order. `preview`: search, basic info, snapshot, and `acctradinginfo` for the most that cash can buy, asked with the same code, type, price and session as the order, refusing more than `max_cash_buy` or `max_position_sell`, so that nobody borrows by accident; the warning `Fees are not included. moomoo gives them after the order.` `place`: `session: 'RTH'`, `client_request_id` the order's ID, quantities and prices as text with at most two decimals for prices of a dollar and more and four below; the four outcomes in the contract's order: a question, a page to open (`waiting`, with the address only when it is https at `moomoo.com` or `futunn.com` or under them), an order ID, a refusal. An `ok` without an order ID is unknown. A question is answered through `/order_confirm` and never by placing again. The first look at an order uses the exchange `US`, later ones the exchange in the order itself. Gateway codes and `errcode` as in the contract's section 16. Never resend.

- [ ] **Step 1:** Failing tests for signing in: the whole round with a fake broker; a wrong state, a used one, an old one, another browser's cookie, no cookie, `error=access_denied`, a callback for a user whose right was taken away meanwhile; nothing of the code, verifier or tokens in logs or the redirect.
- [ ] **Step 2:** Failing tests for `freshToken`: two requests at the same moment refresh once; a rotated token is saved before use; a lost answer; `invalid_grant`; a lease that was never released.
- [ ] **Step 3:** Failing tests for `answerOrder` and for every moomoo method with the contract's JSON: a 64-bit account ID that JavaScript would round; an empty text as an amount; `cost_price_valid: false`; positions as an array; a question, then a second question, then an order; a jump address at another host; HTTP 200 with an error inside; the token that expires between preview and confirm.
- [ ] **Step 4:** Implement, run, commit `feat: sign in at a broker, with moomoo as the first`.

### Task 5: Interactive Brokers

**Files:**
- Create: `backend/brokers/ibkr.js`, `backend/brokers/ibkrClient.js`
- Modify: `backend/package.json` and its lock file (`@modelcontextprotocol/client` `^2.6.0`, and `@modelcontextprotocol/server` to `^2.6.0`), `backend/brokers/index.js`
- Test: `backend/tests/ibkrClient.test.js`, `backend/tests/ibkrAdapter.test.js`

**Interfaces:**
- Consumes: `oauth.js`, the adapter shape.
- Produces: the adapter `ibkr`.

The contract file named in your dispatch says what is official and what other developers reported. Follow its sections 3 to 8 and 10.

- Holdings always. Drafts only when `IBKR_DRAFTS` is exactly `on`, on top of the rules for real orders; without it every account has `canTrade: false` and the reason `Drafting orders at Interactive Brokers is turned off on this server.`
- Scopes: `mcp.read`, or with drafts on the text in `IBKR_DRAFT_SCOPES`, by default `mcp.read mcp.write mcp.orders.stage`. `mcp.orders.submit` is never asked for, and a grant that holds it, or anything not asked for, is revoked and refused. The callback's `iss` is checked when it is there.
- Only the tools in the two fixed lists of the contract's section 6 can be called. The names of the four live-order tools appear nowhere in the code except in a test that shows they are refused.
- One account per connection, its ID is `ibkr`. `BRK B` becomes `BRK-B`. No holdings are believed only when the balances agree.
- `place` saves one draft and returns `drafted`; any error after it was sent leads to reading the list twice, and then `drafted` or unknown. `BrokerOrder` rows are the waiting drafts, as `waiting for you`; `cancel` deletes one.
- `latestPrice` and `preview` use `search_contracts` and `get_price_snapshot`; anything but `REALTIME` adds the warning `This price may be delayed.`
- The same address also serves a mode in which orders go live without review, and the customer picks the mode while connecting. So `get_flow_type` is asked right after every sign-in, also for holdings only, and again before each draft. Anything but `REVIEW_AND_APPROVE` is revoked and refused, with the sentence to connect again and choose Review & Approve.
- After a draft is saved it is read back and compared field by field with what was confirmed (contract IDs by the digits before `@`). One that differs is deleted and the order is `refused`; when the deletion cannot be confirmed it is unknown, with the message to reject it in IBKR.
- Every field is always sent, because their server is reported to accept a draft with fields missing.
- `beforeSignIn`: `Connecting here ends the connection of any other AI app to the same Interactive Brokers account. Choose Review & Approve on their page. Interactive Brokers does not offer this in India or Japan.`

- [ ] **Step 1:** Failing tests against a small MCP server on localhost made with the installed server package: the bearer token is sent on each request and never logged; a tool outside the lists is refused before any request; replies as `structuredContent` and as text; `isError`; a timeout; an unreadable reply; the connection is closed every time.
- [ ] **Step 2:** Failing tests for each method with the contract's JSON, and for the switch, the scopes, the run-time check of section 10, a draft whose answer is lost (found in the list, not found, list unreadable), an identical draft from the last ten minutes, a connection in the other mode, and a saved draft that differs from the order in each field in turn.
- [ ] **Step 3:** Implement, run (the existing MCP tests stay green after the server package moves), commit `feat: Interactive Brokers holdings, and drafts behind a switch`.

### Task 6: The Trading page

**Files:**
- Rewrite: `frontend/src/components/BrokerPanel.jsx`; create `frontend/src/components/trading/ConnectBroker.jsx`, `BrokerAccounts.jsx`, `OrderForm.jsx`, `ConfirmOrder.jsx`, `BrokerLinks.jsx`, `frontend/src/utils/brokerLinks.js`
- Modify: `frontend/src/utils/trading.js`, `frontend/src/services/api.js`, `frontend/src/components/Dashboard.jsx` (only what the Trading tab needs), `frontend/src/utils/dashboardState.js` (only `signin` and `broker` in the address)
- Test: `backend/tests/frontendTrading.test.js`, `backend/tests/frontendBrokerLinks.test.js`

**Interfaces:**
- Consumes: every route above.
- Produces: `brokerLinks(symbol, name) -> [{ broker, url, ticker }]` for this site's spelling (`BRK-B`), empty for anything but a US stock or fund, and for warrants, rights and units, told by the company name as in the contract; `orderText(order, ticker)`, for example `Buy 10 shares of BRKB, limit $580.00, good for today only`.

The page, top to bottom:

1. **Your brokers.** Each connected account: brokerage, name, last digits, value, cash, `Practice money` or `Real money`, and when it cannot trade the reason. Refresh, Disconnect (asks once), `Sign in again` when needed, the day a sign-in ends. `Connect a broker` opens the choices the server lists, each with one sentence on what it gives. Robinhood, moomoo, Webull and others are named under SnapTrade, because readers look for those names. After SnapTrade is connected: `Add a brokerage`.
2. **Order.** The form: account, ticker, Buy or Sell, whole shares, Limit (chosen at first) or Market, limit price. Only the ticker is filled in. No score, forecast, sentiment or amount beside it. `Review order` asks the server.
3. **The confirmation**, a dialog: `Real money` or `Practice money` first, then side, shares, ticker with the company's full name and exchange, type and limit, the last price, the value, fees (`Not available` when unknown), the account, every warning, a clock with the time left, and one button in words, `Buy 10 AAPL`. It starts with the focus on Cancel. A real order's button works only after ticking `I have checked this order`.
4. **What happened**, in the words of the outcome: sent; waiting for you in the broker's app, with the link; saved as a draft at Interactive Brokers, with where to find it and that it ends after 7 days; the broker's question with `Send anyway` and `Do not send`; not placed, with the reason; not known: `Your broker did not confirm this order. It may have been placed. Look in your broker's app before you order again.` with no button to try again.
5. **Holdings** and **Orders** of the chosen account, with Cancel for open orders (asks once).
6. **Use your own app.** For every signed-in reader, also without a connection: links that open the ticker at Robinhood, moomoo, Charles Schwab, Fidelity, E*TRADE and Public, and `Copy order text`. Links open in a new tab with `noopener noreferrer`. A line says that this site does not know what happens there.

A reader without the right to real accounts sees the practice account, the links and, from Task 7, the guides, and one sentence: connecting a real account on this site is open only to accounts its owner has listed. The owner without the right sees where it is switched on, with their own user ID and a button to copy it.

- [ ] **Step 1:** Failing tests for the pure parts: the address of each broker for `AAPL`, `SPY` and `BRK-B` exactly as in the contract; none for `RY.TO`, `BTC-USD`, `^GSPC` and a warrant; `ET`, whose name says `Units`, keeps its links; the words of every order status and of every outcome; the form's problems; the time left; the sign-in result read once from the address.
- [ ] **Step 2:** Build the page. A second press on any button while a request is out does nothing. After Confirm the page never sends the order again by itself: when the answer is lost it asks `GET /orders/:id` until the status is no longer `sending`, for at most two minutes.
- [ ] **Step 3:** Lint, build, tests, commit `feat: the Trading page connects brokers and confirms every order`.

### Task 7: Step-by-step connect guides

The owner of the site is the first reader and connects their own accounts with these guides. Other signed-in readers see the same page, with the ways that are closed to them named as such.

**Files:**
- Create: `frontend/src/utils/brokerGuides.js`, `frontend/src/components/trading/ConnectGuide.jsx`
- Modify: `frontend/src/components/trading/ConnectBroker.jsx`
- Test: `backend/tests/frontendBrokerGuides.test.js`

**Interfaces:**
- Consumes: the checked guides in the folder named in your dispatch, `connections`, `brokers` and `realAccounts` from `GET /connections`.
- Produces:
  - `GUIDES: [{ id, broker, way: 'site'|'assistant', title, gives, who, cost, before: string[], choices: [{ id, label }], parts: [{ title, optional: boolean, steps: [{ text, link, only: string|null }] }], check, safety: string[], more: string[], disconnect: [{ text, link, only }], checkedOn: '2026-12-26' }]`
  - `stepsFor(guide, choice) -> parts`, without the steps meant for another choice and without empty parts, numbered through
  - `guidesFor({ realAccounts, connections }) -> [{ broker, options: [{ guide, state: 'connected'|'open'|'closed', reason }] }]`

`Connect a broker` first asks `Which broker do you use?`: Robinhood, moomoo, Interactive Brokers, Webull, Another broker, `None yet, let me practise`. Each answer shows its ways side by side with what each one gives, what it costs and who it is for:

- **On this site**: SnapTrade, moomoo, Interactive Brokers or Alpaca. When it is closed to this reader, the card says so and why, and shows the other ways instead of a dead button.
- **With your own AI assistant**: the broker's official MCP server in the reader's own Claude or ChatGPT. The card says that this site is not part of it and sees none of it.
- **In your broker's own app**: the links of Task 6.

A guide is a numbered list with one action a step. The checked guides are up to 33 steps long, because one list serves Claude and ChatGPT, or four IBKR apps. So the reader first picks theirs (`choices`: `Claude`, `ChatGPT`), sees only those steps, and finds them in short parts with a title: `Connect`, `Make every order wait for you`, `Try a question that only reads`, and optional ones behind a fold, such as `Add money` and `Look at a draft in IBKR` (which asks for the app there). No part has more than ten steps for one choice. Putting two tiny clicks on the same screen into one step is fine; dropping a check, a warning or a condition is not. A prefix like `Claude only:` goes away once the choice does its work. A tick box on each step is kept in this browser only, with no broker data. A step with a page to open has a button that names the page's host. The site steps end in the form or the sign-in button itself, on the same page, so nobody has to go back and look for it. The wording of the site steps follows the buttons and boxes that Task 6 really built, not the names guessed in the checked guides (the Alpaca form has no box for paper keys any more). Above the first step: what is needed, the cost, and at most four safety points, the ones that protect money first; the others are in `more`, behind a fold. Below the last: how to see that it worked without an order, and how to disconnect. `Checked against the broker's pages on 26 Dec 2026. Their menus may have changed.`

The assistant guides say near the top, before any step: the assistant can read all of the reader's accounts where that is so, and how to make every order wait for the reader's own yes. A guide never tells a reader to turn that off.

- [ ] **Step 1:** Failing tests: every guide has all its fields and at least three steps for each choice, no part over ten, and no step that names the other assistant; in the two Robinhood assistant guides and the SnapTrade guide the step that turns Trade approvals on comes before any step that adds money or asks for an order; every link is https and its host is on a fixed list of official hosts; no em dash; no step marked unconfirmed in the source is worded as certain; each assistant guide names approval of orders in `safety`; `guidesFor` for a reader without the right, one with it, and one already connected.
- [ ] **Step 2:** Build it. The ticks survive a reload and never block a step. The browser's Back button leaves the guide and not the site.
- [ ] **Step 3:** Lint, build, tests, commit `feat: step-by-step guides for connecting each broker`.

### Task 8: Holdings on My page

Runs after the branch of My page has been merged.

**Files:**
- Create: `frontend/src/components/HoldingsCard.jsx`
- Modify: `frontend/src/components/MyPage.jsx`, `frontend/src/utils/home.js`, `frontend/src/services/api.js`
- Test: `backend/tests/frontendHome.test.js`

- `GET /api/broker/holdings` first. With no broker connected, the positions typed on the Portfolio tab. With neither, one sentence with links to both.
- `holdingsView({ broker, typed }) -> { source: 'broker'|'typed'|'none', total, currency, rows, notes }`: one row per symbol added up over accounts, US dollar total only, other currencies listed and left out of the total with a note, practice accounts never added to real ones, a broker that did not answer named in `notes`.
- Rows link to the stock. A stock that is held but not on the watchlist can be added from here.
- A position whose `symbol` is null (a foreign holding, for example) is shown under its `name`, with no link and no way to add it to the watchlist, and is never added up with another row.
- What the server left out is said: `omitted` per account as `3 other holdings are not shown here`, and each entry of `problems` by the broker's name.
- Read `backend/routes/broker.js` for the exact answer of `GET /holdings` before you write the view.

- [ ] **Step 1:** Failing tests for `holdingsView`: two accounts with the same stock; a practice and a real account; a Canadian holding; a failed broker beside a good one; short positions; nothing at all.
- [ ] **Step 2:** Build it, lint, build, tests, commit `feat: holdings on My page`.

### Task 9: A practice broker for this computer, and the setup guide

**Files:**
- Create: `backend/dev/fakeBrokers.js` (a server on localhost that speaks as Alpaca, SnapTrade, moomoo and the IBKR server do, with made-up accounts), `docs/broker-setup.md`
- Modify: `backend/brokers/*.js` (each base address from one constant that `BROKER_TEST_SERVER` replaces, accepted only when it is `http://localhost` or `http://127.0.0.1` and `VERCEL` is not set), `backend/.env.example`, `backend/package.json` (script `fake-brokers`)
- Test: `backend/tests/brokerJourney.test.js`

Runs after Tasks 10 and 11. `broker-setup.md` also tells: how to find out whether a SnapTrade key may trade at a broker (`GET /snapTrade/partners`, which the site reads on connecting); that SnapTrade's list of orders covers the last 24 hours, so an older waiting order is not counted in the check of cash and shares; that at moomoo, with one sale waiting, the most that a second sale may be should drop, and that this has to be seen once before two orders on the same stock are relied on. The README gets the lines for `my_page.sql`, `broker_accounts.sql`, the new settings and the Trading page.

- [ ] **Step 1:** Failing journey tests that run the real app against the fake server: connect, see accounts and holdings, preview, confirm, see the order, cancel, disconnect, for each of the four; and the unhappy ones: the server drops the connection after taking the order, asks a question, answers slowly, refuses. The fake server counts the orders it took: never more than one per confirmation.
- [ ] **Step 2:** A test that `BROKER_TEST_SERVER` is ignored for any other host and whenever `VERCEL` is set.
- [ ] **Step 3:** Write `docs/broker-setup.md` for the owner: what each connection can do, the settings and where they go, the order in which to switch things on (keys, connect, look, practice order, then `LIVE_ORDERS`), what to check at Interactive Brokers before `IBKR_DRAFTS`, how to switch everything off fast, and what has to be asked of Robinhood, moomoo, Interactive Brokers and SnapTrade before anybody else may connect. No personal data.
- [ ] **Step 4:** Run everything, commit `feat: practice brokers for local use, and the setup guide`.

### Task 10: Orders that are still waiting count

Every real order is checked against the cash and the shares in the account just before it goes out. An order that is still waiting at the broker, or on its way at the same moment, has not used up either figure yet. This task closes that gap. Practice orders are not affected.

**Files:**
- Modify: `backend/brokers/orderService.js`, `orderRules.js`, `alpaca.js`, `snaptrade.js`
- Test: `backend/tests/orderService.test.js`, `orderRules.test.js`, `alpacaAdapter.test.js`, `snaptradeAdapter.test.js`

**One at a time.** Right after a real order is claimed, for `confirmOrder` and `answerOrder`, and before any broker is asked: look for another real order of this user at the same broker and account that is `sending` and was confirmed in the last two minutes, or that is `sent`, `waiting` or `unknown` and was confirmed in the last minute. If there is one, this order is `refused` with `Another order at this account went out less than two minutes ago, so nothing was sent. Please wait a moment and review the order again.` Two that are confirmed at the same moment may both be refused; never decide by comparing times. A `drafted` order does not count.

**Alpaca, `checkFunds`.** A sale compares with `qty_available` of the position ("total number of shares available minus open orders"). A purchase compares with the smaller of `cash` and `non_marginable_buying_power`, less what the open purchases in `GET /v2/orders?status=open&limit=500` still have to pay: `limit_price` times the shares not yet filled, or `notional` less what has been filled. An open purchase whose cost cannot be told (a market or stop order without a limit), or a figure that is missing or not a number, refuses the order: `Another purchase is still open at Alpaca, and its cost is not known yet. Nothing was sent. Please review the order again when it has filled.` or the existing sentence for a missing figure. Do not subtract twice for a figure that Alpaca has already reduced on purpose: the smaller result is the safe one, and a comment says so.

**SnapTrade, `checkFunds` only.** Read the recent orders of the account once. Sales of the same stock that are not finished reduce the shares held by what is not yet filled. Purchases that are not finished reduce the cash by limit price times the shares not yet filled; a purchase without a limit price that is not finished refuses, with the sentence above and SnapTrade's name for the broker. An order list that cannot be read refuses too. When the impact check gives a remaining cash, the waiting purchases are taken from that. A known fee is added to the cost when there is no remaining cash. A preview and its confirm together stay at ten requests or fewer that count for the account; write the count in the report.

**Fresh figures.** When SnapTrade says (`data_freshness.as_of`) that the cash or the holdings used in a preview are over an hour old, the preview warns: `SnapTrade last read this account at 2:05 PM New York time. Newer trades are not counted.`

**Counting for the limits.** A limit sale is counted at the higher of its limit and the price that `checkFunds` or `latestPrice` just read; where neither gives one, at the preview's value.

moomoo checks the exact order against the broker's own maximum and Interactive Brokers only saves drafts, so neither changes.

- [ ] **Step 1:** Failing tests for `orderService` with the in-memory table: two different sales of the same 10 shares confirmed at the same moment send at most one; a second order 30 seconds after the first is refused and one after 61 seconds goes out; `sending` for 90 seconds blocks, for 121 seconds does not; an order at another account, of another user, a practice order and a `drafted` one do not block; a yes to a question is held to the same rule; a query that fails sends nothing.
- [ ] **Step 2:** Failing tests for both adapters: ten shares held and a waiting sale of ten; a waiting sale of ten of which four are filled; a waiting purchase that leaves too little cash; a waiting market purchase; a list that cannot be read; a waiting order for another stock; no waiting orders.
- [ ] **Step 3:** Implement, run everything, commit `fix: waiting orders count against cash and shares`.

### Task 11: Small points of the brokers

Each is a short fix with a test that fails before it. Where a point turns out to be wrong in the code, leave the code and say why in the report.

**Files:** the ones named below and their tests.

Connections and signing in:
1. `broker_accounts.sql`: the check on `broker_connections` is added as `not valid`, so one old row without credentials does not stop the script. Test: a table with such a row, the script twice, and a new row without credentials is still refused.
2. `connections.js`: `save()` also sets `needs_sign_in` to false. `oauth.js`: saving renewed tokens is tried up to three times with a short pause, and the lease is released when all fail.
3. `oauth.js`: starting a sign-in first deletes this user's expired rows in `broker_oauth_states`. A failure there does not stop the sign-in.
4. `index.js`: a 401 while placing, answering or cancelling at a broker with `kind: 'oauth'` does not mark the connection for a new sign-in; the next read renews the token or finds out. A connection with keys is marked as before.
5. `routes/broker.js`: cancel has its own limiter, 30 a minute, so reading never uses it up.
6. `errors.js`, `cleanText`: also removes an address with a query, a port, a path in capital letters or a `#` part and no `https://`. `Amazon.com, Inc.` stays.

What the browser gets:
7. An order in the state `previewed` has `secondsLeft` (whole seconds until it expires, not below 0), next to `expiresAt`. In every other state it is null. The page counts from the moment the answer arrives, so a wrong clock on the reader's computer does no harm.
8. An account whose amounts could not be read has `note`, a sentence why, for every broker that asks for them separately (SnapTrade: `SnapTrade did not give the cash and value just now. Refresh in a minute.`). Otherwise `note` is null.

SnapTrade:
9. An answer with another order type than the one confirmed counts as another order, in placing and in the impact check.
10. When `net_value` is null the currency comes from the cash list: US dollars when it is there, else the only one.
11. An answer that cannot be read has a cause with its status, so that the log names it.
12. The general symbol search is asked when no row of the account's search passes the rules, not only when it is empty.
13. A refused limit price is followed only by the warning about the price's age, not by the one about cash (`orderService.js`).

moomoo:
14. A question that `cleanText` would shorten is not offered for a yes. The order is `refused` with `moomoo asked a question that is too long to show here. Nothing was sent. Place this order in the moomoo app.`
15. The advice for missing permissions also names Market Quote.

Interactive Brokers:
16. The MCP session is ended at the server when a client closes (the DELETE of the streamable HTTP transport; look up the client package's way to do it). A server without sessions, or one that refuses, is no error. The stand-in server of the tests hands out sessions and counts the open ones.
17. The log says why a sign-in was stopped: the missing or changed tools by name, granted rights that are fewer than asked, a callback without `iss`. No token, no address.
18. When drafts were asked for and not granted, the account's reason is `Interactive Brokers did not allow drafts for this connection.` and not the advice to connect again.
19. An `isError` answer to saving a draft, with the list read twice and no new draft in it, is `refused` with the broker's words. A lost answer stays unknown.
20. A draft found after a lost answer may be up to two minutes older than the time of sending on this server's clock, as long as it was not in the list before.
21. The checks before a draft end within the claim's minute, so that the token is still good when the draft is sent.
22. When the tools have changed the reader is told: `Interactive Brokers has changed its tools, so this site saves no drafts until its owner has checked them.` The detail goes to the log.
23. A row without a contract description has the symbol null and its name, never `undefined`.
24. `refuseOldPrice`, the check of a broker's own page address (allowed hosts as an argument), `has` and `isText` are kept once for moomoo and Interactive Brokers.
25. The test about the tool lists says nine.

- [ ] **Step 1:** Failing tests, then the fixes, in the order above. Commit after each block.
- [ ] **Step 2:** Run everything.

### Task 12: Small points of the pages

Each is a short fix with a test that fails before it where the logic can be tested without a page. Move logic out of a component only as far as a test needs it.

**Files:** the ones named below, `backend/tests/frontendTrading.test.js`, `frontendBrokerGuides.test.js`, `frontendHome.test.js`, and the tests of `backend/routes/home.js` and the predictions.

Trading page:
1. `ConfirmOrder.jsx` counts down from `secondsLeft` (whole seconds, sent by the server with a preview) and the moment the answer arrived, not from the reader's clock. When `secondsLeft` is missing it falls back to `expiresAt`.
2. While an earlier order is still being followed, the send button in the dialog is disabled and a line says `Another order is still on its way.`
3. What the reader types while an order is on its way is not erased by its result. The form is emptied when the confirm starts and filled again only after `refused`, and only when it is still empty.
4. `whyBlocked` says that real orders are switched off only when `liveOrders === false`. When the settings did not load it says so.
5. The rule that a second press does nothing is a small plain function in `frontend/src/utils`, used by `useOneRequest`, with tests: a second call while the first is out does nothing; it opens again after success and after failure.
6. The list of earlier orders shows the broker's link for `waiting` and `drafted`, and a declined question as declined.
7. Cancelling: `It is not known whether "Buy 2 MSFT" was cancelled. Look at the list below or in your broker's app.` and, for a clear no, `"Buy 2 MSFT" was not cancelled.` with the reason.
8. In `ConfirmOrder.jsx` every `dt` and `dd` pair has exactly one `div` between it and the `dl`.
9. `latestOf` lets a listed order that is `sending` replace an older outcome.
10. An account's `note` (a sentence, or null) is shown where its cash and value would be.
11. `Sign in again` opens a form only when the server is set up and still offers that broker. Otherwise it says why not.

Guides:
12. In the SnapTrade guide the ticks of the steps before `Go to your broker` count for every broker chosen there. The hint to begin at `Go to your broker` is also shown in the open guide.
13. The card `In your broker's own app` for Webull and Interactive Brokers says that this site has no link to a stock there and offers the order as text to copy.
14. The sentence about a site that is not part of the assistant's way, and the request for the SnapTrade address with the jump to it, are each kept once.

My page and predictions:
15. A move smaller than one millionth of the price counts as no move, also after a split (100.1 split 3 for 1).
16. Reading every call of a user pages until an empty page.
17. Saving a call when the splits are not known is answered with 503 and a sentence, and not saved with a wrong price.
18. `MyPage.jsx` loads the watchlist's stocks with one effect, keyed on the saved symbols and on being shown.
19. `useUserPreferences.js` reads `notSetUp` in the answer to saving too, and sends a save that is still waiting when the page is left.
20. `useAccountData.js`: a refresh that got only some parts keeps the earlier ones that the answer names in `missing`.
21. The sentence about how a call stands mentions a split that was counted.
22. Which calls count as seen is a tested plain function in `utils/home.js`.
23. `GET /api/home/stocks` puts a time limit on reading the watchlist.

- [ ] **Step 1:** Failing tests, then the fixes, block by block, a commit after each.
- [ ] **Step 2:** Lint, build, all tests. Look at the Trading page and My page at 360 px and 1280 px with a headless browser of your own.

### Task 13: What the reviews of Tasks 8 and 12 left

Short fixes on the pages, each with a test that fails before it where the logic can be tested without a page.

**Files:** the ones named below and their tests. Nothing in `backend/brokers`, `backend/routes/broker.js` or `backend/sql`.

1. My page, holdings: when every connected account is a practice account, the positions typed on the Portfolio tab are shown as well, first and with their own total. Practice money comes after them under its own heading, as it already does beside real accounts, and is never added to them.
2. `home.js`: when one account gives no value for a stock that another account does value, the note says `1 holding has no value from one of your accounts, so it is not in the total.` A stock that no account can price keeps the sentence it has.
3. `HoldingsCard.jsx`: while the holdings are asked for again, a short `Refreshing…` line is shown, so that an old sentence or old holdings are not taken for the answer. The reason for a refused add goes away when the page is left or the watchlist changes.
4. `trading.js`, `latestOf`: an outcome that is `unknown` and has a `confirmedAt` gives way to the listed order when that one was confirmed later. One without a `confirmedAt` stays. Tests: unknown at 15:00 and a listed `sending` at 15:05; unknown without a time.
5. Preferences: a save that is still waiting is sent before the reader is signed out, while the session is valid. Signing out waits for it at most two seconds.
6. `GET /api/watchlist` puts the same time limit on its read as `GET /api/home/stocks`. The comment in `MyPage.jsx` about slow requests tells what is true now.
7. `MyPage.jsx`: the stocks are loaded again after every change of the watchlist that was saved, also when the list itself could not be read again.
8. `predictions.js`: when Twelve Data is the chosen source of prices, the refusal says `This site's price source does not list stock splits, so predictions cannot be saved.` and not to try again. The same is noted beside the setting in `.env.example`.
9. `BrokerLinks.jsx` and `brokerLinks.js`: brokers without a link are kept once, with their own way of writing a share class (Interactive Brokers writes `BRK B`), and the copied text uses it.

- [ ] **Step 1:** Failing tests, then the fixes, a commit for each group.
- [ ] **Step 2:** Lint, build, all tests. Look at My page with a practice account beside typed positions, at 360 px and 1280 px, with a headless browser of your own.
