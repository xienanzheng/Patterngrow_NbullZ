import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRAFT_TOOLS, HOLDINGS_TOOLS, listTools, read, withIbkr } from '../brokers/ibkrClient.js';
import { asText, IBKR, ibkrServer, refusal, SILENCE, TOOLS } from './ibkrServer.js';

const SECRETS = /test-access/;
const LIVE_ORDER_TOOLS = ['submit_order', 'modify_order', 'cancel_order', 'answer_order_question'];
const AWAY = 'The broker could not be reached. Please try again.';
const NO_REASON = 'The broker refused this and gave no reason.';
const NOT_USED = 'This site does not use that part of Interactive Brokers.';
const FLOW = { flow_type: 'REVIEW_AND_APPROVE' };
const ctx = { credentials: { accessToken: 'test-access-1' } };

let server;
const flow = (call) => call('get_flow_type');
const failure = async (promise) => {
  const error = await promise.then(() => null, (thrown) => thrown);
  expect(error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
  expect(`${error.message} ${JSON.stringify(error.cause)}`).not.toMatch(SECRETS);
  return error;
};
const failsWith = async (promise, code, message) => {
  const error = await failure(promise);
  expect([error.code, error.message]).toEqual([code, message]);
  return error;
};
/** What was asked over HTTP, without the stream that the client opens by itself. */
const methods = () => server.requests.filter(({ httpMethod }) => httpMethod === 'POST').map(({ method }) => method);
const HANDSHAKE = ['initialize', 'notifications/initialized'];
/** The sessions that the site asked to end. */
const ended = () => server.requests.filter(({ httpMethod }) => httpMethod === 'DELETE').map(({ headers }) => headers['mcp-session-id']);
/** AbortSignal.timeout does not use the timers that the test controls. This does. */
const controlTimeouts = () => {
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('test-access-1', 'TimeoutError')), ms);
    return controller.signal;
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
};
/** Answers one kind of request with a status, and leaves the others to the server. */
const answerWith = (method, status, headers = {}, body = '') => {
  server.http = (message, res) => {
    if (message?.method !== method) return false;
    res.writeHead(status, headers).end(body);
    return true;
  };
};

