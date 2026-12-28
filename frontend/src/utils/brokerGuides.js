// The guides that take a reader through connecting a broker, one action at a time. They were written from the official
// pages of the brokers, of Anthropic and of OpenAI, and nobody has tried them with an account. What those pages leave open
// is worded with "if" or "should". The steps on this site name the boxes and buttons of the Trading page.

const CHECKED_ON = '2026-12-26';

const CLAUDE_CONNECTORS = 'https://claude.ai/customize/connectors';
const CLAUDE_CONNECTED = 'https://claude.ai/customize/connectors/yours';
const CHATGPT = 'https://chatgpt.com/';
const CLIENT_PORTAL = 'https://www.interactivebrokers.com/sso/resolver?action=ACCT_MGMT_MAIN';
const MOOMOO_CONSOLE = 'https://open.moomoo.com/dashboard?tab=apps';
const SNAPTRADE_KEYS = 'https://dashboard.snaptrade.com/api-key';
const ALPACA_DASHBOARD = 'https://app.alpaca.markets/dashboard/overview';

/** `link` is a page to open for this step. `only` is the choice that the step is for, or null for everybody. */
const step = (text, link = null, only = null) => ({ text, link, only });

const ASSISTANTS = [{ id: 'claude', label: 'Claude' }, { id: 'chatgpt', label: 'ChatGPT' }];

const CHECK_THE_ORDER = 'Read the stock, buy or sell, the number of shares, the price and the account. AI assistants make mistakes, and Robinhood holds you responsible for every order.';

const signInAtRobinhood = [
  step('Look at the web address at the top of that page. The part before the first single slash must be robinhood.com or end in .robinhood.com. If it does not, close the page.'),
  step('Sign in with your Robinhood login. If the Robinhood app on your phone asks you to approve a sign-in, approve it only if you are signing in at that moment.'),
];

const openSeparateAccount = (assistant) => [
  step(`Follow Robinhood's prompts to open a separate account, which it calls an MCP account. ${assistant} can place orders only in this account. MCP is the standard that lets an AI assistant use another service.`),
  step('Read the agreements before you tap Agree. Robinhood treats that tap as your signature.'),
  step('If the screens offer limited margin, leave it unselected, or clear it if it is already chosen, so that you get a plain cash account. Limited margin would let orders use money from a sale that is not completed yet.'),
  step('If the screens ask you to add money, skip that for now if they let you. You add money after you have turned approvals on.'),
  step(`When you see what ${assistant} is asking to access, read it and approve it if you agree. This screen may come before or after the account screens.`),
];

const turnApprovalsOn = (assistant) => [
  step('On your phone, open the Robinhood app and select the tab for your MCP account. Some Robinhood pages call it the Agentic account.'),
  step(`Tap the line that shows your connected agent to open Agent Settings. The agent is ${assistant}, so choose ${assistant} if several are listed.`),
  step(`Under Safety Controls, turn on Trade approvals if it is off, which is the default for outside assistants. With it on, orders that ${assistant} proposes wait until you review and place them yourself in the Robinhood app. If you cannot find it, add no money and ask Robinhood first.`),
];

const ADD_MONEY = {
  title: 'Add money',
  optional: true,
  steps: [
    step('Check once more that Trade approvals is on. Then select Account (the person icon) in the Robinhood app, then Transfers, then Transfer. If you do not see Transfers, select Menu (3 bars) first.'),
    step('Select Transfer money between accounts and enter an amount you have set aside for this. Money from a very recent sale may not be ready to move yet.'),
    step('If you see your MCP account in the list, choose it as the account that receives the money, and choose where the money comes from. Then review the transfer and submit it. If your MCP account is not there, stop and ask Robinhood.'),
  ],
};

const ROBINHOOD_BEFORE = [
  'A Robinhood individual investing account that is open and in good standing. Robinhood calls it your primary account.',
  'Fewer than 10 individual investing accounts at Robinhood, counting any you have closed. The separate account you are about to open counts toward that limit.',
  'The Robinhood app on your phone, signed in, with its notifications allowed. That is where you turn approvals on and decide about orders.',
];

const robinhoodPrivacy = (assistant) => `A decision about privacy. Besides account numbers, balances, holdings, transactions and past orders, Robinhood's agreement lists your Robinhood bank and credit card activity, and the name, email and address on each account. ${assistant} will be able to read them.`;

const robinhoodMore = (assistant) => [
  'One MCP account can have several assistants connected to it. If you connect more than one, check Trade approvals for each of them.',
  'Keep the separate account a plain cash account. If you have more than one margin account, Robinhood may use what is in one to cover a shortfall in another.',
  "The connection also covers options and crypto. Options are contracts on a stock's future price. You can lose the whole amount quickly, and with some kinds more than you put in.",
  "Type your Robinhood password and security codes only on Robinhood's own sign-in page, never in a chat. If somebody who claims to be from Robinhood asks you for them, it is a scam.",
  `This connection runs only between ${assistant} and Robinhood. Any other connection you set up on this page is separate from it.`,
  "US-listed stocks and funds cost $0 commission in Robinhood's app and on its website, but its fee schedule does not mention orders from an assistant. So check the cost on the review screen. Small regulatory fees can apply when you sell, and buying shares of some French, Italian or Spanish companies adds 0.2% to 0.4%.",
  'Options cost $0.04 per contract to buy and again to sell. Options on an index add $0.50 per contract, or $0.35 with a Robinhood Gold subscription, plus exchange fees.',
  "Crypto is not free. At Robinhood's usual setting about $0.95 of every $100 you buy or sell is built into the price, and its other setting charges a fee of up to 0.95%. Crypto orders through an assistant are not available in some states, including New York.",
];

const leaveRobinhood = (assistant, inAssistant, inChats) => [
  step(`In the Robinhood app, open your MCP account tab and tap your connected agent. If you see Disconnect beside ${assistant}'s name, press it. If not, go on with the next step.`),
  ...inAssistant,
  step(`Open the MCP account tab in the Robinhood app again. If ${assistant} still shows as a connected agent, contact Robinhood Support in the app or on this page.`, 'https://robinhood.com/contact'),
  step('In the Robinhood app, select Account (the person icon), then Menu (3 bars), then History, and look under Pending. Removing the connection does not cancel orders already sent.'),
  step('To stop a waiting order, select it, check the details, and select Cancel order.'),
  step('Shares bought there stay in the separate account until you sell or move them. To move them, select Account, then Transfers or Transfer, then Transfer assets between accounts, and choose the MCP account if you see it there.'),
  step('To take your money out, select Account, then Transfers, then Transfer, then Transfer money between accounts. Choose the MCP account as the account the money comes from, if you see it there. If you do not see Transfers, select Menu (3 bars) first.'),
  step('If you also want to close the separate account, first make sure that it holds no shares, no crypto and no money, and that nothing is pending.'),
  step('To close it, select Account, Menu (3 bars), Settings and Deactivate an account, and choose the MCP account if you see it there. It cannot be reopened later, and it still counts toward the limit of 10 accounts.'),
  ...inChats,
];

const signInAtIbkr = [
  step("IBKR's own sign-in page opens. Before you type, look at the site name, the part of the address before the first single slash. It must end in .ibkr.com or .interactivebrokers.com. If it does not, close the page."),
  step('Type your IBKR username and password on that page and press Login.'),
  step('Confirm the sign-in the way you usually do with IBKR, for example in the IBKR Mobile app or with a text message code. If the page still shows Login after that, press it again.'),
];

const agreeAtIbkr = (what) => [
  step('Read each agreement, type your name exactly as the page shows it, and press I Acknowledge. On a phone the button can read I Agree.'),
  step(`If IBKR asks how ${what} may trade, choose Review & Approve, never Autonomous. IBKR's guides do not show this question or whether an answer is already filled in, so look before you go on.`),
  step('If you have more than one account, pick the one you want under Choose an account to grant access. Only one can be connected.'),
];

const GIVE_ACCESS = step('Read the list of permissions and press Give Access. On a phone this button can read I Agree.');

/** The draft is the same everywhere, but each app of IBKR shows it in another place, so this part asks for the app. */
const lookAtDraft = (...askForOne) => ({
  title: 'Look at a draft in IBKR',
  optional: true,
  choices: [
    { id: 'website', label: "IBKR's website" },
    { id: 'phone', label: 'The phone app' },
    { id: 'desktop', label: 'IBKR Desktop' },
    { id: 'workstation', label: 'Trader Workstation' },
  ],
  steps: [
    ...askForOne,
    step("Sign in to Client Portal, which is IBKR's website for customers.", CLIENT_PORTAL, 'website'),
    step('Press Menu at the top left, then Trade, then Orders and Trades, and open the AI Instructions tab.', null, 'website'),
    step('Open IBKR Mobile, tap the Portfolio icon in the bar at the bottom, and open the AI Instructions tab. If you do not see the tab, swipe the row of tabs sideways.', null, 'phone'),
    step('Open Portfolio in IBKR Desktop and choose the AI Instructions tab.', null, 'desktop'),
    step('In the layout called Mosaic, press the + icon in the Activity panel and add AI Instructions.', null, 'workstation'),
    step('Compare every line of the draft with what you wanted: the company, buy or sell, the number of shares, Limit or Market, and the price. Day means the order is for one trading day, and GTC means it stays open until you cancel it.'),
    step('If anything is wrong, or you were only trying this out, press Reject. That removes the draft.'),
    step('Only if you want the order to go out for real, press Review & Submit. If an order form opens first, check it once more before you send it.'),
    step('You can also do nothing. A draft that you do not submit ends by itself after 7 days.'),
  ],
});

