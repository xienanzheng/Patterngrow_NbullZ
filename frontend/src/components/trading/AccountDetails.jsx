import { useEffect, useState } from 'react';
import { Card } from '../Card';
import RemoveButton from '../RemoveButton';
import { useOneRequest } from '../../hooks/useOneRequest';
import { cancelBrokerOrder, getBrokerAccount } from '../../services/api';
import { loadProblem } from '../../utils/dashboardState';
import { formatChange, formatGain, formatMoment, formatNumber, formatPrice } from '../../utils/format';
import { accountLabel, cancelledText, cancelProblem, orderWords, statusWords, termsWords } from '../../utils/trading';
import { directionColor, WIDE } from '../../utils/ui';

const HEAD = 'py-2 pl-3 text-right font-medium';
const CELL = 'py-2 pl-3 text-right align-top';
const FROM_SM = 'hidden sm:table-cell';

function Holdings({ positions, omitted }) {
  return (
    <>
      {positions.length ? (
        <div className={WIDE}><table className="w-full text-sm">
          <thead className="border-b border-zinc-800 text-xs text-zinc-400">
            <tr>
              <th scope="col" className="py-2 text-left font-medium">Name</th>
              <th scope="col" className={`${HEAD} ${FROM_SM}`}>Shares</th>
              <th scope="col" className={`${HEAD} ${FROM_SM}`}>Average cost</th>
              <th scope="col" className={`${HEAD} ${FROM_SM}`}>Price</th>
              <th scope="col" className={HEAD}>Value</th>
              <th scope="col" className={HEAD}>Gain</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800 text-zinc-100">
            {positions.map(({ symbol, name, quantity, averageCost, price, value, gain, gainPercent, currency }, index) => (
              // Two rows can have the same ticker, or none.
              <tr key={index}>
                <th scope="row" className="py-2 text-left align-top font-normal">
                  <span className="font-semibold">{symbol ?? name ?? 'Name not given'}</span>
                  {symbol && name ? <span className="block text-xs text-zinc-400">{name}</span> : null}
                  <span className="block text-xs text-zinc-400 sm:hidden">{formatNumber(quantity, 9)} at {formatPrice(averageCost, currency)}</span>
                </th>
                <td className={`${CELL} ${FROM_SM}`}>{formatNumber(quantity, 9)}</td>
                <td className={`${CELL} ${FROM_SM}`}>{formatPrice(averageCost, currency)}</td>
                <td className={`${CELL} ${FROM_SM}`}>{formatPrice(price, currency)}</td>
                <td className={CELL}>{formatPrice(value, currency)}</td>
                <td className={`${CELL} font-medium ${directionColor(gain)}`}>
                  <span className="block">{formatGain(gain, currency)}</span>
                  {gainPercent == null ? null : <span className="block text-xs font-normal">{formatChange(gainPercent)}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      ) : null}
      {omitted ? (
        <p className="mt-2 text-sm text-amber-200">
          {omitted === 1 ? 'One more holding is' : `${omitted} more holdings are`} not shown. This page only lists stocks and funds, so this is not everything in the account.
        </p>
      ) : null}
      {!positions.length && !omitted ? <p className="text-sm text-zinc-300">This account holds nothing.</p> : null}
    </>
  );
}

/** Which orders a broker gives. None gives all of them. */
const ORDERS_SHOWN = {
  alpaca: 'These are the newest 25 orders.',
  snaptrade: 'SnapTrade gives the orders of the last 24 hours. Older ones are in your broker\'s app.',
  moomoo: 'These are the open orders, and those that ended in the last 24 hours.',
  ibkr: 'These are the drafts that wait for you. What became of a draft is only shown at Interactive Brokers.',
};

const IN_DOLLARS = ['alpaca', 'moomoo']; // brokers whose list has only US orders. The others name no currency with an order.

function Orders({ orders, broker, onCancel }) {
  const currency = IN_DOLLARS.includes(broker) ? 'USD' : null;
  return (
    <>
      {orders.length ? (
        <ul className="divide-y divide-zinc-800 text-sm">
          {orders.map((order) => (
            <li key={order.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="font-medium text-zinc-100">{[orderWords(order), termsWords(order, currency)].filter(Boolean).join(', ')}</p>
                <p className="text-zinc-300">{statusWords(order, currency)}</p>
                <p className="text-xs text-zinc-400">{formatMoment(order.submittedAt)}</p>
              </div>
              {order.canCancel ? <RemoveButton name={orderWords(order)} action="Cancel" onRemove={() => onCancel(order)} /> : null}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-zinc-300">No orders.</p>}
      <p className="mt-2 text-xs leading-relaxed text-zinc-400">{ORDERS_SHOWN[broker]}</p>
    </>
  );
}

/** Holdings and orders of one account. Loads again when `refresh` changes. */
export default function AccountDetails({ account, refresh, accessToken, onChanged }) {
  const { broker, id } = account;
  const [answer, setAnswer] = useState({}); // `data` stays when a later load fails, and `error` is why it did
  useEffect(() => {
    let isCurrent = true;
    getBrokerAccount({ broker, id }, accessToken).then(
      (data) => { if (isCurrent) setAnswer({ data }); },
      (err) => { if (isCurrent) setAnswer((before) => ({ ...before, error: loadProblem(err) })); },
    );
    return () => { isCurrent = false; };
  }, [broker, id, accessToken, refresh]);

  const [message, setMessage] = useState('');
  const [, run] = useOneRequest();
  const cancel = (order) => run(async () => {
    setMessage(`Asking the broker to cancel ${orderWords(order)}…`);
    try {
      await cancelBrokerOrder(account, order.id, accessToken);
      setMessage(cancelledText(order, broker));
    } catch (err) {
      setMessage(cancelProblem(order, err));
    }
    onChanged();
  });

  const { data, error } = answer;
  const reasons = data?.problems.map(({ message: reason }) => reason).join(' ');
  const waiting = error ? <p className="text-sm text-amber-200">{error}</p> : <p className="min-h-12 text-sm text-zinc-400">Loading…</p>;
  const old = data && error ? <p role="alert" className="mb-3 text-sm text-amber-200">This could not be refreshed, so it is from before. {error}</p> : null;
  const label = <span className="text-xs text-zinc-400">{accountLabel(account)}</span>;
  return (
    <>
      <Card title="Holdings" aside={label}>
        {old}
        {!data ? waiting : data.positions ? <Holdings positions={data.positions} omitted={data.omitted} />
          : <p className="text-sm text-amber-200">The holdings could not be loaded. {reasons}</p>}
      </Card>
      <Card title="Orders" aside={label}>
        {old}
        <p role="status" className={message ? 'mb-3 text-sm text-zinc-100' : 'sr-only'}>{message}</p>
        {!data ? waiting : data.orders ? <Orders orders={data.orders} broker={broker} onCancel={cancel} />
          : <p className="text-sm text-amber-200">The orders could not be loaded. {reasons}</p>}
      </Card>
    </>
  );
}