beforeAll(async () => { server = await ibkrServer(); });
afterAll(() => server.close());
beforeEach(() => {
  Object.assign(server, { tools: TOOLS, answers: { get_flow_type: () => FLOW }, http: () => false, isJson: false, hasSessions: true, requests: [], calls: [] });
  vi.stubEnv('IBKR_DRAFTS', '');
  vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => server.forward(init));
  for (const method of ['log', 'info', 'debug', 'warn', 'error']) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(async () => {
  for (const method of ['log', 'info', 'debug', 'warn', 'error']) expect(JSON.stringify(console[method].mock.calls)).not.toMatch(SECRETS);
  for (const { httpMethod, headers } of server.requests) {
    expect(headers).toMatchObject({ authorization: 'Bearer test-access-1', 'user-agent': expect.stringMatching(/./) });
    if (httpMethod !== 'DELETE') expect(headers.accept).toContain('text/event-stream');
  }
  expect([...new Set(fetch.mock.calls.map(([url]) => String(url)))].filter((url) => url !== IBKR)).toEqual([]);
  vi.useRealTimers();
  await vi.waitFor(() => expect([server.streams.size, server.sessions.size]).toEqual([0, 0])); // nothing stays open, whatever happened
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('one connection', () => {
  it('signs each request with the token, and is closed at the end', async () => {
    server.answers.get_account_balances = () => ({ balances: [] });
    const answer = await withIbkr(ctx, async (call) => {
      const answers = [await flow(call), await call('get_account_balances')];
      await vi.waitFor(() => expect(server.streams.size).toBe(1)); // the stream that the package opens by itself
      return answers;
    });
    expect(answer).toEqual([FLOW, { balances: [] }]);
    expect(methods()).toEqual([...HANDSHAKE, 'tools/call', 'tools/call']);
    expect(server.calls).toEqual([['get_flow_type', {}], ['get_account_balances', {}]]);
    await vi.waitFor(() => expect(server.streams.size).toBe(0));
  });

  it('is opened once for two questions at the same moment', async () => {
    await withIbkr(ctx, (call) => Promise.all([flow(call), flow(call)]));
    expect(methods()).toEqual([...HANDSHAKE, 'tools/call', 'tools/call']);
  });

  it('is closed when what uses it fails', async () => {
    await expect(withIbkr(ctx, async (call) => { await flow(call); throw new RangeError('mine'); })).rejects.toThrow(new RangeError('mine'));
    await vi.waitFor(() => expect(server.streams.size).toBe(0));
  });
});

describe('the session at the server', () => {
  /** Answers the request that ends a session. */
  const whenEnded = (answer) => {
    server.http = (_message, res) => {
      if (res.req.method !== 'DELETE') return false;
      answer(res);
      return true;
    };
  };

  it('is ended once, after the last answer', async () => {
    const id = await withIbkr(ctx, async (call) => {
      await flow(call);
      expect([server.sessions.size, ended()]).toEqual([1, []]);
      return [...server.sessions.keys()][0];
    });
    expect([server.sessions.size, ended()]).toEqual([0, [id]]);
  });

  it.each([['what uses it fails', async (call) => { await flow(call); throw new RangeError('mine'); }], ['a tool says no', (call) => call('get_account_balances')]])('is ended when %s', async (_name, work) => {
    server.answers.get_account_balances = () => refusal('No.');
    await expect(withIbkr(ctx, work)).rejects.toThrow();
    expect(ended()).toHaveLength(1);
  });

  it('is ended when the connection fails after it was opened', async () => {
    answerWith('notifications/initialized', 500);
    await failsWith(withIbkr(ctx, flow), 'UNREACHABLE', AWAY);
    expect(ended()).toHaveLength(1);
  });

  it('is not needed, and then nothing is ended', async () => {
    server.hasSessions = false;
    expect(await withIbkr(ctx, flow)).toEqual(FLOW);
    expect(ended()).toEqual([]);
  });

  it.each([
    ['is told that sessions end by themselves', (res) => res.writeHead(405).end()], ['is refused', (res) => res.writeHead(404).end()], ['fails', (res) => res.writeHead(500).end()],
    ['gets no answer', (res) => res.destroy()],
  ])('is no matter for the reader when the wish to end it %s', async (_name, answer) => {
    whenEnded(answer);
    expect(await read(ctx, flow)).toEqual(FLOW);
    expect([ended().length, server.calls.length]).toEqual([1, 1]);
    server.sessions.clear(); // it is still open there
  });

  it('is given up after three seconds without an answer, so that the reader does not wait for it', async () => {
    controlTimeouts();
    let isAsked;
    const asked = new Promise((resolve) => { isAsked = resolve; });
    whenEnded(isAsked);
    let isOver = false;
    const answer = withIbkr(ctx, flow).finally(() => { isOver = true; });
    await asked;
    await vi.advanceTimersByTimeAsync(2900);
    expect(isOver).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(await answer).toEqual(FLOW);
    server.sessions.clear();
  });
});

describe('the tools', () => {
  it('are nine, in two fixed lists', () => {
    expect(new Set([...HOLDINGS_TOOLS, ...DRAFT_TOOLS]).size).toBe(9);
    expect(HOLDINGS_TOOLS).toEqual(['get_account_positions', 'get_account_balances', 'get_account_summary', 'get_flow_type']);
    expect(DRAFT_TOOLS).toEqual([
      'get_flow_type', 'search_contracts', 'get_price_snapshot', 'get_order_instructions', 'create_order_instruction', 'delete_order_instruction',
    ]);
  });

  it.each([...LIVE_ORDER_TOOLS, 'get_account_orders', 'GET_FLOW_TYPE', '', undefined])('never include %s, and nothing is asked', async (name) => {
    vi.stubEnv('IBKR_DRAFTS', 'on');
    server.tools = [...TOOLS, ...LIVE_ORDER_TOOLS.map((one) => ({ name: one, inputSchema: { type: 'object' } }))];
    await failsWith(withIbkr(ctx, (call) => call(name, {})), 'REFUSED', NOT_USED);
    expect(server.requests).toEqual([]);
  });

  it.each(['', 'off', 'ON', 'true', ' on'])('are only those for holdings while the switch is "%s"', async (value) => {
    vi.stubEnv('IBKR_DRAFTS', value);
    for (const name of DRAFT_TOOLS.slice(1)) await failsWith(withIbkr(ctx, (call) => call(name, {})), 'REFUSED', NOT_USED);
    expect(server.requests).toEqual([]);
    expect(await withIbkr(ctx, flow)).toEqual(FLOW);
  });

  it('for live orders are named nowhere in the code', () => {
    const root = resolve(fileURLToPath(import.meta.url), '../../..');
    const files = ['backend', 'frontend/src'].flatMap((folder) => readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(jsx?|mjs|cjs|sql)$/.test(entry.name)).map((entry) => join(entry.parentPath, entry.name)))
      .filter((file) => !/\/node_modules\/|\/backend\/tests\//.test(file));
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((file) => LIVE_ORDER_TOOLS.some((name) => readFileSync(file, 'utf8').includes(name)))).toEqual([]);
  });
});

describe('an answer', () => {
  it.each([['a stream', false], ['JSON', true]])('is read from %s, as facts or as text', async (_name, isJson) => {
    server.isJson = isJson;
    expect(await withIbkr(ctx, flow)).toEqual(FLOW);
    server.answers.get_flow_type = () => asText(FLOW);
    expect(await withIbkr(ctx, flow)).toEqual(FLOW);
  });

  it.each([
    ['text that is no JSON', asText('Service message')], ['nothing', { content: [] }], ['null', asText('null')], ['a number', asText('5')], ['half of it', asText('{"flow_type":')],
    ['a picture', { content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }] }],
  ])('of %s is none', async (_name, answer) => {
    server.answers.get_flow_type = () => answer;
    await failsWith(withIbkr(ctx, flow), 'UNREACHABLE', AWAY);
  });

  it.each([
    ['its reason', [JSON.stringify({ code: -32400, message: 'Trading is <b>not</b> permitted. See https://ibkr.test/help?token=abc', data: null })], 'Trading is not permitted. See'],
    ['a reason as text', ['No trading permissions.'], 'No trading permissions.'],
    ['a long reason', [`No ${'more '.repeat(200)}`], `No ${'more '.repeat(200)}`.slice(0, 300)],
    ['no reason', [], NO_REASON], ['no message', ['{"code":-32400}'], NO_REASON],
  ])('that is a no gives %s', async (_name, parts, message) => {
    server.answers.get_flow_type = () => refusal(...parts);
    await failsWith(withIbkr(ctx, flow), 'REFUSED', message);
    expect(methods()).toEqual([...HANDSHAKE, 'tools/call']);
  });

  it('that is an error of the protocol is a no, without its text for programmers', async () => {
    server.answers.get_flow_type = () => { throw new Error('Invalid tools/call result: test-access-1'); };
    const error = await failsWith(withIbkr(ctx, flow), 'REFUSED', NO_REASON);
    expect(error.cause.code).toBe('code -32603');
  });

  it.each([
    ['initialize', 401, 'SIGN_IN_AGAIN', 'The saved sign-in for this broker no longer works. Please connect it again.'],
    ['tools/call', 401, 'SIGN_IN_AGAIN', 'The saved sign-in for this broker no longer works. Please connect it again.'],
    ['tools/call', 429, 'RATE_LIMITED', 'The broker is getting too many requests. Please try again shortly.'],
    ['tools/call', 403, 'REFUSED', NO_REASON], ['tools/call', 500, 'UNREACHABLE', AWAY], ['initialize', 503, 'UNREACHABLE', AWAY],
  ])('to %s with HTTP %i is %s, and is asked once', async (method, status, code, message) => {
    answerWith(method, status, {}, 'test-access-1 is not valid');
    await failsWith(withIbkr(ctx, flow), code, message);
    expect(methods().filter((one) => one === method)).toHaveLength(1);
  });

  it('that names a missing right says to connect again, and the log says which right', async () => {
    answerWith('tools/call', 403, { 'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="mcp.write"' });
    const error = await failsWith(withIbkr(ctx, flow), 'REFUSED', 'Interactive Brokers needs a right for this that this site does not have. Connect it again.');
    expect(error.cause.code).toBe('needs mcp.write');
  });

  it('that leads elsewhere is not followed', async () => {
    answerWith('tools/call', 307, { Location: '/elsewhere' });
    await failsWith(withIbkr(ctx, flow), 'UNREACHABLE', AWAY);
    expect(methods()).toEqual([...HANDSHAKE, 'tools/call']);
  });

  it('of a web page is none', async () => {
    answerWith('tools/call', 200, { 'Content-Type': 'text/html' }, '<html>');
    await failsWith(withIbkr(ctx, flow), 'UNREACHABLE', AWAY);
  });

  it.each(['initialize', 'notifications/initialized', 'tools/call'])('to %s is awaited for 15 seconds', async (method) => {
    controlTimeouts();
    let isAsked;
    const asked = new Promise((resolve) => { isAsked = resolve; });
    server.http = (message) => {
      if (message?.method !== method) return false;
      isAsked();
      return true;
    };
    let isOver = false;
    const failing = failure(withIbkr(ctx, flow)).finally(() => { isOver = true; });
    await asked;
    await vi.advanceTimersByTimeAsync(14_500);
    expect(isOver).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await failing).toMatchObject({ code: 'UNREACHABLE', message: AWAY });
  });

  it('of a tool that is silent is awaited for 15 seconds too', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let isAsked;
    const asked = new Promise((resolve) => { isAsked = resolve; });
    server.answers.get_flow_type = () => { isAsked(); return SILENCE; };
    const failing = failure(withIbkr(ctx, flow));
    await asked;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await failing).toMatchObject({ code: 'UNREACHABLE', message: AWAY, cause: { code: 'REQUEST_TIMEOUT' } });
  });
});