const IBKR_COST = "IBKR charges nothing extra for the connection. If you submit an order, IBKR's usual commission and fees apply.";
const IBKR_LOGIN = 'Your IBKR username and password, and the phone or security card you use to confirm a sign-in.';
const IBKR_DRAFT = 'One word to know. IBKR calls a draft an instruction. It is a saved request. In the mode this guide uses, called Review & Approve, nothing is bought or sold until you submit it inside IBKR.';
const IBKR_CONTROL = 'Never let an AI assistant use your browser or your computer while you are signed in to IBKR. It could press the same buttons as you. IBKR warns that such assistants get full control of the account, without any limits.';

const IBKR_MORE = [
  'If you chose Autonomous by mistake, remove the access as shown under How to disconnect, look at your open orders, and connect again with Review & Approve.',
  "Treat Review & Submit as the button that makes the order real. A draft can be several days old, so look at today's price first. A market order has no price limit and takes whatever the market gives.",
  'IBKR sends a message to your phone when a draft is saved. If you did not ask for one, press Reject and remove the access.',
  "A stock in a currency you do not hold costs more. IBKR's automatic exchange usually adds about 0.03% to the exchange rate. A margin account, which is an account that may borrow, does not exchange by itself, so a purchase can become a loan with interest.",
  'Prices can be delayed unless you pay IBKR for live market data.',
];

const REJECT_DRAFTS = step('If drafts are still waiting, open the AI Instructions tab in IBKR and press Reject on each one. IBKR does not say whether removing the access deletes them.');

const openConsents = [
  step('Press the head and shoulders icon at the top right, then Settings.'),
  step('Choose Manage Third-Party Consents. On some screens it reads 3rd Party Consents.'),
];

const CONSENT_IS_GONE = step("Open the same list again and check that the line is gone. If it is still there, ask IBKR's Client Services to remove the access.");

const ordersLeftAtIbkr = [
  step('Press Menu at the top left, then Trade, then Orders and Trades, and look for orders that are still open. Removing the access does not cancel an order that was already submitted.'),
  step('If you no longer want an open order, point at it and press the blue dots on its right side. Choose Cancel, then Accept.'),
];

const signInAtMoomoo = [
  step('Look at the address at the top of the browser. Go on only if its first part, before the first single slash, ends in .moomoo.com, for example passport.moomoo.com or webapi.moomoo.com.'),
  step('Sign in with the moomoo account that holds your shares.'),
];

const finishAtMoomoo = [
  step('Open and read the licence and the disclaimer. Their names at the bottom of the page are links.'),
  step('If you accept both, tick the box beside "I acknowledge and agree to the".'),
  step('Press Confirm.'),
];

const MOOMOO_LOGIN = 'Your moomoo sign-in and your trade password. The trade password is a second password that protects trading. In the moomoo app it is under Me, Settings, Passwords & Security. If you have none yet, set one first.';
const MOOMOO_ENGLISH = "The names on moomoo's page are given here as its English version shows them.";
const MOOMOO_LICENCE = 'The licence you accept is for your own personal use, not for a business. It also says that most disputes go to arbitration, which is a private decision instead of a court.';

const leaveMoomoo = (who) => [
  step("Open moomoo's developer console, the page where moomoo lists every service you let in, and sign in. Do this too, because the permission at moomoo stays open until you end it there.", MOOMOO_CONSOLE),
  step('In the menu on the left, choose OAuth Authorized.'),
  step(`Find each entry that belongs to ${who}. If you do not know the name, the date beside Authorized shows when you let it in.`),
  step('Press Revoke, which means end the permission. An entry marked Expired has no such button and needs nothing.'),
  step('In the window called Revoke Session, press Revoke again. moomoo says there that access ends at once.'),
  step(`Look at the list again. No entry for ${who} should still be marked Active.`),
];

// The sign-in page of a broker takes the place of this one, so the steps there have to be read in another tab.
const SECOND_TAB = step('Open this guide in a second tab with the link below, so that you can keep reading there. The next page takes the place of this one. Stay in this browser.');

/**
 * Each guide belongs to one way to connect. `choices` is what the reader picks before the first step, and a part can have
 * choices of its own. `ends` is what a part ends in on this page: the form or button that connects, or the button for a
 * brokerage at SnapTrade.
 */
