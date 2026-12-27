import { useEffect, useRef, useState } from 'react';
import { useOneRequest } from '../../hooks/useOneRequest';
import { connectBroker, startBrokerSignIn } from '../../services/api';
import { loadProblem } from '../../utils/dashboardState';
import { BUTTON, FIELD, FOCUS, LINK, PRIMARY } from '../../utils/ui';

/** What each connection gives. SnapTrade names brokers, because readers look for theirs. */
const GIVES = {
  alpaca: ({ paperOnly }) => (paperOnly
    ? 'A free practice account with practice money, to try orders without risk.'
    : 'A free practice account with practice money, or a real account, with keys you make at Alpaca.'),
  snaptrade: () => 'For Robinhood, moomoo (US and Canada), Webull, Charles Schwab, Fidelity and others: shows what you hold there, and sends orders where SnapTrade allows it.',
  moomoo: () => 'Straight to moomoo, also for accounts outside the US and Canada: shows the US stocks you hold and sends orders.',
  ibkr: () => 'Shows what you hold at Interactive Brokers. An order becomes a draft there, which you check and submit yourself.',
};

const KEYS_FROM = {
  alpaca: 'Create an account at alpaca.markets, open Paper Trading there and generate a pair of keys.',
  snaptrade: 'Create a Personal account at dashboard.snaptrade.com, switch on two-factor sign-in there, and create a key on the page API Key.',
};

const CHECK = 'flex items-start gap-3 py-2 text-sm text-zinc-200';

function KeysForm({ broker, accessToken, onConnected }) {
  const { id, name, fields, terms, paperOnly } = broker;
  const [typed, setTyped] = useState({});
  const [agreed, setAgreed] = useState(false);
  const [problem, setProblem] = useState('');
  const [busy, run] = useOneRequest();
  const keys = fields.map(({ label }) => label).join(' and ');

  const submit = (event) => {
    event.preventDefault();
    run(async () => {
      setProblem('');
      try {
        await connectBroker(id, { credentials: typed, agreed }, accessToken);
        onConnected(`${name} is connected.`);
      } catch (err) {
        setProblem(loadProblem(err));
      }
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <p className="text-sm text-zinc-300">{KEYS_FROM[id]}</p>
      {terms ? (
        <div>
          <label className={CHECK}>
            <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} className={`mt-0.5 h-5 w-5 shrink-0 accent-amber-400 ${FOCUS}`} />
            <span>This site stores my {keys}, sealed, until I disconnect. It uses them to show my accounts and to send the orders I confirm. {terms.text}</span>
          </label>
          <a href={terms.url} target="_blank" rel="noopener noreferrer" className={`text-sm ${LINK}`}>Read the terms</a>
        </div>
      ) : <p className="text-sm text-zinc-300">This site stores your {keys}, sealed, until you disconnect. It uses them to show your account and to send the orders you confirm.</p>}
      {/* Nothing can be typed before the box is ticked. */}
      <fieldset disabled={Boolean(terms) && !agreed} className="space-y-3 disabled:opacity-50">
        <legend className="sr-only">Keys for {name}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.map((field) => (
            <label key={field.name} className="block text-xs text-zinc-400">
              {field.label}
              <input
                type={field.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck="false"
                required
                value={typed[field.name] ?? ''}
                onChange={(event) => setTyped({ ...typed, [field.name]: event.target.value })}
                className={`mt-1 ${FIELD}`}
              />
            </label>
          ))}
        </div>
        {id === 'alpaca' ? (
          <p className="text-sm text-zinc-300">
            {paperOnly ? 'Use the keys of a paper account. Keys of a real account are not accepted here.' : 'This site finds out by itself whether the keys are for practice money or real money, and shows it with the account.'}
          </p>
        ) : null}
        <button type="submit" aria-disabled={busy} className={PRIMARY}>{busy ? 'Connecting…' : terms ? 'Agree and Continue' : 'Connect'}</button>
      </fieldset>
      <p role="alert" className="text-sm text-red-300">{problem}</p>
    </form>
  );
}

function SignInForm({ broker: { id, name, beforeSignIn }, accessToken }) {
  const [problem, setProblem] = useState('');
  const [busy, run] = useOneRequest();
  const start = () => run(async () => {
    setProblem('');
    try {
      const { url } = await startBrokerSignIn(id, accessToken);
      window.location.assign(url);
    } catch (err) {
      setProblem(loadProblem(err));
    }
  });
  return (
    <div className="space-y-3">
      <p className="text-sm text-zinc-300">You sign in on the page of {name} and come back here. This site never sees your password there, and stores the access you give it, sealed, until you disconnect.</p>
      <p className="text-sm text-amber-200">{beforeSignIn}</p>
      <button type="button" aria-disabled={busy} onClick={start} className={PRIMARY}>{busy ? 'Opening…' : `Continue to ${name}`}</button>
      <p role="alert" className="text-sm text-red-300">{problem}</p>
    </div>
  );
}

/** The ways to connect that the server lists, and the form of the chosen one. `first` is the ID of one to start with, or null. */
export default function ConnectBroker({ brokers, connections, first, accessToken, onConnected, onClose }) {
  const [chosen, setChosen] = useState(first);
  const heading = useRef(null);
  // The button that was pressed goes away, and the focus with it.
  useEffect(() => { heading.current.focus({ preventScroll: true }); }, [chosen]);
  useEffect(() => {
    const card = heading.current.closest('section');
    return () => { if (document.activeElement === document.body) card.querySelector('h2').focus({ preventScroll: true }); };
  }, []);

  const broker = brokers.find(({ id }) => id === chosen);
  const Form = broker?.kind === 'oauth' ? SignInForm : KeysForm;
  return (
    <div className="mt-4 border-t border-zinc-800 pt-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 ref={heading} tabIndex={-1} className={`text-sm font-semibold text-zinc-100 ${FOCUS}`}>{broker ? `Connect ${broker.name}` : 'Which one do you use?'}</h3>
        <div className="flex gap-2">
          {broker ? <button type="button" onClick={() => setChosen(null)} className={BUTTON}>All choices</button> : null}
          <button type="button" onClick={onClose} className={BUTTON}>Close</button>
        </div>
      </div>
      {broker ? <Form key={broker.id} broker={broker} accessToken={accessToken} onConnected={onConnected} /> : (
        <ul className="divide-y divide-zinc-800">
          {brokers.map((one) => (
            <li key={one.id} className="flex flex-col items-start gap-2 py-3 first:pt-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-100">{one.name}</p>
                <p className="mt-0.5 text-sm leading-relaxed text-zinc-300">{GIVES[one.id]?.(one)}</p>
                {connections.some((connection) => connection.broker === one.id) ? <p className="mt-0.5 text-xs text-zinc-400">Connected already. Connecting again replaces it.</p> : null}
              </div>
              <button type="button" aria-label={`Choose ${one.name}`} onClick={() => setChosen(one.id)} className={`shrink-0 ${BUTTON}`}>Choose</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
