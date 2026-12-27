import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Card, Figure, RetryButton } from './Card';
import RemoveButton from './RemoveButton';
import { connectBroker, disconnectBroker, getBrokerPortfolio, placeBrokerOrder } from '../services/api';
import { formatChange, formatGain, formatMoment, formatPrice } from '../utils/format';
import { orderAmount, orderProblem, orderWords, readOrder, sideWords, statusWords } from '../utils/trading';
import { BUTTON, directionColor, FIELD, FOCUS, PRIMARY, WIDE } from '../utils/ui';

const FILL_WAIT_MS = 2000; // a paper order is usually filled by then
const LABEL = 'block text-xs text-zinc-400';

// The broker sends amounts as text.
const number = (value) => (value == null || value === '' ? null : Number(value));
const money = (value) => formatPrice(number(value), 'USD');

function ConnectForm({ accessToken, onConnected }) {
  const [form, setForm] = useState({ keyId: '', secretKey: '', isPaper: true });
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (change) => setForm((prev) => ({ ...prev, ...change }));

  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    const keyId = form.keyId.trim();
    const secretKey = form.secretKey.trim();
    if (!keyId || !secretKey) {
      setProblem('Enter both the key ID and the secret key.');
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      await connectBroker({ keyId, secretKey, isPaper: form.isPaper }, accessToken);
      onConnected();
    } catch (err) {
      setProblem(err.message);
      setBusy(false);
    }
  };

  return (
    <Card title="Connect a paper account" className="max-w-2xl">
      <p className="text-sm text-zinc-300">A paper account at Alpaca trades with practice money. Create one at alpaca.markets, open Paper Trading there and generate a pair of keys.</p>
      <form onSubmit={submit} className="mt-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={LABEL}>
            Key ID
            <input type="text" autoComplete="off" spellCheck="false" value={form.keyId} onChange={(event) => set({ keyId: event.target.value })} className={`mt-1 ${FIELD}`} />
          </label>
          <label className={LABEL}>
            Secret key
            <input type="password" autoComplete="off" value={form.secretKey} onChange={(event) => set({ secretKey: event.target.value })} className={`mt-1 ${FIELD}`} />
          </label>
        </div>
        <label className="flex min-h-10 items-center gap-2 text-sm text-zinc-200">
          <input type="checkbox" checked={form.isPaper} onChange={(event) => set({ isPaper: event.target.checked })} className={`h-4 w-4 accent-amber-400 ${FOCUS}`} />
          These keys are for a paper account
        </label>
        {form.isPaper ? null : <p className="text-sm text-amber-200">Keys of a live account can move real money. You can look at a live account here, but orders for it are turned off.</p>}
        <button type="submit" aria-disabled={busy} className={PRIMARY}>{busy ? 'Connecting…' : 'Connect'}</button>
      </form>
      <p role="alert" className="mt-2 text-sm text-red-300">{problem}</p>
    </Card>
  );
}