export const GUIDES = [
  {
    id: 'snaptrade-site',
    broker: 'snaptrade',
    way: 'site',
    title: 'Connect your broker through SnapTrade',
    gives: 'Shows what you hold at Robinhood, moomoo, Webull or another broker that SnapTrade connects for you. Where SnapTrade and your broker allow it, it also sends the orders that you typed and confirmed yourself.',
    who: 'Only the person who runs this site, for their own accounts. moomoo: US and Canada. Webull: US, Brazil and Canada, no joint accounts. Robinhood: US, UK and EU to look only, and Robinhood Agentic Trading in the US to order too.',
    cost: "SnapTrade Personal is free at present and asks for no credit card. Your broker's own fees still apply to orders.",
    before: [
      'SnapTrade is a company that links brokerage accounts to other tools. A key is a pair of codes that lets this site ask SnapTrade for your account details.',
      'Use this guide only if you run this site yourself. SnapTrade says that a Personal key is for your own tools, and that you must not share it with other people or give it to other apps.',
      'The login of your broker, and a phone with an authenticator app. That is an app that shows a new six-digit code every 30 seconds, such as Google Authenticator or Microsoft Authenticator.',
      'For Robinhood Agentic Trading, a computer and not a phone. SnapTrade says that this sign-in has to be done on a computer for now. Have the Robinhood app on your phone as well, because you change a safety setting there.',
    ],
    // `broker` is the answer to "Which broker do you use?" that a choice belongs to.
    choices: [
      { id: 'robinhood', label: 'Robinhood, to look only', broker: 'robinhood' },
      { id: 'agentic', label: 'Robinhood Agentic Trading, to order too', broker: 'robinhood' },
      { id: 'moomoo', label: 'moomoo', broker: 'moomoo' },
      { id: 'webull', label: 'Webull', broker: 'webull' },
      { id: 'other', label: 'Another broker', broker: 'other' },
    ],
    // A `shared` part is the same for every broker, so it is done once.
    parts: [
      {
        title: 'Open a SnapTrade account',
        optional: false,
        shared: true,
        steps: [
          step("Open SnapTrade's sign-up page, choose Personal and press Continue. The other choice, Commercial, is for apps that other people use.", 'https://dashboard.snaptrade.com/signup'),
          step('Fill in the form with your email address, your full name and a new password. If it also asks how you will use SnapTrade and how you heard of it, pick any answers that fit.'),
          step("Press Sign up. This accepts SnapTrade's Terms of Service and Privacy Policy, which are linked on the same page."),
          step("Open the email from SnapTrade and confirm your address with the link or the code in it. If SnapTrade still shows Verify your email after that, press I've verified."),
          step('Back in SnapTrade, press Get started.'),
          step('On the screen Connect your first account, add nothing and press Continue. You add your broker later, from this page.'),
          step("On the screen Access your data, choose SDKs and press Continue. SDKs is SnapTrade's word for using your data in a tool of your own."),
          step('Press Go to dashboard.'),
        ],
      },
      {
        title: 'Make your key',
        optional: false,
        shared: true,
        steps: [
          step("Open SnapTrade's API Keys page and, when it asks, turn on two-factor authentication with the authenticator app on your phone. From then on, signing in takes a code from your phone as well as your password.", SNAPTRADE_KEYS),
          step('Save the recovery codes that SnapTrade gives you in a safe place. They let you in if you lose your phone.'),
          step('On the API Keys page, create your Personal key. It is made of two codes, a Client ID and a Consumer Key. Leave that page open.', SNAPTRADE_KEYS),
        ],
      },
      {
        title: 'Connect SnapTrade here',
        optional: false,
        shared: true,
        ends: 'connect',
        steps: [
          step('In the form below, press Read the terms and read them. Tick the box above that link only if you agree. The boxes for the key open then.'),
          step('Copy the Client ID from SnapTrade and paste it into the box Client ID.'),
          step('Copy the Consumer Key from SnapTrade and paste it into the box Consumer key.'),
          step('Press Agree and Continue.'),
        ],
      },
      {
        title: 'Go to your broker',
        optional: false,
        ends: 'brokerage',
        steps: [
          SECOND_TAB,
          step("Press Add a brokerage, and SnapTrade's own page opens. Its link stops working after five minutes, so press the button again if you were away longer."),
        ],
      },
      {
        title: 'Give access to your broker',
        optional: false,
        steps: [
          step("Read what the first SnapTrade screen says about access, then press Continue, which also accepts SnapTrade's terms. If it says read-only, this connection can show holdings but cannot place orders."),
          step('On the screen Select your institution, choose Robinhood and press Continue. This one is for viewing only.', null, 'robinhood'),
          step('On the screen Select your institution, choose Robinhood Agentic Trading and press Continue. Plain Robinhood is for viewing only.', null, 'agentic'),
          step('On the screen Select your institution, choose Moomoo and press Continue.', null, 'moomoo'),
          step('On the screen Select your institution, choose Webull, or Webull Canada for an account there, and press Continue.', null, 'webull'),
          step('On the screen Select your institution, choose your broker and press Continue. If it is not in the list, SnapTrade cannot connect it for you at present.', null, 'other'),
          step("Press Continue on the next screen, and your broker's own page opens. Check that the address at the top of the browser belongs to your broker."),
          step('Sign in there and read which access the page lists. Approve it only if you agree.'),
          step('If Robinhood asks you to open a separate account, follow its screens. If they ask you to add money, skip that for now if they let you. Orders can use only the money you move into that account.', null, 'agentic'),
          step('When SnapTrade says Connection Complete, press Finish. Your browser should then come back to this page.'),
        ],
      },
      {
        title: 'Make every order wait for you',
        optional: false,
        steps: [
          step('Do this before any order. Open the Robinhood app and select the tab of the separate account, which Robinhood calls an MCP account.', null, 'agentic'),
          step("Tap your connected agent, which is Robinhood's word for the outside tool.", null, 'agentic'),
          step('Under Safety Controls, turn on Trade approvals if it is off, which is the default for outside tools. While it is off, orders can go through without your yes in the Robinhood app. If you cannot find it, send no orders through this connection and ask Robinhood first.', null, 'agentic'),
        ],
      },
      { ...ADD_MONEY, steps: ADD_MONEY.steps.map((one) => ({ ...one, only: 'agentic' })) },
      {
        title: 'Add another broker',
        optional: true,
        steps: [step('Press Add a brokerage beside SnapTrade at the top of Your brokers, and go through the same screens again. One SnapTrade account should hold up to 20 connections.')],
      },
    ],
    check: "Your brokers on this page lists your broker with its value and cash. Choose the account in the order form to see what it holds, and compare one holding with the broker's own app. The number of shares should match. Some brokers send new figures only once a day, so a trade from today can be missing. On SnapTrade's Connections page, a working broker says Active. If it also says Read-only there, it can show holdings but not place orders. You do not need to place an order.",
    safety: [
      'SnapTrade does not ask you before each order. It leaves that to the tool that holds your key, so anybody who has both codes could trade without your yes. This site sends nothing until you have checked the order and confirmed it yourself.',
      'The Consumer Key is secret. It opens your account details and can place orders, so treat it like a password. Put it in no email, no chat and no screenshot.',
      'With Robinhood Agentic Trading, turn on Trade approvals in the Robinhood app before any order, and keep it on. It is off by default for outside tools. With it on, an order that you confirm here still waits in the Robinhood app until you place it there. Do not send it a second time.',
      "Never type your broker's password into this site. Type it only on your broker's own page, opened from the SnapTrade page.",
    ],
    more: [
      'If somebody may have seen your Consumer Key, make a new key on the API Keys page of SnapTrade at once, because this stops the old one. Then look in the app of your broker for orders you do not know, and tell the support of SnapTrade.',
      'Robinhood says that a connected outside tool can read all your Robinhood accounts, including their numbers. It can trade only in the separate account.',
      'Robinhood Agentic Trading works only if both Robinhood and SnapTrade allow it for you. Robinhood UK ISA accounts cannot be connected.',
      'The Client ID only names your key, but SnapTrade asks you to keep both codes to yourself. Never paste in the key of another person, and never give anybody yours.',
      'If you lose both your phone and your recovery codes, SnapTrade may have to delete your account so that you can start again.',
      'moomoo stops the connection after 30 days, and you must sign in again. Until you do, the figures shown can be old. Renew the connection you have and do not add moomoo a second time.',
      'Webull allows only one active connection. Connecting the same Webull account again replaces the earlier one.',
      'Disconnecting does not take back an order that was already sent. Cancel open orders first, here or in the app of your broker.',
      'Orders with real money have a switch of their own on the server. Your brokers on this page says whether it is on.',
      'The prices from 100 dollars a month on the site of SnapTrade are for companies.',
    ],
    disconnect: [
      step('On this page, press Disconnect beside SnapTrade, then press it again when it says Confirm?. This removes your key from this site only, and SnapTrade stays linked to your broker.'),
      step("Open SnapTrade's Connections page and remove the broker there. This cannot be undone, but you can connect it again as new.", 'https://dashboard.snaptrade.com/connections'),
      step("Open SnapTrade's API Keys page and regenerate your key, which means that you make a new one. The old Consumer Key then stops working everywhere, and you paste the new one nowhere.", SNAPTRADE_KEYS),
      step('If you see a way to disconnect in the settings of your connected agent in the Robinhood app, use it too. Robinhood says that you can do this there at any time, but not where.', null, 'agentic'),
      step("Sign in on moomoo's developer site and open Dashboard. If SnapTrade is listed there, revoke it, which means that you take its access away.", 'https://open.moomoo.com/', 'moomoo'),
      step('To erase everything at SnapTrade, open Workspace Settings and choose Delete workspace at the bottom of the page. Pick a reason, type your email address and delete, which also ends your key and every connection.', 'https://dashboard.snaptrade.com/home'),
    ],
    checkedOn: CHECKED_ON,
  },
  {
    id: 'moomoo-site',
    broker: 'moomoo',
    way: 'site',
    title: 'Connect moomoo to this site',
    gives: 'Shows your moomoo holdings on this page. If you allow it at moomoo, it also sends orders for US stocks and funds that you typed and confirmed yourself.',
    who: 'Accounts at moomoo in the United States, Singapore, Australia, Malaysia and Canada. An account at moomoo Japan can be shown here, but this site sends no orders for it. An account at Futu Hong Kong does not work.',
    cost: "moomoo charges nothing extra for orders sent this way, and its usual fees apply to every order. This site cannot show the fee before you confirm, so look at moomoo's fee list first.",
    before: [
      MOOMOO_LOGIN,
      'moomoo asks for the trade password even if you only want to see your holdings here.',
      'One browser from start to finish. A sign-in that you start here works only in the same browser and for ten minutes. If the time runs out, start again.',
      'If your account is at moomoo Australia, read the point about Australia under More to know first.',
      MOOMOO_ENGLISH,
    ],
    choices: [],
    parts: [
      {
        title: 'Start on this page',
        optional: false,
        ends: 'connect',
        steps: [SECOND_TAB, step("Press Continue to moomoo. moomoo's own page opens.")],
      },
      {
        title: 'Choose what this site may do',
        optional: false,
        steps: [
          ...signInAtMoomoo,
          step('Under Authorized Accounts, open Select accounts and tick the account that this site may use. No account is ticked at the start.'),
          step('Leave Market Quote ticked, which is for share prices. Do not use Select all, because it ticks every box.'),
          step('Untick Watchlists if you see it. This site does not need to change your lists of followed shares.'),
          step('Tick Trade Query, so that this site can show your money, holdings and orders. This box starts unticked.'),
          step('Leave Trade Execution as it starts, unticked, if you only want to look. Tick it only if you want to send real orders from this site.'),
        ],
      },
      {
        title: 'Finish at moomoo',
        optional: false,
        steps: [
          ...finishAtMoomoo,
          step('moomoo opens a window called Enter the trade password of, followed by the name of your moomoo company. Type your trade password there.'),
          step("If moomoo asks for one more identity check, finish it on moomoo's page. You should not need to press Confirm a second time."),
          step('Wait until the browser brings you back to this page. Do not close it before that.'),
        ],
      },
    ],
    check: "This page says that moomoo is connected and lists it under Your brokers. Choose the account in the order form to see what it holds, and compare one holding, and its number of shares, with the moomoo app. You can also open moomoo's developer console and choose OAuth Authorized. This connection should be there, marked Active, with only the permissions and accounts you ticked. You do not need to place an order.",
    safety: [
      'Trade Execution means real orders with real money. If you only want to look, leave it unticked. This site then has no permission at moomoo to place, change or cancel an order.',
      'This site sends an order only after you typed it, saw it in full and confirmed it. It never sends one by itself. Read the company, buy or sell, the number of shares, the price and the account before you confirm.',
      'If this site says that it does not know whether an order went through, look in the moomoo app before you send it again.',
      "Type your moomoo password and your trade password only on moomoo's own pages, after you have looked at the address as in the steps. This site never needs them.",
    ],
    more: [
      'moomoo can answer a risky order with a question or a warning. This site shows it to you, and the order goes on only if you say yes. If you do not understand it, say no.',
      'moomoo Australia has its own terms for this kind of access. They do not allow you to make it available to other people or companies. Ask moomoo before you connect an Australian account here.',
      'If you come back and see no holdings, the usual reason is that Trade Query or the account was not ticked. Connect again and tick both.',
      'By default moomoo ends the sign-in 14 days after you connect. This page shows the day. Sign in again when it has ended.',
      "To take a permission away, or if something looks wrong, end the permission in moomoo's developer console first, as shown under How to disconnect. Then connect again with fewer boxes ticked.",
      'Ending the connection does not cancel an order that was already sent. Look in the moomoo app for open orders.',
      'If you also tick a Futu Hong Kong account, both trade boxes turn grey and cannot be used. Untick that account.',
      'moomoo gives the fee only for an order that exists. Its fee list is linked from open.moomoo.com/api/overview/api-fee. Prices of US shares are free for now as a promotion.',
      'Orders with real money have a switch of their own on the server. Your brokers on this page says whether it is on.',
      MOOMOO_LICENCE,
    ],
    disconnect: [
      step('On this page, press Disconnect beside moomoo, then press it again when it says Confirm?. This site then deletes the sign-in it saved.'),
      ...leaveMoomoo('this site'),
    ],
    checkedOn: CHECKED_ON,
  },
  {
    id: 'ibkr-site',
    broker: 'ibkr',
    way: 'site',
    title: 'Connect Interactive Brokers to this site',
    gives: 'Shows your Interactive Brokers (IBKR) holdings on this page. If drafts are switched on here, an order becomes a draft that waits in IBKR until you submit it there.',
    who: 'People with an open, funded IBKR account that they have the right to trade on. IBKR says the connection is not available in India or Japan. Drafts are for US stocks and funds in US dollars, in whole shares.',
    cost: IBKR_COST,
    before: [
      'IBKR allows one AI connection per account and per username, and this site uses that same connection. Connecting here ends the link to Claude, ChatGPT or any other assistant on the account. Connecting one of them later ends this one.',
      "IBKR's pages speak of an AI platform or AI service. Here that means this site.",
      IBKR_LOGIN,
      'Time to do it in one go. This site waits ten minutes for you to come back from IBKR, and there are long agreements to read. If the time runs out, press the button again.',
      IBKR_DRAFT,
      "Want to practise first? IBKR says Review & Approve also works with a paper account, which trades with practice money. IBKR's usual sign-in box has a switch between Live and Paper, but we could not find out whether it also appears here.",
    ],
    choices: [],
    parts: [
      {
        title: 'Start on this page',
        optional: false,
        ends: 'connect',
        steps: [SECOND_TAB, step('Press Continue to Interactive Brokers.')],
      },
      {
        title: 'Give access at IBKR',
        optional: false,
        steps: [
          ...signInAtIbkr,
          ...agreeAtIbkr('this connection'),
          step('If the page names the app that asks for access, it should say PatternGrow, which is this site. If it names another, press Deny Access.'),
          GIVE_ACCESS,
          step('Wait until your browser is back on this page. It says at the top of Your brokers whether Interactive Brokers is connected.'),
        ],
      },
      lookAtDraft(
        step('In the order form on this page, choose the account of Interactive Brokers. If it says No orders from here, you cannot save a draft, and the reason stands beside it.'),
        step('Fill in the ticker (the short code of the stock), buy or sell, the number of whole shares and a limit price, then press Review order. A limit price is the most you will pay, or the least you will accept when you sell.'),
        step('Read the review, tick I have checked this order and press the button that names your order. It is then saved in IBKR as a draft and is not sent to the market.'),
      ),
    ],
    check: "Your brokers on this page lists Interactive Brokers. Choose the account in the order form to see what it holds. The companies and the number of shares should match the Portfolio page in IBKR's own app. In Client Portal you can also open Settings, then Manage Third-Party Consents, where there should be a line for this site that shows when you gave the access. You do not need to save a draft to check the connection.",
    safety: [
      'Your yes is given inside IBKR. With Review & Approve, only you can turn a draft into an order, and confirming on this page only saves the draft.',
      'IBKR has a second mode called Autonomous, where a connected program sends real orders without asking you. Never choose it. This site does not need it.',
      'If the list of permissions at IBKR says that this site may send or submit orders, press Deny Access and tell the owner of this site.',
      IBKR_CONTROL,
    ],
    more: [
      "Type your IBKR password only on IBKR's own page. This site never asks for that password.",
      'If this page cannot tell whether a draft was saved, look at the AI Instructions tab in IBKR before you try again. Otherwise you may end up with two.',
      'The connection can read your balances, holdings, open orders and past trades. IBKR says it cannot withdraw or move money, or change your account settings.',
      'If your holdings stop loading and this page asks you to sign in again, another assistant may have taken over the one connection.',
      'Autonomous is off unless you set it up. For that you have to meet conditions at IBKR, move money into a separate part of the account and choose that mode. Never choose it for this connection.',
      ...IBKR_MORE,
      'Your figures leave IBKR when this page shows them. IBKR says it does not control what happens to them after that.',
    ],
    disconnect: [
      REJECT_DRAFTS,
      step('On this page, press Disconnect beside Interactive Brokers, then press it again when it says Confirm?.'),
      step("Sign in to Client Portal, IBKR's website for customers. Do this even after you pressed Disconnect here, to see for yourself that the access is gone.", CLIENT_PORTAL),
      ...openConsents,
      step('If this site is still in the list, press Revoke Access next to it. On a phone the button can read Revoke.'),
      CONSENT_IS_GONE,
      ...ordersLeftAtIbkr,
    ],
    checkedOn: CHECKED_ON,
  },
  {
    id: 'alpaca-site',
    broker: 'alpaca',
    way: 'site',
    title: 'Practise with an Alpaca paper account',
    gives: 'Lets you practise buying and selling US stocks on this page with pretend money, so no real money can be lost.',
    who: 'Anyone in any country with an email address, and every reader who is signed in here. You need no brokerage account, no deposit and no identity check.',
    cost: 'Free. You pay nothing to Alpaca for a paper account.',
    before: [
      'A paper account is a practice account. A new one starts with 100,000 pretend dollars.',
      'A key is a pair of codes that lets this site reach your practice account. Alpaca calls the two codes Key and Secret, or API Key and Secret Key.',
      'This page, open in its own browser tab. Alpaca shows the Secret only once, so you want to paste it straight away.',
      "An authenticator app on your phone. It is an app that shows a new six-digit code every 30 seconds. Alpaca's newest guide says that a practice account does not need it, but Alpaca may still ask for it when you sign up.",
    ],
    choices: [],
    parts: [
      {
        title: 'Open a practice account',
        optional: false,
        steps: [
          step("Open Alpaca's sign-up page and fill in the form. Country of Tax Residence is the country where you pay tax.", 'https://app.alpaca.markets/signup'),
          step('Press Sign up. The page speaks of a Trading API account, and that is the right one for practice too.'),
          step('Open the email from Alpaca and press Confirm Email. You arrive on your paper account.'),
          step('If you see Secure Your Account, press Activate. This adds a second lock. If you do not see it, go straight to the next part.'),
          step('Scan the square code on the screen with the authenticator app on your phone. Then press Next.'),
          step('Type the six digits that the app shows and press Confirm.'),
          step('Save the recovery code that Alpaca then shows in a safe place. It works once and lets you in if you lose your phone.'),
        ],
      },
      {
        title: 'Make a pair of keys',
        optional: false,
        steps: [
          step("Open Alpaca's dashboard. If Alpaca asks you to choose Individual Account or Business Account, do not go on there, because that is the form for a real account.", ALPACA_DASHBOARD),
          step('Look at the top left of the page. It must say Paper Trading. If it does not, press there and choose your paper account.'),
          step('Find the panel API Keys on the right side of the page and press Generate New Key. On some screens the button is called Generate New Keys.'),
          step('Leave the page open, and any small window with the codes too. The Secret disappears when you close, reload or leave it.'),
        ],
      },
      {
        title: 'Connect it here',
        optional: false,
        ends: 'connect',
        steps: [
          step('Copy the Key from Alpaca and paste it into the box Key ID below.'),
          step('Copy the Secret from Alpaca and paste it into the box Secret key. You do not need the line called Endpoint.'),
          step('Press Connect.'),
        ],
      },
    ],
    check: "Your brokers on this page lists Alpaca with Practice money and its cash. On a new account that is 100,000 dollars. Alpaca's own page shows a blue line saying that you are on Paper Trading and that no real money is used. You do not need to place an order.",
    safety: [
      'Paper keys do not work on a real Alpaca account. They often begin with PK, and keys of a real account often with AK. If yours begins with AK, do not paste it here and go back to Paper Trading.',
      'You do not need to apply for live trading, send an identity document or add money. If Alpaca offers this, you can ignore it.',
      'The Secret is secret. Do not email it, put it in a chat or take a screenshot of it. Alpaca asks you to keep the Key private too.',
      'Alpaca does not ask you before each order that comes in with your key. This site sends nothing until you have confirmed the order yourself. Orders in the practice account never use real money.',
    ],
    more: [
      'If you lose the Secret, make a new pair at Alpaca. The old pair then stops working, so press Disconnect here and connect again with the new pair.',
      "Practice is not the same as real trading. Alpaca's practice account leaves out dividends and some costs, and real orders can be filled at other prices.",
      "If your country is not in Alpaca's list, you can still practise, but you cannot open a real account there.",
      'The same form takes the keys of a real Alpaca account, if the owner of this site has listed you for real accounts. Your orders then use real money, and this page says Real money beside the account.',
    ],
    disconnect: [
      step('On this page, press Disconnect beside Alpaca, then press it again when it says Confirm?. This removes your keys from this site.'),
      step("To make the old keys useless, open Alpaca's dashboard and check that the top left says Paper Trading. In the panel API Keys press Regenerate, then Generate New Keys, and paste the new pair nowhere.", ALPACA_DASHBOARD),
      step('To delete the practice account, press the paper account number at the top left and open Account Settings. Press Delete Account next to that paper account.', ALPACA_DASHBOARD),
    ],
    checkedOn: CHECKED_ON,
  },
  {
    id: 'robinhood-claude',
    broker: 'robinhood',
    way: 'assistant',
    title: 'Connect Robinhood to your Claude',
    gives: 'You can ask Claude about your Robinhood accounts in plain words. Claude can also propose orders, which wait for you in the Robinhood app once you have turned approvals on.',
    who: "People in the United States with a Robinhood individual investing account. Robinhood's UK and EU sites say it is not available there. Any personal Claude plan works, including Free.",
    cost: "Robinhood's pages name no charge for the connection, and its fees apply to orders. Claude's Free plan is enough for one connection.",
    before: [
      ...ROBINHOOD_BEFORE,
      'A Claude account. The Free plan allows one connection of this kind, so it must not be in use for another service.',
      "A computer with a web browser. Claude's help pages name the website and the desktop app as the main way to add a connection like this one.",
      robinhoodPrivacy('Claude'),
    ],
    choices: [],
    parts: [
      {
        title: 'Connect',
        optional: false,
        steps: [
          step("On your computer, open Claude's connectors page and sign in. A connector is a link that lets Claude use another service.", CLAUDE_CONNECTORS),
          step('Select Add, then Add custom connector. If you see Custom instead, point to it and select Web.'),
          step("Paste Robinhood's official address for AI assistants into the box for the server URL, which means web address: https://agent.robinhood.com/mcp/trading"),
          step('If a box asks for a name, type Robinhood. Then select Continue.'),
          step('If one of the sign-in choices is marked Detected, leave it as it is. Then select Add, or select Continue first if you see it again.'),
          step('If Claude shows Connect, select it. A sign-in page opens.'),
          ...signInAtRobinhood,
        ],
      },
      {
        title: 'Open the separate account',
        optional: false,
        steps: [
          ...openSeparateAccount('Claude'),
          step('Open your list of connectors in Claude. Robinhood should be there without a Connect button.', CLAUDE_CONNECTED),
        ],
      },
      {
        title: 'Make every order wait for you',
        optional: false,
        steps: [
          ...turnApprovalsOn('Claude'),
          step('Now set a second lock. Go back to your list of connectors in Claude, select Robinhood, and select the Permissions tab if you see one.', CLAUDE_CONNECTED),
          step('Under Tool permissions, find every tool whose name starts with place, cancel or exercise. A tool is one thing Claude can do, these are the ones that act on orders, and Claude may show the names slightly differently.'),
          step('Choose Blocked for each of them if Claude should never trade. Choose Always ask if you want Claude to propose orders, so that it checks with you every time.'),
          step('If you do not see Always ask, use Blocked, or leave these tools on Needs approval and set every chat to Manual as shown in the next part. Never choose Always allow for them.'),
        ],
      },
      {
        title: 'Try a question that only reads',
        optional: false,
        steps: [
          step('Start a new chat in Claude and select + in the message box. Find Robinhood under Connectors or Plugins, and check that its switch is on.', 'https://claude.ai/'),
          step('If the message box has a button that says Auto, select it and choose Manual. Do this in every new chat about Robinhood, because in Auto Claude can use many tools without asking you.'),
          step('Start with a question that only reads, such as "Using Robinhood, list my accounts and what each one holds. Do not place, change or cancel any order."'),
          step('If Claude asks for permission, check that it only wants to read, then choose Allow once. Always allow would skip that question from then on.'),
        ],
      },
      ADD_MONEY,
      {
        title: 'When Claude proposes an order',
        optional: true,
        steps: [
          step('Look at the order in the Robinhood app. With Trade approvals on, it waits there for you.'),
          step(CHECK_THE_ORDER),
          step('Place it there only if all of that is what you want. It goes through only if you place it yourself.'),
        ],
      },
    ],
    check: 'Ask Claude "List my Robinhood accounts and tell me whether trade approvals are on. Do not place any order." The accounts and balances should match your Robinhood app, and the Trade approvals switch in the app should be on. In Claude, your list of connectors should show Robinhood without a Connect button, and the tools that act on orders should show Blocked or Always ask.',
    safety: [
      "To make every order wait for your own yes, turn on Trade approvals in the Robinhood app before you add money. It starts switched off for outside assistants like Claude. While it is off, Claude can place orders without asking you, even when you are not watching. Look at the switch again if you ever remove and reconnect Claude.",
      'Claude can read all your Robinhood accounts, not only the separate one that this guide opens. It can place orders only in the separate one, and Robinhood says that only you can add money to it.',
      'Claude has a loose default of its own. Its tools usually start on Needs approval and new chats often start in Auto. Together these let Claude use a tool without asking you, unless an automatic check finds it risky.',
      'Never choose Always allow for a tool that places, cancels or exercises an order, in the settings or in a chat. It switches off Always ask for that tool.',
    ],
    more: [
      "Turn the Robinhood switch off in the chat before you use Claude's Research feature, because Research can use connected services without asking each time. Do not put trading into a scheduled task, which runs when you are not watching.",
      'Robinhood says some orders may need your approval even with the switch off, so do not count on that. It does not say whether approvals also cover cancelling an order or exercising an option, which is one more reason for the second lock in Claude.',
      'On a Claude Team or Enterprise plan, an owner of that plan adds the connection first. You then open your list of connectors, find Robinhood and start at the step with Connect.',
      "Once Claude has read your account data, the rules of the company behind Claude apply to it, not Robinhood's. Claude's privacy page says raw data from a connection is not used to train its models, but anything copied into the chat can be used if you allow training in your privacy settings.",
      "Claude's Pro plan gives more use for $20 a month, or $200 paid once a year.",
      ...robinhoodMore('Claude'),
    ],
    disconnect: leaveRobinhood('Claude', [
      step('In Claude, open your list of connectors and select Robinhood.', CLAUDE_CONNECTED),
      step('Select Disconnect, on the page or in its three-dot menu. This signs Claude out of Robinhood, so it can no longer read your accounts or send orders.'),
      step('Open the three-dot menu, select Remove and confirm, to take the connector off your Claude account. On a Team or Enterprise plan, only the people who manage that plan can remove it.'),
    ], [
      step("On Claude's website, find each chat that shows your account details, open its three-dot menu, select Delete and confirm. Robinhood says that removing access does not oblige the AI company to delete what it already received.", 'https://claude.ai/recents'),
      step("Deleting a chat does not delete what Claude saved in its memory. In Claude's Settings, open Claude's memory, or Memory in older versions, and delete anything about your accounts."),
    ]),
    checkedOn: CHECKED_ON,
  },
  {
    id: 'robinhood-chatgpt',
    broker: 'robinhood',
    way: 'assistant',
    title: 'Connect Robinhood to your ChatGPT',
    gives: 'You can ask ChatGPT about your Robinhood accounts in plain words. ChatGPT can also propose orders, which need your approval before they go through.',
    who: "People in the United States with a Robinhood individual investing account. Robinhood's UK and EU sites say it is not available there. For trades, OpenAI asks that you are 18 or older and that your ChatGPT account is registered in the US.",
    cost: "Robinhood's pages name no charge for the connection, and its fees apply to orders. OpenAI does not say whether the Robinhood plugin needs a paid ChatGPT plan, so try it on the plan you have before paying for another.",
    before: [
      ...ROBINHOOD_BEFORE,
      'A ChatGPT account registered in the US, and you are 18 or older. In a work or school account an administrator may have to allow the plugin.',
      'A computer with a web browser is easiest, because some ChatGPT permission settings are described only for the website. Robinhood says you can also connect on a phone.',
      robinhoodPrivacy('ChatGPT'),
    ],
    choices: [],
    parts: [
      {
        title: 'Connect',
        optional: false,
        steps: [
          step("Open ChatGPT's plugin directory and sign in. A plugin is an add-on that lets ChatGPT use another service.", 'https://chatgpt.com/plugins'),
          step('If that page does not open, go to ChatGPT and select Plugins in the sidebar, the menu at the side of the page.', CHATGPT),
          step('Search for Robinhood and select it. The button here goes straight to the plugin that Robinhood itself published.', 'https://chatgpt.com/plugins/plugin_asdk_app_6aed29b92a1081919339a6e4a175532d'),
          step('Select Install plugin. Installing it does not approve any trade.'),
          step('If ChatGPT shows Connect, select it and continue until a sign-in page opens.'),
          ...signInAtRobinhood,
        ],
      },
      {
        title: 'Open the separate account',
        optional: false,
        steps: [
          ...openSeparateAccount('ChatGPT'),
          step('In ChatGPT, open your profile menu, then Settings, then Plugins, then Robinhood. Your Robinhood account should show under Connected accounts or Connection.'),
        ],
      },
      {
        title: 'Make every order wait for you',
        optional: false,
        steps: [
          ...turnApprovalsOn('ChatGPT'),
          step('On the ChatGPT website, open your profile menu, then Settings, then Plugins, then Robinhood, then Permission. If you do not see Permission, go on to the next part.', CHATGPT),
          step('If Use for all accounts is on, turn it off, then select your Robinhood account under Connected accounts. If you do not see these words, go on.'),
          step('Choose Always ask, so that ChatGPT checks with you before it reads or changes anything. Select Save if you see it.'),
        ],
      },
      {
        title: 'Try a question that only reads',
        optional: false,
        steps: [
          step('Start a new chat in ChatGPT. Type @ and choose Robinhood, or select + and choose it from the menu.', CHATGPT),
          step('Start with a question that only reads, such as "Using Robinhood, list my accounts and what each one holds. Do not place, change or cancel any order."'),
          step('If ChatGPT shows an approval card, check that it only wants to read, then choose Allow once or Allow. Do not choose Always allow or Allow low-risk actions, because they skip later questions.'),
        ],
      },
      ADD_MONEY,
      {
        title: 'When ChatGPT proposes an order',
        optional: true,
        steps: [
          step("Open Robinhood's notice on your phone, or the Robinhood app, and choose Review or Decline."),
          step(CHECK_THE_ORDER),
          step('Swipe up to submit only if all of that is what you want. After Review, the order goes through only if you do this.'),
        ],
      },
    ],
    check: 'Ask ChatGPT "List my Robinhood accounts and tell me whether trade approvals are on. Do not place any order." The accounts and balances should match your Robinhood app, and the Trade approvals switch in the app should be on. In ChatGPT, Settings, Plugins, Robinhood should show your connected account, and Permission should be on Always ask if your account has that setting.',
    safety: [
      "To make every order wait for your own yes, turn on Trade approvals in the Robinhood app before you add money. Robinhood's help page says it starts switched off for outside assistants. Look at the switch again if you ever remove and reconnect ChatGPT.",
      'Robinhood announced on 17 December 2026 that all trades through its ChatGPT plugin currently need the approval of a person. Keep Trade approvals on as well, because that rule can change.',
      'ChatGPT can read all your Robinhood accounts, not only the separate one that this guide opens. It can place orders only in the separate one, and Robinhood says that only you can add money to it.',
      "In Robinhood's own video, ChatGPT shows the order as Awaiting approval and you decide in the Robinhood app. OpenAI also describes confirming a trade inside ChatGPT, so treat a yes in either place as a real order.",
    ],
    more: [
      "OpenAI's pages name no setting that lets you block only trading in ChatGPT. Robinhood's Trade approvals are therefore your lock on orders, and Always ask in ChatGPT is a second check.",
      'If you are not sure whether an order went through, look in the Robinhood app before you try again. A message in ChatGPT is not proof.',
      'On personal ChatGPT plans, OpenAI may use information from connected services to train its models unless you turn that off. To do so, open your profile menu, then Settings, then Data controls, and turn off Improve the model for everyone.',
      "Once ChatGPT has read your account data, the rules of the company behind ChatGPT apply to it, not Robinhood's. If ChatGPT's memory is on, it may remember details from your accounts, and it may use them when it searches the web.",
      ...robinhoodMore('ChatGPT'),
    ],
    disconnect: leaveRobinhood('ChatGPT', [
      step('In ChatGPT, open your profile menu, then Settings, then Plugins, then Robinhood.', CHATGPT),
      step("Under Connected accounts, open the menu with three dots next to your account. If you do not see Connected accounts, use Connection or the plugin's own three-dot menu."),
      step('Select Disconnect. ChatGPT can then no longer use that Robinhood account, so repeat this for any other Robinhood account in the list.'),
    ], [
      step('On the ChatGPT website, find each chat in the sidebar that shows your account details, open its three-dot menu, select Delete, then Delete chat. Robinhood says that removing access does not oblige the AI company to delete what it already received.', CHATGPT),
      step('Deleting a chat does not always delete what ChatGPT saved in its memory. Open Settings, then Personalization, then Memory, and delete anything about your accounts.'),
    ]),
    checkedOn: CHECKED_ON,
  },
  {
    id: 'ibkr-assistant',
    broker: 'ibkr',
    way: 'assistant',
    title: 'Use Interactive Brokers from your own Claude or ChatGPT',
    gives: 'Your own assistant can read your Interactive Brokers (IBKR) holdings and cash when you ask. It can also save drafts of orders, which wait in IBKR until you submit them yourself.',
    who: 'People with an open, funded IBKR account that they have the right to trade on, and their own Claude or ChatGPT. IBKR says it is not available in India or Japan. Every Claude plan works, the free one included. In ChatGPT it depends on your plan and region.',
    cost: `${IBKR_COST} A paid Claude or ChatGPT plan is billed separately by that company.`,
    before: [
      'One assistant. IBKR allows one AI connection per account and per username, and a new one ends the last. If this site is connected to the same account, it will be cut off too.',
      IBKR_LOGIN,
      'A computer if you can, because there are long agreements to read.',
      'Two names for the same thing, a link between your assistant and another service. Claude mostly calls it a connector, and ChatGPT calls it a plugin.',
      IBKR_DRAFT,
      "Want to practise first? IBKR says Review & Approve also works with a paper account, which trades with practice money. IBKR's usual sign-in box has a switch between Live and Paper, but we could not find out whether it also appears when you connect an assistant.",
    ],
    choices: ASSISTANTS,
    parts: [
      {
        title: 'Connect',
        optional: false,
        steps: [
          step('Open this page and press Add to Claude. Sign in to Claude if it asks.', 'https://claude.com/marketplace/plugins/interactive-brokers', 'claude'),
          step('Check that the name is Interactive Brokers (IBKR) and that it was made by Interactive Brokers, then press Connect. The button can also read Install.', null, 'claude'),
          step('Open this page, check that the developer shown is Interactive Brokers, and press Install plugin. ChatGPT opens in a new window.', 'https://openai.com/business/plugins/interactive-brokers/', 'chatgpt'),
          step('Sign in if it asks, then press Install plugin and Connect when you see them. ChatGPT may show only one of the two.', null, 'chatgpt'),
          ...signInAtIbkr,
        ],
      },
      {
        title: 'Give access at IBKR',
        optional: false,
        steps: [
          ...agreeAtIbkr('the assistant'),
          GIVE_ACCESS,
          step('Wait until you are back in Claude. It shows a short note that it is connected to Interactive Brokers (IBKR).', null, 'claude'),
          step('Wait until you are back in ChatGPT.', null, 'chatgpt'),
        ],
      },
      {
        title: 'Make every order wait for you',
        optional: false,
        steps: [
          step('On a computer, open your list of connectors, choose Interactive Brokers and open the Permissions tab. Choose Always ask on every row, or go on if you do not have that choice yet.', CLAUDE_CONNECTED, 'claude'),
          step('Open your profile menu, then Settings, Plugins, Interactive Brokers and Permission. Choose Always ask, and press Save if you see it.', CHATGPT, 'chatgpt'),
        ],
      },
      {
        title: 'Try a question that only reads',
        optional: false,
        steps: [
          step('In a new chat, press the + button at the lower left, open Connectors and switch on Interactive Brokers.', 'https://claude.ai/', 'claude'),
          step('If the message box lets you choose between Auto and Manual, choose Manual. In Auto, Claude can use IBKR without asking you first.', null, 'claude'),
          step('In a new chat, press + and choose Interactive Brokers. If you do not see it, look under More.', CHATGPT, 'chatgpt'),
          step('Ask something that only reads, for example "Show my IBKR holdings and cash. Do not create an order instruction."'),
          step('If the assistant asks whether it may use IBKR, choose Allow once, not Always allow. If you only want to look, you are finished here.'),
        ],
      },
      lookAtDraft(
        step('Only if you want a draft, ask your assistant for one, and name the company, buy or sell, the number of shares and your limit price. A limit price is the most you will pay, or the least you will accept when you sell.'),
      ),
    ],
    check: "Ask for your holdings and compare the answer with the Portfolio page in IBKR's own app. The companies and the number of shares should match. In Client Portal you can also open Settings, then Manage Third-Party Consents. The list should show the company behind your assistant, Anthropic for Claude or OpenAI for ChatGPT, and when you gave the access. You do not need a draft or an order for this.",
    safety: [
      'To make every order wait for your own yes, choose Review & Approve when you connect. The assistant can then only save drafts through this connection, and an order goes out only when you submit it inside IBKR, not in the chat.',
      'IBKR has a second mode called Autonomous, where an AI sends real orders without asking you. It is off unless you set it up. Never choose it, and if an assistant offers to set it up, say no.',
      'The assistant can read the balances, holdings, open orders and past trades of the account you connect. IBKR says it cannot withdraw or move money, or change your account settings.',
      IBKR_CONTROL,
    ],
    more: [
      "Do not count on being asked in the chat before a draft is saved. ChatGPT normally lets actions it sees as low risk go ahead without a question. Claude's Auto mode, which is becoming the default on most paid plans, can also go ahead without one. That is why the steps set Always ask, and Manual in Claude. Never choose Always allow or Allow all.",
      'Assistants make mistakes with companies, prices and numbers. Check each draft inside IBKR. IBKR holds you responsible for every order from your account.',
      "Type your IBKR password only on IBKR's own page, never in a chat. IBKR says the assistant does not receive your password.",
      'To set up Autonomous you have to meet conditions at IBKR, move money into a separate part of the account and choose that mode. If an assistant offers any of this, say no.',
      'OpenAI keeps financial transactions through plugins to adults with a ChatGPT account registered in the US, and it does not say whether saving an IBKR draft counts as one. On a work account, an administrator may have to allow the connection first.',
      ...IBKR_MORE,
      "Your figures leave IBKR and then fall under the assistant's own privacy rules. Check its settings if you do not want your chats used for training. Removing the access does not delete old chats, so delete those yourself if you want the figures gone.",
    ],
    disconnect: [
      REJECT_DRAFTS,
      step("Sign in to Client Portal, IBKR's website for customers. Start here, because this is where the access itself is ended.", CLIENT_PORTAL),
      ...openConsents,
      step('Find Anthropic, the company behind Claude, and press Revoke Access. On a phone the button can read Revoke.', null, 'claude'),
      step('Find OpenAI, the company behind ChatGPT, and press Revoke Access. On a phone the button can read Revoke.', null, 'chatgpt'),
      CONSENT_IS_GONE,
      step('Open your list of connectors, choose Interactive Brokers and press Disconnect. It can also sit in the menu with three dots.', CLAUDE_CONNECTED, 'claude'),
      step('Open Settings, then Plugins, and choose Interactive Brokers. Open the menu with three dots, next to your account if one is shown, and press Disconnect.', CHATGPT, 'chatgpt'),
      step('Go back to Client Portal for a last look at your orders.', CLIENT_PORTAL),
      ...ordersLeftAtIbkr,
    ],
    checkedOn: CHECKED_ON,
  },
  {
    id: 'moomoo-assistant',
    broker: 'moomoo',
    way: 'assistant',
    title: 'Connect moomoo to your own Claude or ChatGPT',
    gives: 'You can ask your own Claude or ChatGPT about share prices and your moomoo holdings. It can place orders only if you tick an extra box at moomoo, and this guide leaves that box empty.',
    who: "Accounts at moomoo in the United States, Singapore, Australia, Malaysia, Canada and Japan. Claude works on every plan. For ChatGPT, OpenAI's help page lists only the Business, Enterprise and Edu plans, and on Plus and Pro the button may be missing.",
    cost: "moomoo charges nothing extra for this connection, and its usual fees apply to every order. Claude's Free plan is enough for one connection. The ChatGPT plans that OpenAI lists for it are paid plans.",
    before: [
      'A web browser on a computer. ChatGPT allows this kind of connection only on its website, not in the phone app.',
      MOOMOO_LOGIN,
      'moomoo asks for the trade password even if you only let the assistant look at your holdings.',
      'Two words you will meet. Claude calls a link to another service a connector, and ChatGPT calls it a plugin. An MCP server is the web address that such a link uses.',
      "On Claude's Free plan you can add one connection of this kind. On the Team and Enterprise plans an Owner adds moomoo first, and you begin at the step with the button Connect.",
      MOOMOO_ENGLISH,
    ],
    choices: ASSISTANTS,
    parts: [
      {
        title: 'Connect',
        optional: false,
        steps: [
          step('Open your connectors page and sign in to Claude.', CLAUDE_CONNECTORS, 'claude'),
          step('Press Add, then choose Add custom connector. Some accounts show Custom and then Web instead.', null, 'claude'),
          step('Paste https://mcp.moomoo.com/mcp into the box for the server URL, which means the web address of the service. If Claude also asks for a name, type moomoo. Press Continue if you see it.', null, 'claude'),
          step("Look at the sign-in choice, which should be OAuth or Sign in now. Both mean that you sign in on moomoo's own page. Leave all other choices as Claude made them.", null, 'claude'),
          step('Press Add.', null, 'claude'),
          step("If moomoo's sign-in page does not open by itself, press Connect. If you do not see that button, open the list of your connectors, choose moomoo and press it there.", CLAUDE_CONNECTED, 'claude'),
          step('Open the Plugins page and sign in to ChatGPT.', 'https://chatgpt.com/plugins', 'chatgpt'),
          step('Press the plus button, then choose Add custom MCP server. If that choice is missing, your ChatGPT plan or workspace may not allow it, and you cannot go on with ChatGPT.', null, 'chatgpt'),
          step('Type moomoo as the name. Under Connection, paste https://mcp.moomoo.com/mcp into Server URL.', null, 'chatgpt'),
          step("For authentication, which means how you sign in, choose OAuth. You will then sign in on moomoo's own page.", null, 'chatgpt'),
          step('Read the risk warning and tick I understand and want to continue.', null, 'chatgpt'),
          step('Press Create as a plugin.', null, 'chatgpt'),
          step('Go back to the Plugins page and open the new moomoo plugin under Personal. In a company workspace it may be listed under the workspace instead.', 'https://chatgpt.com/plugins', 'chatgpt'),
          step("Press Install plugin if you see it, and Connect if ChatGPT asks. moomoo's sign-in page opens now, if it did not open before.", null, 'chatgpt'),
        ],
      },
      {
        title: 'Choose what the assistant may do',
        optional: false,
        steps: [
          ...signInAtMoomoo,
          step('Under Authorized Accounts, open Select accounts and tick the account that the assistant may use. No account is ticked at the start.'),
          step('Untick Watchlists, your lists of followed shares, unless the assistant may change them. Market Quote, the share prices, can stay ticked.'),
          step('Tick Trade Query if the assistant may see your money, holdings and orders. This box starts unticked.'),
          step('Leave Trade Execution as it starts, unticked, and do not use Select all, which ticks it too. This box lets the assistant place, change and cancel real orders.'),
        ],
      },
      {
        title: 'Finish at moomoo',
        optional: false,
        steps: [
          ...finishAtMoomoo,
          step('If you ticked Trade Query, moomoo opens a window called Enter the trade password of, followed by the name of your moomoo company. Type your trade password there.'),
          step("If moomoo asks for one more identity check, finish it on moomoo's page. The browser then takes you back to your assistant."),
        ],
      },
      {
        title: 'Make every order wait for you',
        optional: false,
        steps: [
          step('Open the list of your connectors, choose moomoo and find Tool permissions. It may be on a tab called Permissions.', CLAUDE_CONNECTED, 'claude'),
          step('Set every tool that places, changes, confirms or cancels orders to Blocked. You can also set a whole group of tools at once.', null, 'claude'),
          step('Open your profile menu, then Settings, then Plugins. Choose moomoo and then Permission.', CHATGPT, 'chatgpt'),
          step('Choose Always ask, and press Save if you see it. ChatGPT then asks you before it reads or changes anything.', null, 'chatgpt'),
        ],
      },
      {
        title: 'Try a question that only reads',
        optional: false,
        steps: [
          step('Start a new chat, press + and find moomoo under Connectors or Plugins. Switch it on if it is off.', 'https://claude.ai/', 'claude'),
          step('Start a new chat, type @ and choose moomoo.', CHATGPT, 'chatgpt'),
          step('Ask "Use moomoo to show the latest price of US.AAPL and the time of that price. Do not place an order." US.AAPL is moomoo\'s name for Apple\'s share and is only a test.'),
          step('If the assistant asks whether it may read from moomoo, allow it once.'),
        ],
      },
    ],
    check: 'The answer must come from moomoo and not from a web search. If you ticked Trade Query, also ask which shares you hold and compare the answer with the moomoo app. You do not need to place an order.',
    safety: [
      'Trade Execution means real orders with real money, and moomoo does not ask you to approve each one. The only sure way to keep an assistant from trading is to leave that box unticked, as this guide does. A sentence in a chat, or a setting in the assistant, is not a lock at moomoo.',
      'If you later want orders that wait for your own yes, first set every order tool in Claude to Always ask, or the permission for moomoo in ChatGPT to Always ask. If you do not find Always ask, leave Trade Execution unticked. More to know says how to go on.',
      'The assistant can read only the accounts you tick at moomoo. If you tick Trade Query, that is your money, holdings and orders there.',
      "Type your moomoo password and your trade password only on moomoo's own pages, after you have looked at the address as in the steps. Never type them, or a code that moomoo sends you, into a chat.",
    ],
    more: [
      'For orders through Claude, do not use Needs approval. In the mode Auto, in which new chats often start, Claude can run such a tool without asking you. Also choose Manual in the message box if you see it.',
      "For orders through ChatGPT, check the permission for moomoo yourself, because ChatGPT's own default asks less often. If you cannot find this setting, for example in a company workspace, leave Trade Execution unticked.",
      "Only after that press Disconnect and then Connect in the assistant, and tick Trade Execution on moomoo's page. Look at the assistant's setting once more before the next chat.",
      'Read every request before you allow it: the company, buy or sell, the number of shares, the price and the account. Allow it only once. Never choose Always allow, Allow all tools or a choice that remembers your yes.',
      'Do not count on moomoo to ask you as well. When moomoo wants a second yes for a risky order, the assistant can send that yes for you.',
      "moomoo's page offers no limit for the amount of money that Trade Execution allows. If your account allows it, it also covers selling short, which means selling shares you do not own, and orders outside normal trading hours.",
      'While Trade Execution is on, do not use moomoo in Research in Claude or in scheduled tasks. In Research, Claude can use a connected service without asking you each time.',
      "An assistant can be wrong or misunderstand you, and a text that it reads can hold hidden instructions. Under the licence you accept, moomoo does not pay for losses that come from an assistant's mistakes.",
      'OpenAI says that trades through ChatGPT plugins are meant for adults whose ChatGPT account is registered in the United States. If yours is not, leave Trade Execution unticked.',
      'What the assistant reads from moomoo goes to the company behind it. On the ChatGPT plans Free, Go, Plus and Pro, OpenAI may use it to train its models if the setting Improve the model for everyone is on.',
      "To take a permission away, or if something looks wrong, end the permission in moomoo's developer console first, as shown under How to disconnect. Then connect again with fewer boxes ticked.",
      'Ending the connection does not cancel an order that was already sent. Look in the moomoo app for open orders. Look there too if you are not sure whether an order went through, before you ask for it again.',
      "By default moomoo ends the sign-in after 14 days without use. Your assistant then asks you to sign in on moomoo's page again.",
      'If the two trade boxes are grey, you are signed in with a moomoo account that has no open trading account, or you ticked a Futu Hong Kong account. An account at Futu Hong Kong cannot be given the two trade permissions.',
      'In ChatGPT Business only an owner or administrator can add moomoo. In Enterprise and Edu an administrator can allow you to. Free and Go are not listed for it. Using moomoo in ChatGPT can count toward the limits of your plan.',
      'Prices of US shares are free for now as a promotion, and some other price data must be bought.',
      MOOMOO_LICENCE,
    ],
    disconnect: [
      step('Open the list of your connectors, choose moomoo and press Disconnect.', CLAUDE_CONNECTED, 'claude'),
      step('To take moomoo off the list as well, open its three-dot menu, press Remove and confirm. On a Team or Enterprise plan an Owner does this.', CLAUDE_CONNECTED, 'claude'),
      step('Open your profile menu, then Settings, then Plugins, and choose moomoo.', CHATGPT, 'chatgpt'),
      step('Open the menu with three dots and press Disconnect. If you see Connected accounts, use the menu beside the account.', null, 'chatgpt'),
      ...leaveMoomoo('your assistant'),
    ],
    checkedOn: CHECKED_ON,
  },
];

