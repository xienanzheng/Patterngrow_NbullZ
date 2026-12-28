import { useCallback, useEffect, useRef, useState } from 'react';
import { Card } from './Card';
import AccountDetails from './trading/AccountDetails';
import BrokerAccounts from './trading/BrokerAccounts';
import BrokerLinks from './trading/BrokerLinks';
import ConfirmOrder from './trading/ConfirmOrder';
import OrderForm from './trading/OrderForm';
import { EarlierOrders, OrderOutcome } from './trading/OrderOutcome';
import { useAccountData } from '../hooks/useAccountData';
import { useOneRequest } from '../hooks/useOneRequest';
import { answerOrder, confirmOrder, declineQuestion, getBrokerAccounts, getBrokerConnections, getOrder, getSiteOrders } from '../services/api';
import {
  accountLabel, chooseAccount, declineOrder, earlierOrders, EMPTY_FORM, followOrder, formAfter, latestOf, missingOrders, sendOrder, unfinishedOrder,
} from '../utils/trading';

const FILL_WAIT_MS = 2000; // a practice order is usually filled by then

/**
 * The Trading page. An order goes out in three steps: the reader types it, the server asks the broker what it would be,
 * and the reader confirms that. `shown` is false while another tab is open, and `signIn` is what the sign-in page of a
 * broker led to, or null.
 */
export default function BrokerPanel({ accessToken, defaultSymbol, signIn, shown }) {
  const { data: setup, error: setupError, reload: loadSetup } = useAccountData(getBrokerConnections, accessToken);
  const { data: found, error: accountsError, reload: loadAccounts } = useAccountData(getBrokerAccounts, accessToken);
  const { data: site, error: siteError, reload: loadSiteOrders } = useAccountData(getSiteOrders, accessToken);
  const [refreshCount, setRefreshCount] = useState(0);
  const [typed, setTyped] = useState(EMPTY_FORM);
  const [choice, setChoice] = useState(null); // the account that the reader chose, or null
  const [preview, setPreview] = useState(null); // the order that waits for a yes, with the time at which it arrived
  const [outcome, setOutcome] = useState(null); // the order that was confirmed last
  const [declined, setDeclined] = useState([]); // the outcomes of questions that got a no here
  const [sending, run] = useOneRequest(); // one order at a time, so that no second press sends anything

  const form = { ...typed, symbol: typed.symbol ?? defaultSymbol };
  const account = chooseAccount(found, choice);

  const refresh = useCallback(() => {
    setRefreshCount((count) => count + 1);
    return Promise.all([loadSetup(), loadAccounts(), loadSiteOrders()]);
  }, [loadSetup, loadAccounts, loadSiteOrders]);

  // This page stays in place while another tab is open, so that an order on its way is not lost from view.
  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current) refresh();
    wasShown.current = shown;
  }, [shown, refresh]);

  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  /** Shows how an order ended, and loads everything again when it may be filled. */
  const finish = useCallback((ended) => {
    setOutcome(ended);
    clearTimeout(timer.current);
    timer.current = setTimeout(refresh, FILL_WAIT_MS);
  }, [refresh]);

  /** Shows an order as on its way until `getOutcome` gives how it ended. */
  const follow = useCallback(async (order, getOutcome) => {
    setOutcome({ ...order, status: 'sending', message: null });
    const ended = await getOutcome(order, async () => (await getOrder(order.id, accessToken)).order);
    finish(ended);
    return ended;
  }, [accessToken, finish]);

  // After the page was loaded again this is what is still open. Later on it can be the last order, when another tab has
  // confirmed it since.
  const last = latestOf(outcome, site?.orders);
  const unfinished = last ?? unfinishedOrder(site?.orders);
  useEffect(() => {
    if (sending || !unfinished || unfinished === outcome) return;
    if (unfinished.status === 'sending') run(() => follow(unfinished, followOrder));
    else if (!outcome) setOutcome(unfinished);
  }, [sending, unfinished, outcome, follow, run]);

  if (!accessToken) return <Card title="Trading"><p className="text-sm text-zinc-300">Sign in to connect a broker.</p></Card>;

  const accountOf = (order) => found?.accounts.find(({ broker, id }) => broker === order.broker && id === order.accountId);
  const brokerOf = (order) => accountOf(order)?.institution ?? setup?.brokers.find(({ id }) => id === order.broker)?.name ?? 'Your broker';
  const earlier = earlierOrders(site?.orders, last, declined);

  const confirm = () => run(async () => {
    setPreview(null);
    setTyped(EMPTY_FORM); // the same order again has to be typed again
    const ended = await follow(preview, (order, ask) => sendOrder(order, async () => (await confirmOrder(order.id, accessToken)).order, ask));
    setTyped((now) => formAfter(ended.status, typed, now));
  });
  const answer = () => run(() => follow(last, (order, ask) => sendOrder(order, async () => (await answerOrder(order, accessToken)).order, ask)));
  const decline = () => run(async () => {
    const order = await declineOrder(
      last, async () => (await declineQuestion(last, accessToken)).order, async () => (await getOrder(last.id, accessToken)).order,
    );
    if (order.status === 'sending') {
      await follow(order, followOrder);
      return;
    }
    if (['refused', 'declined'].includes(order.status)) setDeclined((before) => [order, ...before]); // it can also have another question
    finish(order);
  });
  const missing = missingOrders(setup, siteError);

  return (
    <div className="space-y-4">
      <BrokerAccounts
        setup={setup}
        setupError={setupError}
        found={found}
        accountsError={accountsError}
        signIn={signIn}
        accessToken={accessToken}
        onRefresh={refresh}
      />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start">
        <div className="space-y-4 lg:col-start-2 lg:row-start-1">
          {missing ? <p role="alert" className="text-sm text-amber-200">{missing}</p> : null}
          <OrderForm
            form={form}
            onForm={(change) => setTyped({ ...form, ...change })}
            found={found}
            account={account}
            onAccount={setChoice}
            liveOrders={setup?.liveOrders}
            sending={sending}
            accessToken={accessToken}
            onReview={(order) => setPreview({ ...order, arrivedAt: Date.now() })}
            onSignInLost={refresh}
          />
          <div role="status">
            {last ? (
              <OrderOutcome
                order={last}
                broker={brokerOf(last)}
                busy={sending}
                onAnswer={answer}
                onDecline={decline}
              />
            ) : null}
          </div>
        </div>
        <div className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-1">
          {account ? <AccountDetails key={`${account.broker} ${account.id}`} account={account} refresh={refreshCount} accessToken={accessToken} onChanged={refresh} />
            : <Card title="Holdings and orders"><p className="text-sm text-zinc-300">{found?.accounts.length ? 'Choose an account in the order form to see what it holds.' : 'They are shown here when an account is connected.'}</p></Card>}
          {earlier.length ? <EarlierOrders orders={earlier} brokerOf={brokerOf} /> : null}
        </div>
      </div>
      <BrokerLinks form={form} />
      <ConfirmOrder
        order={shown ? preview : null} // an open dialog in a hidden tab would block the whole page
        accountName={preview && accountOf(preview) ? accountLabel(accountOf(preview)) : preview?.accountName}
        sending={sending}
        onCancel={() => setPreview(null)}
        onConfirm={confirm}
      />
    </div>
  );
}
