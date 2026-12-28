import { useState } from 'react';
import { Card } from '../Card';
import { useOneRequest } from '../../hooks/useOneRequest';
import { previewOrder } from '../../services/api';
import { loadProblem } from '../../utils/dashboardState';
import { accountLabel, moneyWords, readOrder, whyBlocked } from '../../utils/trading';
import { FIELD, PRIMARY } from '../../utils/ui';
import Choices from './Choices';

const LABEL = 'block text-xs text-zinc-400';
const keyOf = ({ broker, id }) => `${broker} ${id}`;
const nameOf = (account) => `${moneyWords(account.isPaper)}: ${accountLabel(account)}`;

const SIDES = [{ value: 'buy', label: 'Buy' }, { value: 'sell', label: 'Sell' }];
const TYPES = [
  { value: 'limit', label: 'Limit', note: 'You set the worst price you accept. If the market does not reach it, nothing is traded.' },
  { value: 'market', label: 'Market', note: 'You take the next price there is. It can differ from the last one you saw.' },
];

/**
 * The order as the reader types it. Reviewing it asks the broker what it would be, and sends nothing.
 * `found` is the answer with the accounts, null until it has arrived, and `account` the chosen one, or null.
 */
export default function OrderForm({ form, onForm, found, account, onAccount, liveOrders, sending, accessToken, onReview, onSignInLost }) {
  const [problem, setProblem] = useState('');
  const [busy, run] = useOneRequest();
  const accounts = found?.accounts ?? [];
  const blocked = account ? whyBlocked(account, liveOrders) : null;
  const field = (name) => ({ value: form[name], onChange: (event) => onForm({ [name]: event.target.value }) });

  const review = (event) => {
    event.preventDefault();
    if (sending) return;
    run(async () => {
      const read = account ? readOrder(form) : { problem: 'Choose an account.' };
      setProblem(read.problem ?? '');
      if (read.problem) return;
      try {
        const { order } = await previewOrder(account, read.order, accessToken);
        onReview(order);
      } catch (err) {
        setProblem(`${loadProblem(err)} Nothing was sent.`);
        if (err.code === 'SIGN_IN_AGAIN') onSignInLost();
      }
    });
  };

  return (
    <Card title="Order">
      <form onSubmit={review} className="space-y-3">
        {accounts.length ? (
          <div>
            <label className={LABEL}>
              Account
              <select
                value={account ? keyOf(account) : ''}
                onChange={(event) => onAccount(accounts.find((one) => keyOf(one) === event.target.value))}
                className={`mt-1 ${FIELD}`}
              >
                {account ? null : <option value="">Choose an account</option>}
                {accounts.map((one) => <option key={keyOf(one)} value={keyOf(one)}>{nameOf(one)}</option>)}
              </select>
            </label>
            {/* The box cuts a long name at its end, where the digits are. */}
            {account ? <p className="mt-1 text-sm text-zinc-300 [overflow-wrap:anywhere]">{nameOf(account)}</p> : null}
          </div>
        ) : <p className="text-sm text-zinc-300">{found ? 'Without a connected account you can still fill this in, and copy it for your own app below.' : 'Your accounts are not loaded yet. You can fill this in already.'}</p>}
        <label className={LABEL}>
          Ticker
          <input type="text" autoComplete="off" spellCheck="false" value={form.symbol} onChange={(event) => onForm({ symbol: event.target.value.toUpperCase() })} className={`mt-1 ${FIELD}`} />
        </label>
        <Choices legend="Buy or sell" name="order-side" options={SIDES} value={form.side} onChange={(side) => onForm({ side })} />
        {/* Text fields, because a number field changes its number when the page is scrolled over it. */}
        <label className={LABEL}>
          Number of shares, whole ones only
          <input type="text" inputMode="numeric" autoComplete="off" {...field('quantity')} className={`mt-1 ${FIELD}`} />
        </label>
        <Choices legend="Kind of order" name="order-type" options={TYPES} value={form.type} onChange={(type) => onForm({ type })} />
        <p className="text-xs leading-relaxed text-zinc-400">{TYPES.find(({ value }) => value === form.type).note} Every order is for one trading day, in regular hours.</p>
        {form.type === 'limit' ? (
          <label className={LABEL}>
            Limit price for one share, in US dollars
            <input type="text" inputMode="decimal" autoComplete="off" {...field('limitPrice')} className={`mt-1 ${FIELD}`} />
          </label>
        ) : null}
        {accounts.length && !blocked ? (
          <>
            <button type="submit" aria-disabled={busy || sending} className={`w-full ${PRIMARY}`}>{busy ? 'Asking the broker…' : sending ? 'Please wait…' : 'Review order'}</button>
            <p className="text-xs leading-relaxed text-zinc-400">Nothing is sent before you have seen the whole order and confirmed it.</p>
          </>
        ) : null}
      </form>
      {blocked ? <p className="mt-3 text-sm text-amber-200">No orders from here: {blocked}</p> : null}
      <p role="alert" className={problem ? 'mt-3 text-sm text-red-300' : 'sr-only'}>{problem}</p>
    </Card>
  );
}