/** The steps for everybody and those for what the reader has `chosen`: an assistant, an app of the broker. */
export const meantFor = (steps, ...chosen) => steps.filter(({ only }) => only === null || chosen.includes(only));

/**
 * The parts of a guide with the steps for what the reader has chosen, numbered through, without empty parts. The `id` of a
 * step is its place in the whole guide, so it stays the same whatever is chosen.
 */
export function stepsFor({ parts }, ...chosen) {
  let number = 0;
  return parts
    .map((part, place) => ({ ...part, steps: meantFor(part.steps.map((one, at) => ({ ...one, id: `${place}.${at}` })), ...chosen) }))
    .filter(({ steps }) => steps.length)
    .map((part) => ({ ...part, steps: part.steps.map((one) => ({ ...one, number: (number += 1) })) }));
}

/**
 * The name under which the tick of a step is kept. Another assistant has steps of its own, and the ones at the broker have to
 * be done again for it. Only a shared part counts whatever is chosen.
 */
export const tickOf = ({ shared }, { id }, choice) => (shared || !choice ? id : `${choice} ${id}`);

/** What a guide gives. What an assistant does happens elsewhere, so that is said with it. */
export const givesOf = ({ way, gives }) => (way === 'assistant' ? `${gives} This site is not part of it and sees none of it.` : gives);

