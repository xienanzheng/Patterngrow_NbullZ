import { useState } from 'react';
import { Card, Figure, RetryButton } from '../Card';
import RemoveButton from '../RemoveButton';
import ConnectBroker from './ConnectBroker';
import { useOneRequest } from '../../hooks/useOneRequest';
import { useOpenGuide } from '../../hooks/useOpenGuide';
import { disconnectBroker } from '../../services/api';
import { whyNoSignIn } from '../../utils/brokerGuides';
import { goToSnapTrade } from '../../utils/brokerPages';
import { loadProblem } from '../../utils/dashboardState';
import { formatMoment, formatPrice } from '../../utils/format';
import { accountLabel, moneyWords, signInText } from '../../utils/trading';
import { BUTTON, FOCUS, LINK, PRIMARY } from '../../utils/ui';

const OPEN_ORDERS_STAY = 'Orders that are still open stay at the broker. Cancel them in its app.';
const amount = (value, currency) => (value == null ? 'Not available' : formatPrice(value, currency));

function Account({ account, onRepair }) {
  const { currency, totalValue, cash, note, isPaper, canTrade, reason, reconnect } = account;
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="text-sm text-zinc-100">{accountLabel(account)}</p>
        <p className={`text-xs font-medium ${isPaper ? 'text-zinc-300' : 'text-amber-200'}`}>{moneyWords(isPaper)}</p>
      </div>
      {note ? <p className="mt-2 text-sm text-zinc-300">{note}</p> : null}
      {note && totalValue == null && cash == null ? null : (
        <dl className="mt-2 grid grid-cols-2 gap-3">
          <Figure label="Value" value={amount(totalValue, currency)} />
          <Figure label="Cash" value={amount(cash, currency)} />
        </dl>
      )}
      {canTrade ? null : <p className="mt-2 text-sm text-amber-200">No orders from here: {reason}</p>}
      {reconnect ? <button type="button" aria-label={`Sign in again: ${accountLabel(account)}`} onClick={() => onRepair(reconnect)} className={`mt-2 ${BUTTON}`}>Sign in again</button> : null}
    </li>
  );
}

/** One connection with its accounts. `noSignIn` says why the reader cannot sign in to it again, or is null. */
function Connection({ connection, name, found, noSignIn, onSignIn, onPortal, onDisconnect }) {
  const { broker: id, needsSignIn, signInEnds } = connection;
  const problems = found?.problems.filter((one) => one.broker === id) ?? [];
  const accounts = found?.accounts.filter((one) => one.broker === id) ?? [];
  const signInAgain = needsSignIn || problems.some(({ code }) => code === 'SIGN_IN_AGAIN');
  const hasPortal = id === 'snaptrade' && !signInAgain;
  return (
    <li className="py-3 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-zinc-100">{name}</h3>
        <div className="flex flex-wrap items-center gap-2">
          {signInAgain && !noSignIn ? <button type="button" aria-label={`Sign in again: ${name}`} onClick={onSignIn} className={BUTTON}>Sign in again</button> : null}
          {hasPortal ? <button type="button" onClick={() => onPortal(null)} className={BUTTON}>Add a brokerage</button> : null}
          <RemoveButton name={name} action="Disconnect" onRemove={onDisconnect} />
        </div>
      </div>
      {signInEnds && !signInAgain ? <p className="text-xs text-zinc-400">This sign-in ends on {formatMoment(signInEnds)}. Then sign in again.</p> : null}
      {problems.map(({ message }) => <p key={message} className="mt-1 text-sm text-amber-200">{message}</p>)}
      {signInAgain && !problems.length ? <p className="mt-1 text-sm text-amber-200">The saved sign-in no longer works.</p> : null}
      {signInAgain && noSignIn ? <p className="mt-1 text-sm text-zinc-300">{noSignIn}</p> : null}
      {found ? null : <p className="mt-1 text-sm text-zinc-400">Loading the accounts…</p>}
      {accounts.length ? (
        <ul className="divide-y divide-zinc-800">
          {accounts.map((account) => <Account key={account.id} account={account} onRepair={onPortal} />)}
        </ul>
      ) : null}
      {found && !accounts.length && !problems.length && !signInAgain ? (
        <p className="mt-1 text-sm text-zinc-300">{hasPortal ? 'No brokerage is connected at SnapTrade yet. Press Add a brokerage.' : 'No account was found here that this site can show.'}</p>
      ) : null}
    </li>
  );
}

/** For a reader who is not listed. The owner of the site may be one, so it says where the list is. */
function PracticeOnly({ userId }) {
  const [message, setMessage] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(userId);
      setMessage('Copied.');
    } catch {
      setMessage('This browser does not let the page copy. Select the ID and copy it yourself.');
    }
  };
  return (
    <div className="mt-4 border-t border-zinc-800 pt-3 text-sm text-zinc-300">
      <p>Connecting a real account on this site is open only to accounts its owner has listed.</p>
      <details>
        <summary className={`inline-block cursor-pointer py-3 text-zinc-200 ${FOCUS}`}>Is this your site?</summary>
        <p>Real accounts are switched on in the settings of the server. Add your user ID to BROKER_OWNER_IDS there, then start or deploy the server again.</p>
        <p className="mt-2 break-all font-mono text-zinc-100">{userId}</p>
        <button type="button" onClick={copy} className={`mt-2 ${BUTTON}`}>Copy my user ID</button>
        <p role="status" className="mt-1">{message}</p>
      </details>
    </div>
  );
}

