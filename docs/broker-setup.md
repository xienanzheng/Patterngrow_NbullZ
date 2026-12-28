# Setting up the brokers

This guide is for the person who runs the site. It says what the Trading page can do, how to try it without any broker, and in which order to switch it on. The steps at each broker, such as making a key, are on the Trading page itself, under **Connect a broker**.

Until you set anything, no broker can be connected and no order can be sent. The rest of the site works as before.

Nothing here has been tried with a real account yet. It was written from the public documentation of the companies and tested against stand-ins. So check each step below before you go on to the next, and start with small amounts.

## What each connection can do

| Connection | See accounts and holdings | Orders | Who may connect it |
| --- | --- | --- | --- |
| Alpaca, practice account | yes | yes, with practice money | everybody who can sign in |
| Alpaca, real account | yes | yes, with real money | only the people you list |
| SnapTrade, for Robinhood, Webull, moomoo and others | yes | at some brokerages, see [below](#snaptrade) | only the people you list |
| moomoo | yes | yes, with real money | only the people you list |
| Interactive Brokers | yes | drafts only, which you submit in their app | only the people you list |

These rules hold for every order:

- It goes out only after you have seen a preview from the broker and confirmed it. The site never sends an order by itself.
- It is sent once. If the broker gives no clear answer, the site says that it is not known whether the order was placed. Then look in the app of the broker before you do anything else.
- A real order also has to stay below two limits: one for a single order, and one for 24 hours. Sales count too, and so does an order that you cancelled later.
- The site sends no order with borrowed money or borrowed shares.

## Try it on your own computer first

The practice brokers are a small program that answers as Alpaca, SnapTrade, moomoo and Interactive Brokers would. The accounts, stocks and orders in it are made up, and it never contacts a real broker.

**Use a second sign-in for this, not your own.** The site on your computer uses the same database as the live site, unless you gave it another one. If you connect a practice broker with your own sign-in, it takes the place of your real connection. If new sign-ups are off, use a second Supabase project instead.

1. Put these lines in `backend/.env`. After `BROKER_ENCRYPTION_KEY=` comes the text that the command `openssl rand -base64 32` prints. Make a new one for your computer, and do not copy the one of the live site. `BROKER_OWNER_IDS` stays empty until step 4.

   ```
   BROKER_ENCRYPTION_KEY=
   BROKER_OWNER_IDS=
   LIVE_ORDERS=on
   IBKR_DRAFTS=on
   BROKER_TEST_SERVER=http://127.0.0.1:4010
   ```

2. Start three programs, each in its own window. If one of them was running, stop it first, because the settings are read when it starts.

   ```
   cd backend  && npm run fake-brokers
   cd backend  && npm run dev
   cd frontend && npm run dev
   ```

3. Open `http://localhost:5173/dashboard?tab=trading` and sign in. The address has to start with `localhost`.
4. The page says that real accounts are only for people who are listed. Open **Is this your site?**, copy your user ID, put it in `BROKER_OWNER_IDS` and start the backend again.
5. Press **Connect a broker**. The window of the practice brokers shows the made-up keys for Alpaca and SnapTrade. moomoo and Interactive Brokers need none.
6. Look at that window. It must show a line for each request. If it stays empty, the site is not using the practice brokers, so stop and check `BROKER_TEST_SERVER`.
7. Order something. Each account there has 5,000 dollars and ten shares of AAPL, and every stock costs 100 dollars. Orders are never filled, so you can cancel each one. A limit order works at any time. A market order in an account with "real" money works only while the US market is open.

Four made-up tickers show what happens when something goes wrong:

| Ticker | What the practice broker does | What you should see |
| --- | --- | --- |
| `NOPE` | refuses the order | the words of the broker |
| `LOST` | takes the order, then drops the connection | it is not known whether the order was placed. At Interactive Brokers the site finds the draft |
| `SLOW` | takes the order, then answers too late | the same, after 10 to 20 seconds |
| `ASKS` | asks something first at moomoo, and waits for a yes in the app at SnapTrade | a question that you answer, or an order that waits for you. Elsewhere it is an ordinary order |

Good to know:

- After you sign in at moomoo or Interactive Brokers, the browser shows `Cannot GET /dashboard` at port 4000. The sign-in has worked. Go back to the address in step 3.
- **Add a brokerage** does not work there. One brokerage is connected already.
- Two "real" orders in one account need about a minute between them, as they do on the live site. The limits count as well. If you reach the one for 24 hours, set a higher `ORDER_DAILY_MAX_USD` in `backend/.env`.
- The practice brokers forget all orders when you stop them.
- `BROKER_TEST_SERVER` only takes an `http` address at `localhost` or `127.0.0.1`. On Vercel it is always ignored.

When you are done, press **Disconnect** beside each broker. Then change `backend/.env` and start the backend again:

- Remove the line `BROKER_TEST_SERVER`. From then on the site on your computer talks to the real brokers.
- Set `LIVE_ORDERS` and `IBKR_DRAFTS` back to empty. Real orders and drafts could go out otherwise.
- If you raised `ORDER_DAILY_MAX_USD`, put the old number back.

To connect a real account from your computer after that, follow [Switch it on, in this order](#switch-it-on-in-this-order) from step 2. The settings then go in `backend/.env`, and where it says redeploy, start the backend again. Before you connect moomoo or Interactive Brokers, run `delete from public.broker_oauth_clients where redirect_uri like 'http://localhost%';` in the Supabase SQL editor. The site would otherwise introduce itself there with its made-up name.

## The settings

On the live site they belong in Vercel, in the project under **Settings, Environment Variables**. Set them for **Production** only, because a preview would run any branch with them. A change takes effect with the next deployment, so redeploy after each one. On your computer they belong in `backend/.env`. Never put them in the repository.

| Setting | What it does | When it is empty |
| --- | --- | --- |
| `BROKER_ENCRYPTION_KEY` | Seals the keys and sign-ins of the brokers in the database. Secret. Make it with `openssl rand -base64 32`. | Nobody can connect a broker. |
| `BROKER_OWNER_IDS` | The user IDs that may connect real accounts, separated by commas. | Practice accounts only, for everybody. |
| `LIVE_ORDERS` | `on` lets orders with real money go out, and drafts at Interactive Brokers. Any other value does not. | Off. |
| `ORDER_MAX_USD` | The most that one real order may be worth, in US dollars. | 1000 |
| `ORDER_DAILY_MAX_USD` | The most that all real orders of one person in 24 hours may be worth together. | 3000 |
| `IBKR_DRAFTS` | `on` lets the site save drafts of orders at Interactive Brokers. | Interactive Brokers is for viewing only. |
| `IBKR_DRAFT_SCOPES` | The rights that the site asks for there with drafts on. Leave it empty, see [below](#interactive-brokers-before-ibkr_drafts). | `mcp.read mcp.write mcp.orders.stage` |
| `BROKER_TEST_SERVER` | The practice brokers, on your own computer only. | The real brokers. |

If the encryption key is lost or changed, the saved keys and sign-ins cannot be read any more. The page then asks everybody to connect again, and nothing else is lost.

## Switch it on, in this order

### 1. The tables and the key

1. In the Supabase SQL editor, run `backend/sql/features.sql` if you never did, and then `backend/sql/broker_accounts.sql`. Both are safe to run again.
2. Set `BROKER_ENCRYPTION_KEY` in Vercel.
3. In Vercel, open **Settings, Functions** and check that the maximum duration is 120 seconds or more. An order may wait more than a minute for a slow broker, and it must not be cut off on the way.
4. Redeploy.

### 2. Connect your accounts, and only look

1. On the Trading page open **Is this your site?** and copy your user ID. Set it as `BROKER_OWNER_IDS` and redeploy.
2. Leave `LIVE_ORDERS` empty for now.
3. Connect your broker with the steps on the page.
4. Compare the accounts, the number of shares and the cash with the app of the broker. Go on only if they are the same.

### 3. A practice order

1. On the live site, connect an Alpaca practice account too. It is free. If you have connected a real Alpaca account there, it takes the place of that one until you connect it again.
2. Order one share with a limit far below the price, so that it is not filled.
3. Find the order in the list on this site and on the website of Alpaca, and cancel it here.

### 4. Real orders

1. Set `ORDER_MAX_USD` to a little more than the price of one share, and `ORDER_DAILY_MAX_USD` to about three times that.
2. Set `LIVE_ORDERS` to `on` and redeploy. The Trading page now shows both limits.
3. Buy one share, again with a limit far below the price. Find it in the app of the broker. Compare the account, the stock, the number, the limit and how long it is good for, which must be one day.
4. Cancel it on this site, and check in the app that it is gone.
5. Do this at every broker before you rely on it. Raise the limits when you are satisfied.

## What to know about each broker

### SnapTrade

**Whether your key may trade.** SnapTrade decides for each key and each brokerage. The site asks SnapTrade for this when it shows your accounts (`GET /snapTrade/partners`). After you connect, look under **Your brokers**. An account that cannot take orders says why:

- "Your SnapTrade key cannot place orders." means that the key may only read.
- "Your SnapTrade key cannot place orders at this brokerage." means that it may trade elsewhere, but not there. For both, ask the support of SnapTrade.
- "This brokerage was connected for viewing only." If there is a button **Sign in again** under it, use that and allow orders this time. If there is none, SnapTrade can only show accounts of this brokerage. By default this is so at Fidelity, Schwab, Interactive Brokers and the ordinary Robinhood account. Robinhood Agentic Trading is a connection of its own that can take orders.

**Older orders are not counted.** Before each real order the site checks the cash and the shares, less what your other open orders need. SnapTrade's list of orders covers only the last 24 hours. An order that has waited longer, such as one that is good until you cancel it, is therefore not counted. Look for such orders in the app of the broker before you order here. If a brokerage gives SnapTrade no list at all, this site sends no orders there.

**Approvals at Robinhood.** Turn on **Trade approvals** in the Robinhood app before any order. An order then waits there until you say yes. Do not send it a second time.

### moomoo

**One check before you rely on two orders for the same stock.** The site asks moomoo for the most that you can sell without borrowing. That number should drop while a sale is waiting, but the documentation of moomoo does not say so. See it once with your own account:

1. Take a cheap stock of which you hold two shares or a few more. At the limit you type below, all of them together must be worth less than `ORDER_MAX_USD`.
2. Sell one share with a limit well above the price, so that it waits.
3. Type a second sale with the same limit, for all the shares you hold, and press **Review order**.
4. The site should say that you can sell at most one share fewer than you hold. Then the number drops as it should.
5. If you get a preview instead, do not confirm it. Until this is solved, never have two sales of the same stock open at moomoo.
6. Cancel the first sale.

**The sign-in ends after 14 days.** The page shows the day. Then sign in again.

**Disconnecting here is not enough.** Also remove the access in moomoo's developer console, at `https://open.moomoo.com/dashboard`.

### Interactive Brokers

It allows one connection of this kind for each account and username. If you connect this site, it ends the connection of Claude, ChatGPT or any other assistant, and the other way round. On their page choose **Review & Approve**. Never choose **Autonomous**. The site refuses such a connection and ends it.

## Interactive Brokers: before IBKR_DRAFTS

A draft is not an order yet. It waits at Interactive Brokers under **Orders & Trades, AI Instructions** until you submit it there, and it should expire after seven days. Interactive Brokers does not document this part for websites, so a person has to check it once. Leave `IBKR_DRAFTS` empty until the first three points are done.

1. **Ask for permission.** Write to them in Client Portal, in the category **API**, under **Third-Party Platform Connection**. Ask whether your website may connect to their AI server for your own account.
2. **Connect for viewing only.** If this fails and the log in Vercel says `HTTP 403`, they do not accept your website yet. Stop and ask them. If it works, compare the shares and the cash with their app.
3. **Look at the log in Vercel** for the time when you connected. If it says "did not say in its answer who it is (no iss)", the site could not check that it was really Interactive Brokers that sent you back. Ask them about it before you go on. If it says "was not kept", the line also has the rights they gave and the ones the site had asked for. Ask them why these differ.
4. **Turn drafts on.** Set `IBKR_DRAFTS` to `on`. `LIVE_ORDERS` must be `on` too. Redeploy and connect again. If they refuse the rights, or the page then says that they did not allow drafts, set `IBKR_DRAFT_SCOPES` to `mcp.read mcp.write`, redeploy and try once more. The right to submit orders, `mcp.orders.submit`, is never asked for, even if you type it there.
5. **Save one draft:** one share, with a limit far below the price. Compare in AI Instructions the account, the stock, buy or sell, the number, the kind of order, the limit, how long it is good for, and when the draft expires.
6. **Delete it on this site**, and check that it is gone there.
7. **Save another and reject it there.** It should disappear from the list on this site.
8. **Save one market order as a draft** while the market is open. Check it in the same way, and reject it. Do not submit it.
9. **Disconnect.** In Client Portal, under **Settings, Manage Third-Party Consents**, the site must be gone.

If one of these is not as described, set `IBKR_DRAFTS` back to empty and redeploy.

Interactive Brokers may change its tools at any time. The site notices this and stops saving drafts until you connect again. The log in Vercel names the tools that changed. Repeat points 5 and 6 after connecting.

## Switch everything off, fast

The first step works at once. The settings need a new deployment, and an older deployment keeps its old settings at its own address, so do not begin with them.

1. **End the connections.** Press **Disconnect** beside each broker on the Trading page. If you cannot sign in, or want to stop everybody, run this in the Supabase SQL editor:

   ```sql
   delete from public.broker_connections;
   ```

   It removes the saved keys and sign-ins of all users, for every deployment that uses this database. An order that somebody confirmed in the two minutes before may still go out.
2. **Take the access away at the brokers.** This also helps if somebody has copied a key.
   - Alpaca: make new keys on its website. The old ones stop working.
   - SnapTrade: make a new key at `https://dashboard.snaptrade.com/api-key`.
   - moomoo: remove the access at `https://open.moomoo.com/dashboard`.
   - Interactive Brokers: Client Portal, **Settings, Manage Third-Party Consents**. **Disconnect** on the Trading page asks for this by itself, the SQL line does not.
3. **Cancel open orders and reject drafts in the app of each broker.** Nothing above takes back an order that was already sent.
4. **Turn off the settings.** Remove `LIVE_ORDERS`, `IBKR_DRAFTS` and `BROKER_OWNER_IDS` in Vercel and redeploy.

To stop only new real orders and keep looking at your accounts, step 4 with `LIVE_ORDERS` alone is enough.

## Before anybody else may connect

So far this is a tool for your own accounts. Do not add another person to `BROKER_OWNER_IDS` before you have these answers, in writing. An Alpaca practice account is open to everybody already.

| Company | Why you have to ask | What to ask |
| --- | --- | --- |
| Robinhood | Its customer agreement asks for written consent before anybody builds a product on its AI server. This site does not use that server directly. It goes through SnapTrade. | May readers of my website connect their own accounts through SnapTrade and send orders that they confirm themselves? Do you need to approve this? |
| moomoo | The licence that each user accepts while connecting is personal and not commercial, whether you charge money or not. | May a public website let its users connect their own accounts, see their holdings and send orders that they confirm themselves? In which countries? |
| Interactive Brokers | None of its public pages says that a website with many users may use its AI server. | May a public website connect its users' own accounts to your AI server, to show holdings and to save drafts? Do I have to register, and may all users share one registration? |
| SnapTrade | A Personal key is for one person. You must not share it, and others must not give you theirs. | Which plan and which kind of key do I need for a website with other users? May it trade at Robinhood Agentic, moomoo and Webull? What must users agree to? |

Two more things:

- A plan of SnapTrade for companies works in another way than a Personal key. The site needs new code for it.
- These answers are about the contracts. Whether the law asks you for a licence when other people trade through your site is a question for a lawyer.