export function checkedWords({ checkedOn }) {
  const day = new Date(checkedOn).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  return `Checked against the broker's pages on ${day}. Their menus may have changed.`;
}

/** The answers to "Which broker do you use?", each with the guides for it. */
const ANSWERS = [
  { broker: 'robinhood', name: 'Robinhood', guides: ['snaptrade-site', 'robinhood-claude', 'robinhood-chatgpt'] },
  { broker: 'moomoo', name: 'moomoo', guides: ['moomoo-site', 'snaptrade-site', 'moomoo-assistant'] },
  { broker: 'ibkr', name: 'Interactive Brokers', guides: ['ibkr-site', 'ibkr-assistant'] },
  { broker: 'webull', name: 'Webull', guides: ['snaptrade-site'] },
  { broker: 'other', name: 'Another broker', guides: ['snaptrade-site', 'alpaca-site'] },
  { broker: 'none', name: 'None yet, let me practise', guides: ['alpaca-site'] },
];

const OPEN = { state: 'open', reason: null };
const NOT_SET_UP = { state: 'closed', reason: 'Connecting a broker is not set up on this site yet.' };
const NOT_LISTED = { state: 'closed', reason: 'Connecting a real account on this site is open only to accounts its owner has listed.' };
const CONNECTED = { state: 'connected', reason: 'Connected already. Connecting again replaces it.' };
// One connection to SnapTrade holds several brokers, and this site does not know here which ones.
const SNAPTRADE_CONNECTED = { state: 'connected', reason: 'SnapTrade is connected already. If your broker is not in it yet, begin at the part Go to your broker.' };
const SIGN_IN_ENDED = { state: 'open', reason: 'The saved sign-in no longer works. Connect it again.' };