function RealOrders({ liveOrders, limits: { perOrder, perDay, spent } }) {
  const dollars = (value) => formatPrice(value, 'USD');
  return (
    <p className="mt-4 border-t border-zinc-800 pt-3 text-sm text-zinc-300">
      {liveOrders
        ? `Orders with real money: this site sends at most ${dollars(perOrder)} in one order and ${dollars(perDay)} in 24 hours.${spent == null ? '' : ` In the last 24 hours it was ${dollars(spent)}.`}`
        : 'Orders with real money are switched off on this site. LIVE_ORDERS in the settings of the server switches them on.'}
    </p>
  );
}

function Brokers({ setup, setupError, found, accountsError, signIn, accessToken, onRefresh }) {
  const [guide, openGuide, closeGuide] = useOpenGuide();
  const [connecting, setConnecting] = useState(() => (guide ? { again: null } : null)); // null, or { again: the ID of a broker to sign in to again, or null }
  const [message, setMessage] = useState(() => (signIn ? { text: signInText(signIn, setup) } : null)); // { text, url }
  const [refreshing, runRefresh] = useOneRequest(); // apart from the others: a slow broker must not hold up a disconnect
  const [, run] = useOneRequest();
  const { ready, realAccounts, brokers, connections } = setup;
  const brokerOf = (id) => brokers.find((one) => one.id === id);
  const nameOf = ({ broker, label }) => brokerOf(broker)?.name ?? label ?? broker;

  const refresh = () => runRefresh(async () => {
    setMessage(null);
    await onRefresh();
  });

  const openPortal = (reconnect) => run(async () => {
    setMessage(null);
    try {
      await goToSnapTrade(reconnect, accessToken);
    } catch (err) {
      setMessage({ text: loadProblem(err) });
    }
  });

  const disconnect = (connection) => run(async () => {
    try {
      await disconnectBroker(connection.broker, accessToken);
      const after = brokerOf(connection.broker)?.afterDisconnect;
      setMessage({ text: [`${nameOf(connection)} is disconnected.`, OPEN_ORDERS_STAY, after?.text].filter(Boolean).join(' '), url: after?.url });
      if (connecting?.again === connection.broker) setConnecting(null);
    } catch (err) {
      setMessage({ text: `${nameOf(connection)} may still be connected. ${loadProblem(err)}` });
    }
    onRefresh();
  });

  /** Leaves the guide for what `next` says, as in `connecting`. */
  const leaveGuide = (next) => {
    closeGuide();
    setConnecting(next);
  };

  const connected = (text) => {
    setConnecting(null);
    setMessage({ text });
    onRefresh();
  };

  const notLoaded = accountsError && { accounts: [], problems: connections.map(({ broker }) => ({ broker, message: 'The accounts could not be loaded.' })) };
  return (
    <Card title="Your brokers" aside={connections.length ? <button type="button" aria-disabled={refreshing} onClick={refresh} className={BUTTON}>{refreshing ? 'Refreshing…' : 'Refresh'}</button> : null}>
      <p role="status" className={message ? 'mb-3 text-sm text-zinc-100' : 'sr-only'}>
        {message?.text}
        {message?.url ? <> <a href={message.url} target="_blank" rel="noopener noreferrer" className={LINK}>Open that page</a></> : null}
      </p>
      {setupError || (accountsError && connections.length) ? (
        <p role="alert" className="mb-3 text-sm text-amber-200">Not everything here could be refreshed. {setupError ?? accountsError}</p>
      ) : null}
      {connections.length ? (
        <ul className="divide-y divide-zinc-800">
          {connections.map((connection) => (
            <Connection
              key={connection.broker}
              connection={connection}
              name={nameOf(connection)}
              found={found ?? notLoaded}
              noSignIn={whyNoSignIn(connection.broker, setup)}
              onSignIn={() => leaveGuide({ again: connection.broker })}
              onPortal={openPortal}
              onDisconnect={() => disconnect(connection)}
            />
          ))}
        </ul>
      ) : <p className="text-sm text-zinc-300">No broker is connected yet. A practice account is a good start: you order as with a real one, with practice money.</p>}

      {connecting || guide ? (
        <ConnectBroker
          setup={setup}
          again={connecting?.again ?? null}
          guide={guide}
          onOpenGuide={openGuide}
          onChoices={() => leaveGuide({ again: null })}
          accessToken={accessToken}
          onConnected={connected}
          onRefresh={onRefresh}
          onClose={() => leaveGuide(null)}
        />
      ) : (
        <button type="button" onClick={() => setConnecting({ again: null })} className={`mt-3 ${connections.length ? BUTTON : PRIMARY}`}>Connect a broker</button>
      )}
      {ready ? null : <p className="mt-3 text-sm text-amber-200">Connecting a broker is not set up on this site yet.</p>}

      {realAccounts ? <RealOrders {...setup} /> : <PracticeOnly userId={setup.userId} />}
    </Card>
  );
}

/**
 * Every connected broker with its accounts, and the way to connect another. `setup` and `found` are the answers with the
 * connections and with the accounts, null until they have arrived. `signIn` is what the sign-in page of a broker led to.
 */
export default function BrokerAccounts({ setup, setupError, onRefresh, ...props }) {
  if (setup) return <Brokers setup={setup} setupError={setupError} onRefresh={onRefresh} {...props} />;
  return (
    <Card title="Your brokers">
      {setupError ? (
        <>
          <p role="alert" className="text-sm text-zinc-300">Your brokers could not be loaded. {setupError}</p>
          <RetryButton onRetry={onRefresh} />
        </>
      ) : <p role="status" className="min-h-20 text-sm text-zinc-400">Loading…</p>}
    </Card>
  );
}
