import { Card } from '../Card';
import { formatMoment } from '../../utils/format';
import { moneyWords, orderWords, outcomeOf } from '../../utils/trading';
import { BUTTON, LINK } from '../../utils/ui';

function OrderLink({ order, broker }) {
  return <a href={order.url} target="_blank" rel="noopener noreferrer" aria-label={`Open this order at ${broker}: ${orderWords(order)}`} className={LINK}>Open this order at {broker}</a>;
}

/** What happened to the order that was just confirmed. Only a question of the broker has buttons: nothing here sends an order again. */
export function OrderOutcome({ order, broker, busy, onAnswer, onDecline }) {
  const { title, lines } = outcomeOf(order, broker);
  // The buttons go away when one is pressed, and the focus with them.
  const press = (action) => (event) => {
    event.currentTarget.closest('section').querySelector('h2').focus({ preventScroll: true });
    action();
  };
  return (
    <Card title={title}>
      <div className="space-y-2 text-sm text-zinc-200">
        {lines.map((line) => <p key={line}>{line}</p>)}
        {order.url ? <p><OrderLink order={order} broker={broker} /></p> : null}
      </div>
      {order.status === 'question' ? (
        <div className="mt-3 flex flex-wrap gap-3">
          <button type="button" aria-disabled={busy} onClick={press(onDecline)} className={BUTTON}>Do not send</button>
          <button type="button" aria-disabled={busy} onClick={press(onAnswer)} className={BUTTON}>Send anyway</button>
        </div>
      ) : null}
    </Card>
  );
}

const SHOWN = 10;
const NOT_FINISHED = ['waiting', 'drafted', 'question']; // the last line of their outcome says what is left to do, or that nothing was sent

/** The orders that were confirmed on this site before, with those that never reached a broker or are not known. */
export function EarlierOrders({ orders, brokerOf }) {
  return (
    <Card title="Confirmed on this site">
      <ul className="divide-y divide-zinc-800">
        {orders.slice(0, SHOWN).map((order) => {
          const { title, lines } = outcomeOf(order, brokerOf(order));
          const isOpen = NOT_FINISHED.includes(order.status);
          return (
            <li key={order.id} className="py-2 text-sm">
              <p className="text-zinc-100">{title}</p>
              {order.message ? <p className="mt-0.5 text-zinc-300">{order.message}</p> : null}
              {isOpen ? <p className="mt-0.5 text-zinc-300">{lines.at(-1)}</p> : null}
              {order.url && isOpen ? <p className="py-2"><OrderLink order={order} broker={brokerOf(order)} /></p> : null}
              <p className="mt-0.5 text-xs text-zinc-400">{formatMoment(order.confirmedAt)}, {brokerOf(order)}, {moneyWords(order.isPaper)}</p>
            </li>
          );
        })}
      </ul>
      {orders.length > SHOWN ? <p className="mt-2 text-xs text-zinc-400">These are the last {SHOWN}.</p> : null}
    </Card>
  );
}