/** This site knows nothing of an assistant, so that way is always open. Practice money at Alpaca is for everybody. */
function stateOf({ broker, way }, { ready, realAccounts, connections }) {
  if (way === 'assistant') return OPEN;
  if (!ready) return NOT_SET_UP;
  if (!realAccounts && broker !== 'alpaca') return NOT_LISTED;
  const connection = connections.find((one) => one.broker === broker);
  if (!connection) return OPEN;
  if (connection.needsSignIn) return SIGN_IN_ENDED;
  return broker === 'snaptrade' ? SNAPTRADE_CONNECTED : CONNECTED;
}

/** Why a reader cannot sign in again at a broker that is connected, or null. The server offers only the brokers that are open to them. */
export function whyNoSignIn(broker, { ready, brokers }) {
  if (!ready) return NOT_SET_UP.reason;
  return brokers.some(({ id }) => id === broker) ? null : NOT_LISTED.reason;
}

/** What a reader can do with each broker. A guide only offers the choices that the answer leaves open. */
export function guidesFor({ ready = true, realAccounts, connections }) {
  return ANSWERS.map(({ broker, name, guides }) => ({
    broker,
    name,
    options: guides.map((id) => {
      const guide = GUIDES.find((one) => one.id === id);
      const choices = guide.choices.filter((choice) => !choice.broker || choice.broker === broker);
      return { guide: { ...guide, choices }, ...stateOf(guide, { ready, realAccounts, connections }) };
    }),
  }));
}

