import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { Server, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';

// A stand-in for the MCP server of Interactive Brokers, on this computer. The site knows only the real address, so
// each test sends the requests for that address here, with `forward`.

export const IBKR = 'https://api.ibkr.com/v1/api/mcp-public';

const tool = (name, properties = {}, required = [], outputSchema = undefined) => ({ name, inputSchema: { type: 'object', properties, required }, outputSchema });
const text = { type: 'string' };
const oneOf = (...words) => ({ type: 'string', enum: words });
export const TOOLS = [
  tool('get_flow_type'), tool('get_account_positions'), tool('get_account_balances'), tool('get_account_summary'),
  tool('search_contracts', { query: text }, ['query']),
  tool('get_price_snapshot', { contract_id: { type: 'integer' }, market_data_names: { type: 'array' } }, ['contract_id']),
  tool('get_order_instructions'),
  tool('create_order_instruction', {
    contract_id: { type: 'integer', deprecated: true }, contract_id_ex: text, side: oneOf('BUY', 'SELL'), quantity: { type: 'number' },
    order_type: oneOf('LIMIT', 'MARKET', 'STOP'), limit_price: { type: 'number' }, time_in_force: oneOf('DAY', 'GTC', 'OPG'),
  }, ['side'], { type: 'object', properties: { id: text, url: text }, required: ['id', 'url'] }),
  tool('delete_order_instruction', { id: text }, ['id']),
  tool('get_account_orders'),
];

/** What a tool answers when it refuses. */
export const refusal = (...parts) => ({ isError: true, content: parts.map((part) => ({ type: 'text', text: part })) });
/** The same facts as text only. */
export const asText = (answer) => ({ content: [{ type: 'text', text: typeof answer === 'string' ? answer : JSON.stringify(answer) }] });
/** For a tool, or for a method such as 'initialize', that never answers. */
export const SILENCE = Symbol('silence');

/**
 * `answers` has a function for each tool, which gets the arguments and gives the facts, or a whole result with `content`.
 * `http(message, res)` may answer a request itself, and then gives true. `message` is null when a stream is opened or a session ended.
 * `sessions` has the open ones by their ID. With `hasSessions: false` it hands out none.
 */
export async function ibkrServer() {
  const fake = { tools: TOOLS, answers: {}, http: () => false, isJson: false, hasSessions: true, requests: [], calls: [], streams: new Set(), sessions: new Map() };

  const answerTool = async ({ params: { name, arguments: args } }) => {
    fake.calls.push([name, args]);
    if (!fake.answers[name]) throw new Error(`No answer for ${name}`);
    const answer = await fake.answers[name](args);
    if (answer === SILENCE) return new Promise(() => {});
    return Array.isArray(answer?.content) ? answer : { structuredContent: answer, content: [] };
  };

  const openTransport = async () => {
    const server = new Server({ name: 'ibkr-stand-in', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler('tools/list', async () => ({ tools: fake.tools }));
    server.setRequestHandler('tools/call', answerTool);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: fake.hasSessions ? randomUUID : undefined,
      onsessioninitialized: (id) => { fake.sessions.set(id, transport); },
      onsessionclosed: (id) => { fake.sessions.delete(id); },
      enableJsonResponse: fake.isJson,
    });
    await server.connect(transport);
    return transport;
  };

  const listener = createServer(async (req, res) => {
    res.setHeader('Connection', 'close'); // else the client keeps it with a timer, which looks like a pause of the site
    const body = Buffer.concat(await Array.fromAsync(req)).toString();
    const message = body ? JSON.parse(body) : null;
    fake.requests.push({ httpMethod: req.method, headers: req.headers, method: message?.method, params: message?.params });
    if (req.method === 'GET') {
      fake.streams.add(res);
      res.on('close', () => fake.streams.delete(res));
    }
    if (fake.http(message, res)) return;
    const transport = fake.sessions.get(req.headers['mcp-session-id']) ?? await openTransport();
    const answer = await transport.handleRequest(new Request(IBKR, { method: req.method, headers: req.headers, body: body || undefined }));
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    if (answer.body) Readable.fromWeb(answer.body).on('error', () => {}).pipe(res);
    else res.end();
  });
  await new Promise((resolve) => { listener.listen(0, '127.0.0.1', resolve); });

  const address = `http://127.0.0.1:${listener.address().port}/`;
  const { fetch } = globalThis; // before a test replaces it
  fake.forward = (init) => fetch(address, init);
  fake.close = () => new Promise((resolve) => { listener.close(resolve); listener.closeAllConnections(); });
  return fake;
}
