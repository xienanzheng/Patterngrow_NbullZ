import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import alpaca from '../brokers/alpaca.js';
import ibkr from '../brokers/ibkr.js';
import moomoo from '../brokers/moomoo.js';
import snaptrade from '../brokers/snaptrade.js';
import {
  checkedWords, givesOf, GUIDES, guidesFor, loadOpenGuide, loadProgress, meantFor, saveOpenGuide, saveProgress, stepsFor, tickOf, whyNoSignIn,
} from '../../frontend/src/utils/brokerGuides.js';
import { goToSignIn, goToSnapTrade } from '../../frontend/src/utils/brokerPages.js';

const HOSTS = [
  'claude.ai', 'claude.com', 'chatgpt.com', 'openai.com', 'robinhood.com', 'agent.robinhood.com', 'www.interactivebrokers.com',
  'open.moomoo.com', 'mcp.moomoo.com', 'dashboard.snaptrade.com', 'app.alpaca.markets',
];

const guideOf = (id) => GUIDES.find((guide) => guide.id === id);
const idsOf = (choices) => (choices?.length ? choices.map(({ id }) => id) : [null]);
const textsOf = (parts) => parts.flatMap(({ steps }) => steps.map(({ text }) => text));

/** Every way through every guide: [name, guide, choice, app]. */
const PATHS = GUIDES.flatMap((guide) => idsOf(guide.choices).flatMap((choice) => (
  idsOf(guide.parts.find(({ choices }) => choices)?.choices).map((app) => [[guide.id, choice, app].filter(Boolean).join(', '), guide, choice, app]))));

/** Everything a guide says, with the steps that are not for everybody. */
const allTexts = (guide) => [
  guide.title, guide.gives, guide.who, guide.cost, guide.check, ...guide.before, ...guide.safety, ...guide.more,
  ...guide.parts.map(({ title }) => title), ...textsOf(guide.parts), ...guide.disconnect.map(({ text }) => text),
];