/** Asks before an order is sent. `order` is what will be sent, word for word; null keeps it closed. */
function ConfirmOrder({ order, onCancel, onConfirm }) {
  const ref = useRef(null);
  const id = useId();
  useEffect(() => {
    if (order) ref.current.showModal();
    else ref.current.close();
  }, [order]);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onCancel} className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-lg border border-zinc-700 bg-zinc-900 p-5 text-zinc-100 backdrop:bg-black/70">
      {order ? (
        <>
          <h2 id={id} className="text-base font-semibold">Send this paper order?</h2>
          <dl className="mt-3 grid grid-cols-3 gap-3">
            <Figure label="Side" value={sideWords(order.side)} />
            <Figure label="Quantity" value={orderAmount(order)} />
            <Figure label="Symbol" value={order.symbol} />
          </dl>
          <p className="mt-3 text-sm text-zinc-300">It is a market order for today. The price is whatever the market gives when it is filled.</p>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={onCancel} className={BUTTON}>Cancel</button>
            <button type="button" onClick={onConfirm} className={PRIMARY}>{orderWords(order)}</button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}

function PaperTrade({ accessToken, defaultSymbol, onSent }) {
  const [typed, setTyped] = useState(null); // null follows the stock on the chart
  const [side, setSide] = useState('buy');
  const [qty, setQty] = useState('1');
  const [asked, setAsked] = useState(null); // the order waiting for a yes
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const symbol = typed ?? defaultSymbol ?? '';

  const review = (event) => {
    event.preventDefault();
    if (sending) return;
    const { order, problem } = readOrder({ symbol, side, qty });
    setMessage(problem ?? '');
    if (order) setAsked(order);
  };

  const send = async () => {
    const order = asked;
    setAsked(null);
    setSending(true);
    setMessage(`Sending: ${orderWords(order)}…`);
    try {
      const { order: answer } = await placeBrokerOrder(order, accessToken);
      setMessage(`Sent: ${orderWords(order)}. Status at Alpaca: ${statusWords(answer?.status).toLowerCase()}.`);
    } catch (err) {
      setMessage(orderProblem(order, err));
    } finally {
      setSending(false);
      onSent();
    }
  };

  return (
    <Card title="Paper trade">
      <form onSubmit={review} className="space-y-3">
        <label className={LABEL}>
          Ticker
          <input type="text" autoComplete="off" spellCheck="false" value={symbol} onChange={(event) => setTyped(event.target.value.toUpperCase())} className={`mt-1 ${FIELD}`} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className={LABEL}>
            Side
            <select value={side} onChange={(event) => setSide(event.target.value)} className={`mt-1 ${FIELD}`}>
              <option value="buy">Buy</option>
              <option value="sell">Sell</option>
            </select>
          </label>
          <label className={LABEL}>
            Quantity
            <input type="number" inputMode="decimal" min="0" step="any" value={qty} onChange={(event) => setQty(event.target.value)} className={`mt-1 ${FIELD}`} />
          </label>
        </div>
        <button type="submit" aria-disabled={sending} className={`w-full ${PRIMARY}`}>{sending ? 'Sending…' : 'Review order'}</button>
      </form>
      <p role="status" className="mt-3 text-sm text-zinc-200">{message}</p>
      <p className="mt-1 text-xs text-zinc-400">Practice money only. You confirm each order before it is sent.</p>
      <ConfirmOrder order={asked} onCancel={() => setAsked(null)} onConfirm={send} />
    </Card>
  );
}

const HEAD = 'py-2 pl-3 text-right font-medium';
const CELL = 'py-2 pl-3 text-right align-top';

function Positions({ positions, problem }) {
  if (!positions) return <p className="text-sm text-amber-200">{problem ?? 'The positions could not be loaded.'}</p>;
  if (!positions.length) return <p className="text-sm text-zinc-300">No open positions.</p>;
  return (
    <div className={WIDE}><table className="w-full text-sm">
      <thead className="border-b border-zinc-800 text-xs text-zinc-400">
        <tr>
          <th scope="col" className="py-2 text-left font-medium">Symbol</th>
          <th scope="col" className={`${HEAD} hidden sm:table-cell`}>Quantity</th>
          <th scope="col" className={`${HEAD} hidden sm:table-cell`}>Average cost</th>
          <th scope="col" className={`${HEAD} hidden sm:table-cell`}>Price</th>
          <th scope="col" className={HEAD}>Value</th>
          <th scope="col" className={HEAD}>Gain</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-zinc-800 text-zinc-100">
        {positions.map((row) => (
          <tr key={row.asset_id ?? row.symbol}>
            <th scope="row" className="py-2 text-left align-top font-semibold">
              {row.symbol}
              <span className="block text-xs font-normal text-zinc-400 sm:hidden">{orderAmount(row)} at {money(row.avg_entry_price)}</span>
            </th>
            <td className={`${CELL} hidden sm:table-cell`}>{orderAmount(row)}</td>
            <td className={`${CELL} hidden sm:table-cell`}>{money(row.avg_entry_price)}</td>
            <td className={`${CELL} hidden sm:table-cell`}>{money(row.current_price)}</td>
            <td className={CELL}>{money(row.market_value)}</td>
            <td className={`${CELL} font-medium ${directionColor(number(row.unrealized_pl))}`}>
              <span className="block">{formatGain(number(row.unrealized_pl), 'USD')}</span>
              {row.unrealized_plpc != null ? <span className="block text-xs font-normal">{formatChange(number(row.unrealized_plpc) * 100)}</span> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

function Orders({ orders, problem }) {
  if (!orders) return <p className="text-sm text-amber-200">{problem ?? 'The orders could not be loaded.'}</p>;
  if (!orders.length) return <p className="text-sm text-zinc-300">No orders yet.</p>;
  return (
    <ul className="divide-y divide-zinc-800 text-sm">
      {orders.map((order) => (
        <li key={order.id} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
          <span className="font-medium text-zinc-100">{sideWords(order.side)} {orderAmount(order)} {order.symbol}</span>
          <span className="text-zinc-300">{statusWords(order.status)}{order.filled_avg_price != null ? ` at ${money(order.filled_avg_price)}` : ''}</span>
          <span className="w-full text-xs text-zinc-400">{formatMoment(order.submitted_at)}</span>
        </li>
      ))}
    </ul>
  );
}

export default function BrokerPanel({ accessToken, defaultSymbol }) {
  const [view, setView] = useState({ status: 'loading' }); // 'loading', 'none', 'ready' or 'error'
  const [message, setMessage] = useState('');
  const mounted = useRef(true);
  const timer = useRef(null);

  const load = useCallback(async () => {
    setMessage('');
    try {
      const data = await getBrokerPortfolio(accessToken);
      if (mounted.current) setView({ status: 'ready', data });
    } catch (err) {
      if (!mounted.current) return;
      if (err.status === 404) setView({ status: 'none' });
      // What was on the page stays there; only the first load has nothing to show.
      else setView((prev) => (prev.data ? { ...prev, stale: err.message } : { status: 'error', error: err.message }));
    }
  }, [accessToken]);

  useEffect(() => {
    mounted.current = true;
    if (accessToken) load();
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, [accessToken, load]);

  const afterOrder = () => {
    clearTimeout(timer.current);
    if (mounted.current) timer.current = setTimeout(load, FILL_WAIT_MS);
  };

  const disconnect = async () => {
    try {
      await disconnectBroker(accessToken);
      setView({ status: 'none' });
    } catch (err) {
      setMessage(`Still connected. ${err.message}`);
    }
  };

  if (!accessToken) return <Card title="Trading"><p className="text-sm text-zinc-300">Sign in to connect a paper account.</p></Card>;
  if (view.status === 'loading') return <Card title="Trading"><p role="status" className="min-h-20 text-sm text-zinc-400">Loading…</p></Card>;
  if (view.status === 'none') return <ConnectForm accessToken={accessToken} onConnected={load} />;
  if (view.status === 'error') {
    return (
      <Card title="Trading">
        <p role="alert" className="text-sm text-zinc-300">The Alpaca account could not be loaded. {view.error}</p>
        <div className="flex flex-wrap items-center gap-3">
          <RetryButton onRetry={load} />
          <div className="mt-2"><RemoveButton name="the Alpaca account" action="Disconnect" onRemove={disconnect} /></div>
        </div>
        <p role="status" className="mt-2 text-sm text-zinc-200">{message}</p>
      </Card>
    );
  }

  const { account, positions, orders, isPaper, errors = {} } = view.data;
  const [equity, before] = [number(account?.equity), number(account?.last_equity)];
  const change = equity != null && before != null ? equity - before : null;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start">
      <div className="lg:col-start-2 lg:row-start-1">
        {isPaper === true
          ? <PaperTrade accessToken={accessToken} defaultSymbol={defaultSymbol} onSent={afterOrder} />
          : <Card title="Orders"><p className="text-sm text-zinc-300">Live orders are turned off. To practise, disconnect this account and connect a paper one.</p></Card>}
      </div>
      <div className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-1">
        <Card
          title={isPaper === true ? 'Alpaca paper account' : 'Alpaca live account'}
          aside={(
            <div className="flex items-center gap-2">
              <RemoveButton name="the Alpaca account" action="Disconnect" onRemove={disconnect} />
              <button type="button" onClick={load} className={BUTTON}>Refresh</button>
            </div>
          )}
        >
          {view.stale ? <p role="alert" className="mb-3 text-sm text-amber-200">The account could not be refreshed, so these are the figures from before. {view.stale}</p> : null}
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Figure label="Portfolio value" value={money(account?.portfolio_value)} />
            <Figure label="Change since the last close" value={formatGain(change, 'USD')} className={directionColor(change)} />
            <Figure label="Cash" value={money(account?.cash)} />
            <Figure label="Buying power" value={money(account?.buying_power)} />
          </dl>
          <p role="status" className={message ? 'mt-3 text-sm text-red-300' : 'sr-only'}>{message}</p>
        </Card>
        <Card title="Open positions"><Positions positions={positions} problem={errors.positions} /></Card>
        <Card title="Recent orders"><Orders orders={orders} problem={errors.orders} /></Card>
      </div>
    </div>
  );
}
