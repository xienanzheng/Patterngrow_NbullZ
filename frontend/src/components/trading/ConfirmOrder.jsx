import { useEffect, useId, useRef, useState } from 'react';
import { Figure } from '../Card';
import { formatNumber, formatPrice } from '../../utils/format';
import { moneyWords, orderWords, sideWords, timeLeft } from '../../utils/trading';
import { BUTTON, FOCUS, PRIMARY } from '../../utils/ui';

const dollars = (value) => formatPrice(value, 'USD');

/** What the value is made of. The server works it out, because it also counts it against the limits. */
function valueNote({ side, type }) {
  if (type === 'market') return 'At the last price. The real amount can differ.';
  return side === 'buy' ? 'The most the shares can cost.' : 'With the higher of your limit and the last price.';
}

/** Everything about the order as the server gave it, and the one button that sends it. */
function Review({ order, accountName, titleId, cancelRef, onCancel, onConfirm }) {
  const { isPaper, instrument, side, quantity, type, limitPrice, price, value, fees, warnings, expiresAt } = order;
  const [checked, setChecked] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = timeLeft(expiresAt, now);
  const canSend = left !== null && (isPaper === true || checked);

  return (
    <>
      {/* The browser scrolls to the focus, so Cancel is up here: a dialog longer than the screen has to open at its first line. */}
      <div className="sticky -top-5 -mx-5 -mt-5 flex items-start justify-between gap-3 bg-zinc-900 px-5 pb-2 pt-5">
        <h2 id={titleId} className="text-base font-semibold">
          <span className={`mb-1 block text-lg ${isPaper === true ? 'text-zinc-300' : 'text-amber-300'}`}>{moneyWords(isPaper)}</span>
          Is this the order you want?
        </h2>
        <button ref={cancelRef} type="button" onClick={onCancel} className={BUTTON}>Cancel</button>
      </div>
      <dl className="mt-1 grid grid-cols-2 gap-3">
        <Figure label="Buy or sell" value={sideWords(side)} />
        <Figure label="Shares" value={formatNumber(quantity, 9)} />
        <div className="col-span-2">
          <Figure label="Stock or fund" value={order.symbol} note={[instrument.name, instrument.exchange].filter(Boolean).join(', ') || 'The broker gave no name for it.'} />
        </div>
        <Figure label="Kind of order" value={type === 'limit' ? `Limit, ${dollars(limitPrice)}` : 'Market'} note="For today only" />
        <Figure label="Last price" value={dollars(price)} />
        <Figure label="Value" value={dollars(value)} note={valueNote(order)} />
        <Figure label="Fees" value={fees == null ? 'Not available' : dollars(fees)} />
        <div className="col-span-2"><Figure label="Account" value={accountName} /></div>
      </dl>
      {order.broker === 'ibkr' ? <p className="mt-3 text-sm text-zinc-200">This saves a draft at Interactive Brokers. Nothing is ordered until you submit it there.</p> : null}
      {warnings.length ? (
        <ul className="mt-3 space-y-1 text-sm text-amber-200">
          {warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      ) : null}
      {left ? <p className="mt-3 text-sm text-zinc-300">Time left to confirm: <span role="timer">{left}</span></p>
        : <p role="alert" className="mt-3 text-sm text-amber-200">The time to confirm is over, and nothing was sent. Cancel, then review the order again.</p>}
      {isPaper === true ? null : (
        <label className="mt-1 flex min-h-10 items-center gap-3 text-sm text-zinc-100">
          <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} className={`h-5 w-5 shrink-0 accent-amber-400 ${FOCUS}`} />
          I have checked this order
        </label>
      )}
      <div className="mt-4 flex justify-end">
        <button type="button" aria-disabled={!canSend} onClick={() => { if (canSend) onConfirm(); }} className={PRIMARY}>{orderWords(order)}</button>
      </div>
    </>
  );
}

/** Asks before an order is sent. `order` is the preview from the server; null keeps the dialog closed. */
export default function ConfirmOrder({ order, accountName, onCancel, onConfirm }) {
  const dialog = useRef(null);
  const cancel = useRef(null);
  const id = useId();
  useEffect(() => {
    if (!order) {
      dialog.current.close();
      return;
    }
    dialog.current.showModal();
    cancel.current.focus(); // so that Enter or Space, pressed without looking, sends nothing
  }, [order]);
  return (
    <dialog ref={dialog} aria-labelledby={id} onClose={onCancel} className="m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-zinc-700 bg-zinc-900 p-5 text-zinc-100 backdrop:bg-black/70">
      {order ? <Review key={order.id} order={order} accountName={accountName} titleId={id} cancelRef={cancel} onCancel={onCancel} onConfirm={onConfirm} /> : null}
    </dialog>
  );
}