describe('every guide', () => {
  it('is there, for each way to connect', () => {
    expect(GUIDES.map(({ id, broker, way }) => [id, broker, way])).toEqual([
      ['snaptrade-site', 'snaptrade', 'site'],
      ['moomoo-site', 'moomoo', 'site'],
      ['ibkr-site', 'ibkr', 'site'],
      ['alpaca-site', 'alpaca', 'site'],
      ['robinhood-claude', 'robinhood', 'assistant'],
      ['robinhood-chatgpt', 'robinhood', 'assistant'],
      ['ibkr-assistant', 'ibkr', 'assistant'],
      ['moomoo-assistant', 'moomoo', 'assistant'],
    ]);
  });

  it.each(GUIDES.map((guide) => [guide.id, guide]))('%s has all its fields', (_id, guide) => {
    for (const field of ['title', 'gives', 'who', 'cost', 'check']) expect(guide[field], field).toMatch(/^(moomoo|[A-Z]).*\S$/);
    for (const field of ['before', 'safety', 'more', 'disconnect']) expect(guide[field].length, field).toBeGreaterThan(0);
    expect(guide.safety.length).toBeLessThanOrEqual(4);
    expect(guide.checkedOn).toBe('2026-12-26');
    for (const { id, label } of guide.choices) expect([id, label].every((value) => typeof value === 'string' && value)).toBe(true);
    for (const { title, optional, steps } of guide.parts) {
      expect(title).toMatch(/^[A-Z]/);
      expect(typeof optional).toBe('boolean');
      expect(steps.length).toBeGreaterThan(0);
    }
    for (const { text, link, only } of [...guide.parts.flatMap(({ steps }) => steps), ...guide.disconnect]) {
      expect(text).toMatch(/^(moomoo|[A-Z]).*([.?]"?|https:\S+)$/);
      expect(link === null || typeof link === 'string').toBe(true);
      expect(only === null || typeof only === 'string').toBe(true);
    }
  });

  it.each(PATHS)('%s has three steps or more, and no part over ten', (_name, guide, choice, app) => {
    const parts = stepsFor(guide, choice, app);
    expect(parts.filter(({ optional }) => !optional).flatMap(({ steps }) => steps).length).toBeGreaterThanOrEqual(3);
    for (const { title, steps } of parts) expect(steps.length, title).toBeLessThanOrEqual(10);
  });

  it.each(GUIDES.map((guide) => [guide.id, guide]))('%s means a step only for a choice that is offered', (_id, guide) => {
    const offered = [...guide.choices, ...guide.parts.flatMap(({ choices }) => choices ?? [])].map(({ id }) => id);
    const wanted = [...guide.parts.flatMap(({ steps }) => steps), ...guide.disconnect].map(({ only }) => only).filter(Boolean);
    expect(wanted.filter((id) => !offered.includes(id))).toEqual([]);
  });

  it('opens official pages only', () => {
    const links = GUIDES.flatMap((guide) => [...guide.parts.flatMap(({ steps }) => steps), ...guide.disconnect]).map(({ link }) => link).filter(Boolean);
    const written = GUIDES.flatMap(allTexts).flatMap((text) => text.match(/https?:\/\/[^\s,]+[^\s,.]/g) ?? []);
    expect(links.length).toBeGreaterThan(20);
    expect(written).toEqual(expect.arrayContaining(['https://agent.robinhood.com/mcp/trading', 'https://mcp.moomoo.com/mcp']));
    for (const address of [...links, ...written]) {
      expect(new URL(address).protocol, address).toBe('https:');
      expect(HOSTS, address).toContain(new URL(address).hostname);
    }
  });

  it('carries the day it was checked', () => {
    expect(checkedWords(guideOf('ibkr-site'))).toBe("Checked against the broker's pages on 26 Dec 2026. Their menus may have changed.");
  });

  it('is written without a long dash or an e-mail address, and says nothing of where it was checked', () => {
    for (const text of GUIDES.flatMap(allTexts)) expect(text).not.toMatch(/[—–]|\w@\w|unconfirmed|this dashboard/i);
  });
});

describe('the steps for one choice', () => {
  it('are numbered through, and a part without any is left out', () => {
    const step = (text, only = null) => ({ text, link: null, only });
    const guide = {
      choices: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
      parts: [
        { title: 'First', optional: false, steps: [step('for b', 'b'), step('for a', 'a'), step('for all')] },
        { title: 'Second', optional: false, steps: [step('for b too', 'b')] },
        { title: 'Third', optional: true, steps: [step('the end')] },
      ],
    };
    expect(stepsFor(guide, 'a').map(({ title, steps }) => [title, steps.map(({ number, id, text }) => [number, id, text])])).toEqual([
      ['First', [[1, '0.1', 'for a'], [2, '0.2', 'for all']]],
      ['Third', [[3, '2.0', 'the end']]],
    ]);
    expect(textsOf(stepsFor(guide, 'b'))).toEqual(['for b', 'for all', 'for b too', 'the end']);
    expect(textsOf(stepsFor(guide, null))).toEqual(['for all', 'the end']);
  });

  it.each(PATHS)('%s name no other assistant and start with no name of their own', (_name, guide, choice, app) => {
    const assistant = guide.id.startsWith('robinhood-') ? guide.id.slice('robinhood-'.length) : choice;
    const steps = [...textsOf(stepsFor(guide, choice, app)), ...meantFor(guide.disconnect, choice).map(({ text }) => text)];
    const others = { claude: /ChatGPT|OpenAI/, chatgpt: /Claude|Anthropic/ }[assistant] ?? /Claude|Anthropic|ChatGPT|OpenAI/;
    for (const text of steps) {
      expect(text).not.toMatch(others);
      expect(text).not.toMatch(/^(Claude|ChatGPT|Website|Phone app|IBKR Desktop|Trader Workstation|Robinhood Agentic Trading|moomoo)( only)?[:,]/);
    }
  });

  it.each(['ibkr-site', 'ibkr-assistant'])('%s show the draft in the one app that the reader uses', (id) => {
    const guide = guideOf(id);
    const draft = guide.parts.find(({ choices }) => choices);
    expect(draft.title).toBe('Look at a draft in IBKR');
    expect(draft.optional).toBe(true);
    expect(draft.choices.map(({ label }) => label)).toEqual(["IBKR's website", 'The phone app', 'IBKR Desktop', 'Trader Workstation']);
    const inApp = (app) => textsOf(stepsFor(guide, 'claude', app)).filter((text) => /AI Instructions/.test(text)).at(-1);
    expect(inApp('phone')).toMatch(/^Open IBKR Mobile/);
    expect(inApp('desktop')).toMatch(/^Open Portfolio in IBKR Desktop/);
    expect(inApp('website')).toMatch(/^Press Menu at the top left/);
    expect(inApp('workstation')).toMatch(/^In the layout called Mosaic/);
  });
});

describe('the tick of a step', () => {
  const ticksOf = (id, choice) => stepsFor(guideOf(id), choice).map((part) => [part.title, part.steps.map((one) => tickOf(part, one, choice))]);

  it('counts for every broker at SnapTrade, up to the part Go to your broker', () => {
    const [moomoos, webulls] = ['moomoo', 'webull'].map((choice) => ticksOf('snaptrade-site', choice));
    const place = moomoos.findIndex(([title]) => title === 'Go to your broker');
    expect(place).toBe(3);
    expect(moomoos.slice(0, place)).toEqual(webulls.slice(0, place));
    expect(moomoos[2]).toEqual(['Connect SnapTrade here', ['2.0', '2.1', '2.2', '2.3']]);
    expect(moomoos[place]).toEqual(['Go to your broker', ['moomoo 3.0', 'moomoo 3.1']]);
    expect(webulls[place]).toEqual(['Go to your broker', ['webull 3.0', 'webull 3.1']]);
  });

  it('counts for one assistant only, because each has steps of its own', () => {
    const ticks = (choice) => ticksOf('moomoo-assistant', choice).flatMap(([, all]) => all);
    expect(ticks('claude').every((tick) => tick.startsWith('claude '))).toBe(true);
    expect(ticks('claude').filter((tick) => ticks('chatgpt').includes(tick))).toEqual([]);
  });

  it('has only the place of the step in a guide that asks nothing', () => {
    expect(ticksOf('alpaca-site', null)[0][1][0]).toBe('0.0');
  });
});

describe('what a guide gives', () => {
  it('says of an assistant that this site is not part of it', () => {
    expect(givesOf({ way: 'assistant', gives: 'It reads.' })).toBe('It reads. This site is not part of it and sees none of it.');
    expect(givesOf({ way: 'site', gives: 'It shows.' })).toBe('It shows.');
  });
});

describe('the way to a page of a broker', () => {
  let assign;
  let fetchMock;
  const answer = (status, body) => { fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status })); };
  beforeEach(() => {
    [assign, fetchMock] = [vi.fn(), vi.fn()];
    vi.stubGlobal('window', { location: { assign } });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks for the address at SnapTrade and goes there', async () => {
    answer(200, { url: 'https://app.snaptrade.com/one' });
    await goToSnapTrade('connection-1', 'made-up');
    expect(fetchMock.mock.calls).toEqual([['/api/broker/connections/snaptrade/portal', expect.objectContaining({ method: 'POST', body: '{"reconnect":"connection-1"}' })]]);
    expect(assign.mock.calls).toEqual([['https://app.snaptrade.com/one']]);
  });

  it('asks for the address of a sign-in and goes there', async () => {
    answer(200, { url: 'https://open.moomoo.com/one' });
    await goToSignIn('moomoo', 'made-up');
    expect(fetchMock.mock.calls).toEqual([['/api/broker/connections/moomoo/start', expect.objectContaining({ method: 'POST' })]]);
    expect(assign.mock.calls).toEqual([['https://open.moomoo.com/one']]);
  });

  it('stays here when there is no address', async () => {
    answer(502, { error: 'SnapTrade did not give a page to open. Please try again.' });
    await expect(goToSnapTrade(null, 'made-up')).rejects.toThrow('SnapTrade did not give a page to open. Please try again.');
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('what protects money', () => {
  it.each([
    ['robinhood-claude', null], ['robinhood-chatgpt', null], ['snaptrade-site', 'agentic'],
  ])('%s turns Trade approvals on before any step that adds money or asks for an order', (id, choice) => {
    const texts = textsOf(stepsFor(guideOf(id), choice));
    const on = texts.findIndex((text) => /turn on Trade approvals/.test(text));
    expect(on).toBeGreaterThan(0);
    const early = texts.slice(0, on).filter((text) => /\b(add|move|transfer)\b.*\bmoney\b|\bask(s)? for an? (order|draft)\b|\bproposes?\b|Review order/i.test(text));
    expect(early.filter((text) => !/skip that for now/.test(text))).toEqual([]);
    expect(texts.slice(on).filter((text) => /Transfer money between accounts/.test(text))).toHaveLength(1);
  });

  it('keeps that part in view, and what comes after it behind a fold', () => {
    for (const [id, choice] of [['robinhood-claude', null], ['robinhood-chatgpt', null], ['snaptrade-site', 'agentic']]) {
      const parts = stepsFor(guideOf(id), choice);
      expect(parts.find(({ title }) => title === 'Make every order wait for you').optional).toBe(false);
      expect(parts.find(({ title }) => title === 'Add money').optional).toBe(true);
    }
  });

  it.each(GUIDES.filter(({ way }) => way === 'assistant').map((guide) => [guide.id, guide]))('%s names approval of orders and what can be read, above the first step', (_id, { safety }) => {
    expect(safety.join(' ')).toMatch(/\bapprov/i);
    expect(safety.join(' ')).toMatch(/can read/);
  });

  it('says so where the assistant can read every account', () => {
    expect(guideOf('robinhood-claude').safety.join(' ')).toContain('Claude can read all your Robinhood accounts');
    expect(guideOf('robinhood-chatgpt').safety.join(' ')).toContain('ChatGPT can read all your Robinhood accounts');
  });

  it('never tells a reader to turn the question off', () => {
    const texts = GUIDES.flatMap(allTexts);
    const loose = (words) => texts.filter((text) => words.test(text));
    expect(loose(/Always allow/).length).toBeGreaterThan(3);
    for (const text of loose(/Always allow|Allow low-risk|Allow all/)) expect(text).toMatch(/never choose|do not choose|not Always allow|would skip/i);
    for (const text of loose(/Autonomous/)) expect(text).toMatch(/never (Autonomous|choose)|say no|by mistake/i);
    expect(loose(/(turn|switch)\w* (off Trade approvals|Trade approvals off)/i)).toEqual([]);
    expect(loose(/Trade Execution/).filter((text) => /^Tick Trade Execution/.test(text))).toEqual([]);
  });

  it.each([
    ['before signing in', moomoo.beforeSignIn],
    ['after a sign-in without an account', moomoo.oauth.granted('').problem],
  ])('agrees with the words of moomoo on this site %s: Trade Execution is only for orders', (_when, words) => {
    const asks = words.split(/(?<=\.) /).filter((sentence) => /\btick\b/i.test(sentence));
    expect(asks).toEqual([expect.not.stringMatching(/Trade Execution|both/), 'Tick Trade Execution only if you want to send real orders from this site.']);
    expect(textsOf(guideOf('moomoo-site').parts)).toContain('Leave Trade Execution as it starts, unticked, if you only want to look. Tick it only if you want to send real orders from this site.');
  });
});

describe('what the brokers have not confirmed', () => {
  // The words that find each step or point that no public page of the broker settles.
  it.each([
    ['robinhood-claude', 'skip that for now'],
    ['robinhood-claude', 'as the account that receives the money'],
    ['robinhood-claude', "Disconnect beside Claude's name"],
    ['robinhood-claude', 'contact Robinhood Support'],
    ['robinhood-claude', 'Transfer assets between accounts'],
    ['robinhood-claude', 'the account the money comes from, if'],
    ['robinhood-claude', 'Deactivate an account'],
    ['robinhood-chatgpt', 'skip that for now'],
    ['robinhood-chatgpt', 'as the account that receives the money'],
    ['robinhood-chatgpt', "Disconnect beside ChatGPT's name"],
    ['robinhood-chatgpt', 'contact Robinhood Support'],
    ['robinhood-chatgpt', 'Transfer assets between accounts'],
    ['robinhood-chatgpt', 'the account the money comes from, if'],
    ['robinhood-chatgpt', 'Deactivate an account'],
    ['ibkr-assistant', 'never Autonomous'],
    ['ibkr-site', 'never Autonomous'],
    ['ibkr-site', 'press Deny Access'],
    ['snaptrade-site', 'to open a separate account'],
    ['snaptrade-site', '20 connections'],
    ['snaptrade-site', 'connected agent in the Robinhood app'],
    ['snaptrade-site', "moomoo's developer site"],
  ])('%s: the step with "%s" is worded as unsure', (id, words) => {
    const guide = guideOf(id);
    const found = [...textsOf(guide.parts), ...guide.disconnect.map(({ text }) => text)].filter((text) => text.includes(words));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/\bif\b|\bshould\b/i);
  });
});

describe('the steps on this site', () => {
  const here = (id, ends) => guideOf(id).parts.filter((part) => part.ends === ends);

  it.each([
    ['alpaca-site', alpaca, 'Press Connect.'],
    ['snaptrade-site', snaptrade, 'Press Agree and Continue.'],
  ])('%s end in the form, and name its boxes and its button', (id, { fields }, button) => {
    const [part, another] = here(id, 'connect');
    expect(another).toBeUndefined();
    expect(part.optional).toBe(false);
    const texts = part.steps.map(({ text }) => text);
    for (const { label } of fields) expect(texts.filter((text) => text.includes(`into the box ${label}`)), label).toHaveLength(1);
    expect(texts.at(-1)).toContain(button);
  });

  it.each([['moomoo-site', moomoo], ['ibkr-site', ibkr]])('%s end in the button that opens the sign-in', (id, { name }) => {
    const [part, another] = here(id, 'connect');
    expect(another).toBeUndefined();
    expect(guideOf(id).parts[0]).toBe(part);
    expect(part.steps.at(-1).text).toContain(`Press Continue to ${name}`);
  });

  it('promise only the brokers that were checked: some others need an application to SnapTrade first', () => {
    expect(guideOf('snaptrade-site').gives).toBe('Shows what you hold at Robinhood, moomoo, Webull or another broker that SnapTrade connects for you. Where SnapTrade and your broker allow it, it also sends the orders that you typed and confirmed yourself.');
    expect(stepsFor(guideOf('snaptrade-site'), 'other').flatMap(({ steps }) => steps.map(({ text }) => text)))
      .toContain('On the screen Select your institution, choose your broker and press Continue. If it is not in the list, SnapTrade cannot connect it for you at present.');
  });

  it('end in the button for a brokerage, at SnapTrade', () => {
    expect(here('snaptrade-site', 'brokerage').map(({ steps }) => steps.at(-1).text)).toEqual([expect.stringContaining('Press Add a brokerage')]);
  });

  it('are in no guide for an assistant', () => {
    expect(GUIDES.filter(({ way }) => way === 'assistant').flatMap(({ parts }) => parts).filter(({ ends }) => ends)).toEqual([]);
  });
});

describe('the ways that a reader has', () => {
  const alpacaConnection = { broker: 'alpaca', needsSignIn: false };
  const statesOf = (setup) => Object.fromEntries(guidesFor(setup).map(({ broker, options }) => (
    [broker, options.map(({ guide, state }) => `${guide.id} ${state}`)])));
  const reasonsOf = (setup) => [...new Set(guidesFor(setup).flatMap(({ options }) => options.map(({ state, reason }) => `${state}: ${reason}`)))];
  const NOT_LISTED = 'closed: Connecting a real account on this site is open only to accounts its owner has listed.';
  const CONNECTED = 'connected: Connected already. Connecting again replaces it.';

  it('are asked for by the names of the brokers', () => {
    expect(guidesFor({ realAccounts: false, connections: [] }).map(({ broker, name }) => [broker, name])).toEqual([
      ['robinhood', 'Robinhood'],
      ['moomoo', 'moomoo'],
      ['ibkr', 'Interactive Brokers'],
      ['webull', 'Webull'],
      ['other', 'Another broker'],
      ['none', 'None yet, let me practise'],
    ]);
  });

  it('without the right to real accounts are practice money and the own assistant, with the reason for the others', () => {
    const setup = { realAccounts: false, connections: [] };
    expect(statesOf(setup)).toEqual({
      robinhood: ['snaptrade-site closed', 'robinhood-claude open', 'robinhood-chatgpt open'],
      moomoo: ['moomoo-site closed', 'snaptrade-site closed', 'moomoo-assistant open'],
      ibkr: ['ibkr-site closed', 'ibkr-assistant open'],
      webull: ['snaptrade-site closed'],
      other: ['snaptrade-site closed', 'alpaca-site open'],
      none: ['alpaca-site open'],
    });
    expect(reasonsOf(setup)).toEqual([NOT_LISTED, 'open: null']);
  });

  it('with the right are all open', () => {
    const setup = { realAccounts: true, connections: [] };
    expect(statesOf(setup)).toEqual({
      robinhood: ['snaptrade-site open', 'robinhood-claude open', 'robinhood-chatgpt open'],
      moomoo: ['moomoo-site open', 'snaptrade-site open', 'moomoo-assistant open'],
      ibkr: ['ibkr-site open', 'ibkr-assistant open'],
      webull: ['snaptrade-site open'],
      other: ['snaptrade-site open', 'alpaca-site open'],
      none: ['alpaca-site open'],
    });
    expect(reasonsOf(setup)).toEqual(['open: null']);
  });

  it('that are connected say so, and an assistant is never taken for connected', () => {
    const connections = [alpacaConnection, { broker: 'moomoo', needsSignIn: false }, { broker: 'snaptrade', needsSignIn: false }];
    const setup = { realAccounts: true, connections };
    expect(statesOf(setup)).toMatchObject({
      robinhood: ['snaptrade-site connected', 'robinhood-claude open', 'robinhood-chatgpt open'],
      moomoo: ['moomoo-site connected', 'snaptrade-site connected', 'moomoo-assistant open'],
      ibkr: ['ibkr-site open', 'ibkr-assistant open'],
      none: ['alpaca-site connected'],
    });
    expect(reasonsOf(setup)).toEqual([
      'connected: SnapTrade is connected already. If your broker is not in it yet, begin at the part Go to your broker.', 'open: null', CONNECTED,
    ]);
    expect(guideOf('snaptrade-site').parts.map(({ title }) => title)).toContain('Go to your broker');
  });

  it('are open again when the saved sign-in has ended', () => {
    const [, moomooWays] = guidesFor({ realAccounts: true, connections: [{ broker: 'moomoo', needsSignIn: true }] });
    expect(moomooWays.options[0]).toMatchObject({ state: 'open', reason: 'The saved sign-in no longer works. Connect it again.' });
  });

  it('are closed to a reader who may no longer use real accounts, also with a connection from before', () => {
    const setup = { realAccounts: false, connections: [alpacaConnection, { broker: 'moomoo', needsSignIn: false }] };
    expect(statesOf(setup)).toMatchObject({ moomoo: ['moomoo-site closed', 'snaptrade-site closed', 'moomoo-assistant open'], none: ['alpaca-site connected'] });
  });

  it('on this site are closed while it cannot keep a key, and the others stay', () => {
    const setup = { ready: false, realAccounts: true, connections: [] };
    expect(statesOf(setup)).toMatchObject({ ibkr: ['ibkr-site closed', 'ibkr-assistant open'], none: ['alpaca-site closed'] });
    expect(reasonsOf(setup)).toEqual(['closed: Connecting a broker is not set up on this site yet.', 'open: null']);
  });

  it('through SnapTrade ask only what the first answer leaves open', () => {
    const offered = Object.fromEntries(guidesFor({ realAccounts: true, connections: [] }).map(({ broker, options }) => (
      [broker, options.find(({ guide }) => guide.id === 'snaptrade-site')?.guide.choices.map(({ id }) => id)])));
    expect(offered).toEqual({ robinhood: ['robinhood', 'agentic'], moomoo: ['moomoo'], ibkr: undefined, webull: ['webull'], other: ['other'], none: undefined });
  });
});

describe('signing in again at a broker that is connected', () => {
  const brokers = [{ id: 'alpaca' }, { id: 'moomoo' }];

  it('needs a site that is set up and still offers the broker', () => {
    expect(whyNoSignIn('moomoo', { ready: true, brokers })).toBeNull();
  });

  it('says why it is not possible', () => {
    expect(whyNoSignIn('moomoo', { ready: false, brokers })).toBe('Connecting a broker is not set up on this site yet.');
    expect(whyNoSignIn('moomoo', { ready: true, brokers: [{ id: 'alpaca' }] }))
      .toBe('Connecting a real account on this site is open only to accounts its owner has listed.');
  });
});

describe('what this browser keeps of a guide', () => {
  let stored;
  const storage = () => {
    stored = new Map();
    return { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
  };
  beforeEach(() => {
    const one = storage();
    vi.stubGlobal('localStorage', one);
    vi.stubGlobal('sessionStorage', one);
  });
  afterEach(() => vi.unstubAllGlobals());

  const [snaptradeGuide, , , alpacaGuide] = GUIDES;
  const nothing = { choice: null, app: null, done: [] };

  it('is the choice and the ticks, one set for each guide', () => {
    expect(loadProgress(snaptradeGuide)).toEqual(nothing);
    saveProgress(snaptradeGuide, { choice: 'agentic', app: null, done: ['agentic 0.0', 'agentic 0.1'] });
    saveProgress(alpacaGuide, { choice: null, app: null, done: ['0.0'] });
    expect(loadProgress(snaptradeGuide)).toEqual({ choice: 'agentic', app: null, done: ['agentic 0.0', 'agentic 0.1'] });
    expect(loadProgress(alpacaGuide)).toEqual({ choice: null, app: null, done: ['0.0'] });
    expect(JSON.parse(stored.get('pg:guides:v1'))).toEqual({
      'snaptrade-site 2026-12-26': { choice: 'agentic', app: null, done: ['agentic 0.0', 'agentic 0.1'] },
      'alpaca-site 2026-12-26': { choice: null, app: null, done: ['0.0'] },
    });
  });

  it('is forgotten when the guide was checked again, because its steps may be others', () => {
    saveProgress(alpacaGuide, { choice: null, app: null, done: ['0.0'] });
    expect(loadProgress({ ...alpacaGuide, checkedOn: '2027-02-01' })).toEqual(nothing);
  });

  it.each(['{', 'null', '5', '{"alpaca-site 2026-12-26":7}', '{"alpaca-site 2026-12-26":{"choice":4,"done":"all"}}'])('is nothing when it is damaged: %s', (value) => {
    stored.set('pg:guides:v1', value);
    expect(loadProgress(alpacaGuide)).toEqual(nothing);
  });

  it('is the guide that is open, until it is closed', () => {
    expect(loadOpenGuide()).toBeNull();
    saveOpenGuide({ id: 'moomoo-site', answer: 'moomoo' });
    expect(loadOpenGuide()).toEqual({ id: 'moomoo-site', answer: 'moomoo' });
    saveOpenGuide(null);
    expect(stored.size).toBe(0);
    for (const value of ['{', 'null', '{"id":"gone"}']) {
      stored.set('pg:guide:v1', value);
      expect(loadOpenGuide()).toBeNull();
    }
  });

  it('may be nothing at all, where the browser stores nothing', () => {
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('sessionStorage', undefined);
    expect(() => saveProgress(alpacaGuide, { choice: null, app: null, done: ['0.0'] })).not.toThrow();
    expect(() => saveOpenGuide({ id: 'moomoo-site', answer: 'moomoo' })).not.toThrow();
    expect(loadProgress(alpacaGuide)).toEqual(nothing);
    expect(loadOpenGuide()).toBeNull();
  });
});
