import { Client, InsufficientScopeError, ProtocolError, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import { brokerAddress } from './address.js';
import { BrokerError, cleanText } from './errors.js';

// Interactive Brokers' own MCP server, asked by this site and not by an AI.

export const MCP_URL = brokerAddress('https://api.ibkr.com/v1/api/mcp-public');
const WAIT = { timeout: 15_000 };
const END_WAIT = 3_000; // short, because the reader's answer is there by then

// The only tools this site ever calls. The server also has tools that act on live orders and lists them to everybody,
// so nothing is ever added here because of what it lists, or of what a tool says about itself.
export const HOLDINGS_TOOLS = ['get_account_positions', 'get_account_balances', 'get_account_summary', 'get_flow_type'];
export const DRAFT_TOOLS = [
  'get_flow_type', 'search_contracts', 'get_price_snapshot', 'get_order_instructions', 'create_order_instruction', 'delete_order_instruction',
];

export const draftsOn = () => process.env.IBKR_DRAFTS === 'on';

/** What the package threw, without its message, which may repeat what the server wrote. */
function toBrokerError(error) {
  const { name, code, status } = error;
  const stop = (kind, message, detail) => new BrokerError(kind, message, { cause: { name, code: detail ?? (status ? `HTTP ${status}` : code) } });
  if (error instanceof UnauthorizedError) return stop('SIGN_IN_AGAIN');
  if (error instanceof InsufficientScopeError) {
    return stop('REFUSED', 'Interactive Brokers needs a right for this that this site does not have. Connect it again.', `needs ${error.requiredScope}`);
  }
  if (error instanceof ProtocolError) return stop('REFUSED', undefined, `code ${code}`); // its text is for programmers
  if (status === 429) return stop('RATE_LIMITED');
  return stop(status >= 400 && status < 500 ? 'REFUSED' : 'UNREACHABLE');
}

function readJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The facts in the answer of a tool, which come as such or as text. The `cause` of a no has the words of IBKR as `reason`. */
function unwrap({ content, structuredContent, isError }) {
  const text = content?.find(({ type }) => type === 'text')?.text;
  const facts = structuredContent ?? readJson(text);
  if (isError) {
    const reason = cleanText(facts ? facts.message : text);
    throw new BrokerError('REFUSED', reason, { cause: { code: 'TOOL_ERROR', reason } });
  }
  if (facts === null || typeof facts !== 'object') throw new BrokerError('UNREACHABLE', undefined, { cause: { code: 'UNREADABLE' } });
  return facts;
}

/** Connects at the first request, and closes at the end in any case. Nothing is sent twice. */
async function connect({ credentials }, work) {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    authProvider: { token: async () => credentials.accessToken }, // without onUnauthorized, which would send a request again
    onInsufficientScope: 'throw',
    requestInit: { redirect: 'error' }, // following one would send the token, and a draft, a second time
    // The package limits the wait for an answer. This limits every request, also those that have none.
    fetch: (url, init) => fetch(url, {
      ...init,
      // A session has to end also when the package has given up the connection, and with it every request that has its signal.
      signal: init.method === 'DELETE' ? AbortSignal.timeout(END_WAIT) : AbortSignal.any([init.signal, AbortSignal.timeout(WAIT.timeout)]),
    }),
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
  });
  const client = new Client({ name: 'PatternGrow', version: '1.0.0' });
  let connecting;
  const request = async (send) => {
    try {
      await (connecting ??= client.connect(transport, WAIT));
      return await send(client);
    } catch (error) {
      throw toBrokerError(error);
    }
  };
  try {
    return await work(request);
  } finally {
    await transport.terminateSession().catch(() => {}); // a server may refuse that, and then ends it by itself
    await client.close().catch(() => {}); // the package keeps a stream open until then
  }
}

/** One connection, in which `work` asks `call(tool, args)`. */
export function withIbkr(ctx, work) {
  return connect(ctx, (request) => work(async (name, args = {}) => {
    if (!HOLDINGS_TOOLS.includes(name) && !(draftsOn() && DRAFT_TOOLS.includes(name))) {
      throw new BrokerError('REFUSED', 'This site does not use that part of Interactive Brokers.');
    }
    return unwrap(await request((client) => client.callTool({ name, arguments: args }, WAIT)));
  }));
}

/** Once more after a lost connection. Only for what changes nothing. */
async function retryLost(task) {
  try {
    return await task();
  } catch (error) {
    if (error.cause?.name !== 'TypeError') throw error; // which is what fetch throws then
    return task();
  }
}

export const read = (ctx, work) => retryLost(() => withIbkr(ctx, work));

/** Every tool the server has. In a connection of its own, because after this the package refuses answers that do not fit what a tool says of itself. */
export const listTools = (ctx) => retryLost(() => connect(ctx, async (request) => (await request((client) => client.listTools(undefined, WAIT))).tools));
