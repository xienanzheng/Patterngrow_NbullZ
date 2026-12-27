import { useState } from 'react';
import { Card } from '../Card';
import { useOneRequest } from '../../hooks/useOneRequest';
import { previewOrder } from '../../services/api';
import { loadProblem } from '../../utils/dashboardState';
import { accountLabel, moneyWords, readOrder, whyBlocked } from '../../utils/trading';
import { FIELD, FOCUS, PRIMARY } from '../../utils/ui';

const LABEL = 'block text-xs text-zinc-400';
const keyOf = ({ broker, id }) => `${broker} ${id}`;

/** Two or more answers of which one is chosen. */
function Choices({ legend, name, options, value, onChange }) {
  return (
    <fieldset>
      <legend className="mb-1 text-xs text-zinc-400">{legend}</legend>
      <div className="grid grid-cols-2 gap-3">
        {options.map((option) => (
          <label key={option.value} className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm sm:min-h-9 ${value === option.value ? 'border-amber-400 text-zinc-50' : 'border-zinc-700 text-zinc-200'}`}>
            <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className={`h-4 w-4 accent-amber-400 ${FOCUS}`} />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const SIDES = [{ value: 'buy', label: 'Buy' }, { value: 'sell', label: 'Sell' }];
const TYPES = [
  { value: 'limit', label: 'Limit', note: 'You set the worst price you accept. If the market does not reach it today, nothing is traded.' },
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
          <label className={LABEL}>
            Account
            <select
              value={account ? keyOf(account) : ''}
              onChange={(event) => onAccount(accounts.find((one) => keyOf(one) === event.target.value))}
              className={`mt-1 ${FIELD}`}
            >
              {account ? null : <option value="">Choose an account</option>}
              {accounts.map((one) => <option key={keyOf(one)} value={keyOf(one)}>{moneyWords(one.isPaper)}: {accountLabel(one)}</option>)}
            </select>
          </label>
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
        <p className="text-xs leading-relaxed text-zinc-400">{TYPES.find(({ value }) => value === form.type).note} Every order is for today only, in regular hours.</p>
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