describe('a lost connection', () => {
  const loseFirst = (method, times = 1) => {
    let left = times;
    server.http = (message, res) => {
      if (message?.method !== method || !left) return false;
      left -= 1;
      res.destroy();
      return true;
    };
  };

  it.each(['initialize', 'tools/call'])('at %s is tried once more when reading', async (method) => {
    loseFirst(method);
    expect(await read(ctx, flow)).toEqual(FLOW);
    expect(server.calls).toHaveLength(1);
  });

  it('is told when the second try fails too', async () => {
    loseFirst('tools/call', 2);
    await failsWith(read(ctx, flow), 'UNREACHABLE', AWAY);
    expect(methods().filter((method) => method === 'tools/call')).toHaveLength(2);
  });

  it('is never tried again in a connection that may change something', async () => {
    loseFirst('tools/call');
    await failsWith(withIbkr(ctx, flow), 'UNREACHABLE', AWAY);
    expect(methods().filter((method) => method === 'tools/call')).toHaveLength(1);
  });

  it.each([['a no', refusal('No.'), 'REFUSED'], ['an unreadable answer', asText('?'), 'UNREACHABLE']])('is not the same as %s, which is asked once', async (_name, answer, code) => {
    server.answers.get_flow_type = () => answer;
    expect((await failure(read(ctx, flow))).code).toBe(code);
    expect(server.calls).toHaveLength(1);
  });
});

describe('listTools', () => {
  it('gives every tool with what it takes', async () => {
    const tools = await listTools(ctx);
    expect(tools.map(({ name }) => name)).toEqual(TOOLS.map(({ name }) => name));
    expect(tools[4].inputSchema).toEqual({ type: 'object', properties: { query: { type: 'string' } }, required: ['query'] });
    expect(server.calls).toEqual([]);
  });

  it('fails like any other question', async () => {
    answerWith('tools/list', 401);
    await failsWith(listTools(ctx), 'SIGN_IN_AGAIN', 'The saved sign-in for this broker no longer works. Please connect it again.');
  });
});