const PROGRESS_KEY = 'pg:guides:v1';
const progressOf = ({ id, checkedOn }) => `${id} ${checkedOn}`; // a guide that was checked again may have other steps
const textOrNull = (value) => (typeof value === 'string' ? value : null);

function readProgress() {
  try {
    return JSON.parse(localStorage.getItem(PROGRESS_KEY)) ?? {};
  } catch {
    return {}; // nothing saved, damaged, or storage is blocked
  }
}

/** What the reader chose in a guide and which steps are ticked. In this browser only, and nothing about an account. */
export function loadProgress(guide) {
  const { choice, app, done } = readProgress()[progressOf(guide)] ?? {};
  return { choice: textOrNull(choice), app: textOrNull(app), done: Array.isArray(done) ? done : [] };
}

export function saveProgress(guide, progress) {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify({ ...readProgress(), [progressOf(guide)]: progress }));
  } catch {
    // Storage is full or blocked: the ticks stay until the page closes.
  }
}

const OPEN_KEY = 'pg:guide:v1';

/**
 * The guide that is open in this tab, as { id, answer }, or null. The sign-in page of a broker takes the place of this site,
 * and the reader comes back to a new page that has to open the same guide.
 */
export function loadOpenGuide() {
  try {
    const open = JSON.parse(sessionStorage.getItem(OPEN_KEY));
    return GUIDES.some(({ id }) => id === open?.id) ? open : null;
  } catch {
    return null;
  }
}

export function saveOpenGuide(open) {
  try {
    if (open) sessionStorage.setItem(OPEN_KEY, JSON.stringify(open));
    else sessionStorage.removeItem(OPEN_KEY);
  } catch {
    // Storage is blocked: the reader opens the guide again after signing in.
  }
}
