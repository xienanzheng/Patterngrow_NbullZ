# My page and broker connections: design

## Why

Signing in opened one stock and the market. The reader wants the first page to be about them: their stocks, their own calls and how those turned out, their settings. They also want to buy through a broker they already use, without retyping the order somewhere else.

## Goals

- Signing in opens **My page**: what changed since the last visit, what to look at first, own stocks, holdings, own predictions with a record, own settings, and the market last.
- A reader can call a stock up or down for 5, 20 or 60 trading days. The call is fixed when it is made, and marked when it is due.
- Settings that lived in one browser move to the account.
- The site connects to brokers through one common shape, so another broker is one new file.
- An order is typed by the reader, checked by the broker, shown in full, and sent only after the reader confirms it.
- Every signed-in reader sees each way to connect the broker they use, with a guide that takes them through it one action at a time.

## Not goals

- No automatic orders, no suggested orders, no order tool for the AI assistant or the MCP server.
- No options, margin, short sales, crypto, currency or orders outside regular hours at a real broker.
- No direct connection to Robinhood's own MCP server. Its customer agreement asks for written consent before anybody builds a product on it. Robinhood goes through SnapTrade.
- No payments, fees or custody.

## What would make this a failure

- An order sent twice, for the wrong stock, or without a clear yes.
- A forecast or score that looks like a reason to press Buy: neither appears on the Trading page.
- A record that flatters: withdrawn calls stay visible and are counted, small samples say so, and the record stands next to always guessing up.
- A broker key or token in a log, an error message, the browser or this public repository.

## Approaches considered

- **One service for all brokers (SnapTrade) or each broker's own API.** SnapTrade covers the most brokers with one integration, and its personal plan is free for the key holder's own accounts. moomoo and IBKR also have official routes of their own, which cover accounts SnapTrade does not (Singapore accounts at moomoo) or only reads (IBKR). Both kinds fit one adapter shape, so the site has SnapTrade first and direct ones beside it.
- **Robinhood's own MCP server.** Connecting it to this site needs Robinhood's written consent. Connecting it to the reader's own assistant is what Robinhood offers, so the site teaches that instead.
- **Send at once or draft and confirm.** Every order is stored as a preview first. Confirming claims that row once, so a second press finds nothing left to send.
- **My page as a new route or a tab.** A tab: it keeps the header, the saved address and the browser's Back button working as they do now. Old links name a stock, and still open it.

## My page

Order on the page: since your last visit; look at these first; your stocks; your holdings; your predictions; your preferences; markets.

- **Since your last visit** starts at the end of the visit before this one. A visit ends after 30 minutes without opening the page.
- **Look at these first** holds at most five stocks. The reasons, in this order: an alert went off, a call is due within three trading days, the day's move is at least 2% and at least two and a half times this stock's usual day, the ticker has no prices any more. A score is never a reason.
- **Your stocks**: price, change, the 80% range and the TimesFM view at the reader's own horizon, news score.
- **Your predictions**: up or down, 5, 20 or 60 trading days, an optional note. One open call per stock and horizon. A call can be withdrawn while it is open, and then stays in the list as withdrawn. It cannot be edited.
- **The record**: calls right out of calls marked, TimesFM's on the same calls, and always guessing up on the same calls. Under ten marked calls it gives counts, no percentage.
- **Your preferences**: horizon, whether the TimesFM view is shown, the strategy and the score weights.

## Broker connections

| Route | Who can use it | Holdings | Orders |
|---|---|---|---|
| Alpaca paper | everyone | yes | practice money |
| Alpaca live | listed accounts | yes | yes |
| SnapTrade personal key | listed accounts | every broker connected there | where SnapTrade says the account can trade |
| moomoo | listed accounts | yes | yes |
| Interactive Brokers | listed accounts | through its MCP server where its tools allow | drafts, submitted by the customer inside IBKR |
| The broker's own MCP server in the reader's own Claude or ChatGPT | everyone, outside this site | in their assistant | in their assistant, after a yes in the broker's app where the broker offers that |
| None | everyone | typed by hand | a link that opens the stock at their broker, and the order as text to copy |

"Listed accounts" are the user IDs in `BROKER_OWNER_IDS`. The first version is for the owner alone: one ID. Real orders also need `LIVE_ORDERS=on`. Both are empty by default, so a fresh copy of this code can only trade practice money. They live in the server's settings and not on a page, so a stolen sign-in cannot raise a limit.

### Guides

The page asks which broker the reader uses and shows the ways side by side: on this site, with their own AI assistant, or in the broker's own app. Each has what it gives, the cost, who it is for and numbered steps. A way that is closed to this reader says why and offers the others. The guides come from the brokers' official pages, carry the day they were checked, and say how to disconnect. Assistant guides put first how to make every order wait for the reader's own yes.

### An order

1. The reader types ticker, side, whole number of shares, limit price (or picks a market order).
2. The broker names the instrument and its price. The site shows the full company name, exchange, value, fees and the account, and stores the order as a preview that lives for five minutes.
3. The reader confirms. The row is claimed once. Limits are checked again. For a market order whose price has moved by more than 1% since the preview, nothing is sent and the reader reviews again. A limit order needs no such check: its limit is the protection.
4. The broker gets the order with the row's own ID where it takes one.
5. A clear no is "not placed". No clear answer is "not known", says to check the broker's own app, and is never retried by the site.

### Limits

- $1,000 an order and $3,000 in any 24 hours for real orders, sales included, changed with `ORDER_MAX_USD` and `ORDER_DAILY_MAX_USD`.
- A limit price more than 10% worse than the market is refused.
- US stocks and funds in US dollars only.
- A market order with real money only while the US market is open. At other times it would wait and fill at a price nobody knows yet.

### Keys and tokens

- Sealed with AES-256-GCM before they are stored. The key is `BROKER_ENCRYPTION_KEY`, in the server's settings only. The owner and the broker are bound into the seal, so a row copied to another account does not open.
- Alpaca keys saved as plain text by an earlier version are sealed the next time they are read.
- Connecting by sign-in uses PKCE, a one-time state that lives ten minutes, and a cookie, so a link started in one browser cannot be finished in another.

## Before the database is updated

The site runs before the new SQL has been run. My page then leaves out what it cannot read and says so, calls cannot be saved yet, and connecting a broker says that it is not set up. Nothing gives a server error.
