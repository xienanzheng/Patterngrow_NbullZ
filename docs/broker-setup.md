# Setting up the brokers

This guide is for the person who runs the site. It says what the Trading page can do, how to try it without any broker, and in which order to switch it on. The steps at each broker, such as making a key, are on the Trading page itself, under **Connect a broker**.

Until you set anything, no broker can be connected and no order with real money can be sent. The rest of the site works as before.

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
- A market purchase with real money must fit into the cash with 2% to spare, because it may cost more than the last price. The two limits count the last price. A limit order is exact, because you type the most that a share may cost.
- While the US market is closed, a limit order waits at the broker for the next trading day. A market order with real money is not sent then.

## Try it on your own computer first

The practice brokers are a small program that answers as Alpaca, SnapTrade, moomoo and Interactive Brokers would. The accounts, stocks and orders in it are made up, and it never contacts a real broker. The site has to run on your computer first, see [Getting started](../README.md#getting-started-local-development).

**Use a second sign-in for this, not your own.** The site on your computer uses the same database as the live site, unless you gave it another one. If you connect a practice broker with your own sign-in, it takes the place of your real connection. If new sign-ups are off, use a second Supabase project instead, with [all the tables](../README.md#supabase-configuration-checklist).

1. Make the tables. In Supabase, open the SQL editor. Copy the whole text of each of these files into it and press **Run**, one after the other: `backend/sql/user_preferences.sql`, `backend/sql/my_page.sql` and `backend/sql/broker_accounts.sql`. You can do this while the earlier version of the site is live, because that version keeps working on the new tables. Each file is safe to run again. If the last one says that `broker_connections` does not exist, run `backend/sql/features.sql` and then that file again.
2. Put these lines in `backend/.env`. After `BROKER_ENCRYPTION_KEY=` comes the text that the command `openssl rand -base64 32` prints. Make a new one for your computer, and do not copy the one of the live site. `BROKER_OWNER_IDS` stays empty until step 5. In `frontend/.env`, `VITE_API_BASE_URL` stays empty, or you end on a page that does not exist when you come back from moomoo or Interactive Brokers.

   ```
   BROKER_ENCRYPTION_KEY=
   BROKER_OWNER_IDS=
   LIVE_ORDERS=on
   IBKR_DRAFTS=on
   BROKER_TEST_SERVER=http://127.0.0.1:4010
   ```

3. Start three programs, each in its own window. If one of them was running, stop it first, because the settings are read when it starts.

   ```
   cd backend  && npm run fake-brokers
   cd backend  && npm run dev
   cd frontend && npm run dev
   ```

4. Open `http://localhost:5173/dashboard?tab=trading` in a private window and sign in with the second sign-in. The address has to start with `localhost`. In an ordinary window you may still be signed in as yourself, and opening the page as yourself can be enough to change the Alpaca connection that you saved on the live site.
5. The page says that real accounts are only for people who are listed. Open **Is this your site?**, press **Copy my user ID**, put the ID in `BROKER_OWNER_IDS`, start the backend again and reload the page.
6. Look at the window of the backend. If it warns that this server asks the real brokers, stop and correct `BROKER_TEST_SERVER`.
7. Press **Connect a broker**. Begin with Alpaca, and then look at the window of the practice brokers. It must show a line for each request. If it stays empty, the site is not using them, so stop and check `BROKER_TEST_SERVER`. Never sign in at a real page of moomoo or Interactive Brokers during this practice.

   For each broker you want to try, make the choice in this table, press **Show the steps** under the title, and go straight to the part in the last column. The other steps are for the real broker. The window of the practice brokers shows the made-up keys. For the next broker press **All choices**.

   | Broker | Which broker do you use? | Title | What to do there |
   | --- | --- | --- | --- |
   | Alpaca | **Another broker** | Practise with an Alpaca paper account | Type the keys at **Connect it here** |
   | SnapTrade | **Another broker** | Connect your broker through SnapTrade | Tick the box and type the keys at **Connect SnapTrade here** |
   | moomoo | **moomoo** | Connect moomoo to this site | Press **Continue to moomoo**. You come back at once |
   | Interactive Brokers | **Interactive Brokers** | Connect Interactive Brokers to this site | Press **Continue to Interactive Brokers**. You come back at once |

8. Order something. Each account there has 5,000 dollars and ten shares of AAPL, and every stock costs 100 dollars. Orders are never filled, so you can cancel them, except `ASKS` at SnapTrade. A limit order works at any time. A market order in an account with "real" money works only while the US market is open.

Four made-up tickers show what happens when something goes wrong:

| Ticker | What the practice broker does | What you should see |
| --- | --- | --- |
| `NOPE` | refuses the order | the words of the broker |
| `LOST` | takes the order, then drops the connection | it is not known whether the order was placed. At Interactive Brokers the site finds the draft |
| `SLOW` | takes the order, then answers too late | the same, after 10 to 20 seconds |
| `ASKS` | asks something first at moomoo, and waits for a yes in the app at SnapTrade | at moomoo a question that you answer. At SnapTrade an order that waits for you. Elsewhere it is an ordinary order |

Good to know:

- The site keeps one Alpaca connection, so the keys for "real" money take the place of the ones for practice money.
- **Add a brokerage** does not work there. One brokerage is connected already.
- Two "real" orders in one account need about a minute between them, as they do on the live site. The limits count as well. If you reach the one for 24 hours, set a higher `ORDER_DAILY_MAX_USD` in `backend/.env`.
- The practice brokers forget all orders when you stop them.
- `BROKER_TEST_SERVER` only takes an `http` address at `localhost` or `127.0.0.1`. Written in any other way it is ignored, and on Vercel it always is. The site then asks the real brokers, and the log in the window of the backend warns you of that.

When you are done, press **Disconnect** beside each broker, press it again when it says **Confirm?**, and check that the broker is gone from the list. Then change `backend/.env` and start the backend again:

- Remove the line `BROKER_TEST_SERVER`. From then on the site on your computer talks to the real brokers.
- Set `BROKER_ENCRYPTION_KEY`, `LIVE_ORDERS` and `IBKR_DRAFTS` back to empty. Otherwise the site on your computer could change a connection of the live site, and real orders and drafts could go out.
- If you raised `ORDER_DAILY_MAX_USD`, put the old number back.

**Connect your real accounts on the live site, not from your computer.** There is one connection for each sign-in and broker, and it opens only with the key it was saved with. So a connection from your computer works only there, until you connect again on the live site. At Interactive Brokers each new connection also ends the other one.

### If the page still says that it is not set up

"Connecting a broker is not set up on this site yet." can mean three things:

- **The tables are missing.** Run the files of step 1.
- **The key is missing or not right.** `BROKER_ENCRYPTION_KEY` is the whole text that `openssl rand -base64 32` prints: 44 characters that end in `=`, without quotes or spaces.
- **The server has not read the key yet.** Start the backend again, or deploy again on the live site.

The log of the server names which one is missing, the tables or the key. It does so once after each start, when somebody who is listed in `BROKER_OWNER_IDS` opens the Trading page. If you are not listed yet, do step 1 of [Connect your accounts, and only look](#3-connect-your-accounts-and-only-look) first. On your computer the log is the window of the backend, and on the live site it is in Vercel under **Logs**.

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

1. Run the scripts before this version goes live. They are the three files in step 1 of [Try it on your own computer first](#try-it-on-your-own-computer-first), so skip this if you have run them on the database of the live site. The version before it keeps working on the new tables. Without them this version can place no order at all, not even in a practice account that is connected already.
2. Set `BROKER_ENCRYPTION_KEY` in Vercel.
3. In Vercel, open **Settings, Functions** and check that the maximum duration is 120 seconds or more. An order may wait more than a minute for a slow broker, and it must not be cut off on the way.
4. Deploy this version, or redeploy it if it is live already.

**Alpaca keys from the earlier version.** That version stored them as plain text. This one seals the keys of a reader the next time that reader opens My page or the Trading page. To see how many are still plain, run this in the Supabase SQL editor:

```sql
select count(*) from public.broker_connections where key_id is not null;
```

The earlier version also took the keys of real accounts from everybody. This one lets only the people in `BROKER_OWNER_IDS` use them. If you alone are listed, you can delete the others. Those readers lose nothing that they can still use here. Your user ID is on the Trading page, see step 3 below.

```sql
delete from public.broker_connections where is_paper = false and user_id <> '<your user ID>';
```

**If you go back to the earlier version.** It cannot read the keys that this version has sealed, although it says that Alpaca is connected. Everybody who uses Alpaca then has to disconnect it there and connect it again. When this version comes back, nothing has to be done.

### 2. A practice order

Do this before you connect a real Alpaca account. The site keeps one Alpaca connection, and new keys take the place of the old ones. If a real account is connected there from the earlier version, you connect it again in step 3.

1. On the live site, press **Connect a broker**, choose **None yet, let me practise** and press **Show the steps**. An Alpaca practice account is free.
2. Order one share with a limit far below the price, so that it is not filled.
3. Find the order in the list on this site and on the website of Alpaca, and cancel it here. **Cancel** needs a second press too, when it says **Confirm?**.

### 3. Connect your accounts, and only look

1. On the Trading page open **Is this your site?** and press **Copy my user ID**. Set it as `BROKER_OWNER_IDS` and redeploy.
2. Leave `LIVE_ORDERS` empty for now. No new order with real money goes out then, but **Cancel** on this page still cancels a real order, also one that you placed in the app of the broker.
3. Connect your broker with the steps on the page.
4. Compare the accounts, the number of shares and the cash with the app of the broker. Go on only if they are the same.

### 4. Real orders

Your first real orders are limit orders for one share.

1. Set `ORDER_MAX_USD` to a little more than the price of one share, and `ORDER_DAILY_MAX_USD` to about three times that.
2. Set `LIVE_ORDERS` to `on` and redeploy. The Trading page now shows both limits.
3. Buy one share with a limit far below the price. Find it in the app of the broker. Compare the account, the stock, the number, the limit and how long it is good for, which must be one day.
4. Cancel it on this site, and check in the app that it is gone.
5. Do this at every broker before you rely on it. Raise the limits when you are satisfied.

## What to know about each broker

### Alpaca

**Use limit orders for stocks that trade little.** The price on this site is the last trade at one exchange, IEX. For a stock that trades little there it is often older than five minutes, and then a market order with real money is refused.

### SnapTrade

**Whether your key may trade.** SnapTrade decides for each key and each brokerage. The site asks SnapTrade for this when it shows your accounts (`GET /snapTrade/partners`). After you connect, look under **Your brokers**. An account that cannot take orders says why:

- "Your SnapTrade key cannot place orders." means that the key may only read.
- "Your SnapTrade key cannot place orders at this brokerage." means that it may trade elsewhere, but not there. For both, ask the support of SnapTrade.
- "This brokerage was connected for viewing only." If there is a button **Sign in again** under it, use that and allow orders this time. If there is none, SnapTrade can only show accounts of this brokerage. By default this is so at Fidelity, Schwab, Interactive Brokers and the ordinary Robinhood account. Robinhood Agentic Trading is a connection of its own that can take orders.

**A limit order is safer.** SnapTrade gives no time with its price, so an old price or a halted stock cannot be seen here.

**Ten requests a minute.** SnapTrade answers no more than that for each account. If an order is refused because the broker could not be reached or is getting too many requests, wait a minute and review the order again. Nothing was sent when the page says so.

**Older orders are not counted.** Before each real order the site checks the cash and the shares, less what your other open orders need. SnapTrade's list of orders covers only the last 24 hours. An order that has waited longer, such as one that is good until you cancel it, is therefore not counted. Look for such orders in the app of the broker before you order here. If SnapTrade gives no list at all, for your key or for a brokerage, this site sends no orders there.

**Approvals at Robinhood.** Turn on **Trade approvals** in the Robinhood app before any order. An order then waits there until you say yes. Do not send it a second time.

### moomoo

**Use limit orders until you have checked the time of the price.** The site reads the last price of regular hours, with the time that moomoo gives for it. See it once, with `LIVE_ORDERS` on. On a trading day, between 8:00 and 9:30 in the morning in New York, review a limit order for one share of a stock that also trades before the opening, such as AAPL, and do not confirm it. It should say "This price is from", with the end of the trading day before. At a weekend this check proves nothing. Only then can the site tell an old price from a new one, which a market order needs.

**A purchase needs US dollars.** The account must hold enough of them, because the site sends no order with borrowed money. Change money into US dollars in the moomoo app first.

**moomoo may ask something before it takes an order.** Then you choose **Do not send** or **Send anyway**. A question that you said no to does not come back.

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

A practice account at Interactive Brokers counts as real money here, because they do not say which kind it is. So it needs `BROKER_OWNER_IDS` and `LIVE_ORDERS` too, and its drafts count against your limits.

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

1. **End the connections.** On the Trading page press **Disconnect** beside each broker, press it again when it says **Confirm?**, and check that the broker is gone from the list. If you cannot sign in, or want to stop everybody, run this in the Supabase SQL editor:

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

To stop only new real orders and keep looking at your accounts, step 4 with `LIVE_ORDERS` alone is enough. **Cancel** on the Trading page still cancels a real order then, also one that you placed in the app of the broker.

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
