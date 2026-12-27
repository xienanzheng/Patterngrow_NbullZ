import { useEffect, useRef, useState } from 'react';
import { useOneRequest } from '../../hooks/useOneRequest';
import { connectBroker, getBrokerPortal, startBrokerSignIn } from '../../services/api';
import { guidesFor } from '../../utils/brokerGuides';
import { buildDashboardUrl, loadProblem } from '../../utils/dashboardState';
import { BUTTON, FIELD, FOCUS, LINK, PRIMARY } from '../../utils/ui';
import Choices from './Choices';
import ConnectGuide, { Fold } from './ConnectGuide';

const KEYS_FROM = {
  alpaca: 'Create an account at alpaca.markets, open Paper Trading there and generate a pair of keys.',
  snaptrade: 'Create a Personal account at dashboard.snaptrade.com, switch on two-factor sign-in there, and create a key on the page API Key.',
};

const CHECK = 'flex items-start gap-3 py-2 text-sm text-zinc-200';

/** `inGuide` leaves out what the steps above it have said. */
function KeysForm({ broker, inGuide, accessToken, onConnected }) {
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
      {inGuide ? null : <p className="text-sm text-zinc-300">{KEYS_FROM[id]}</p>}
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

/** Asks for the address of a page at the broker and goes there. That page takes the place of this one. */
function GoButton({ getAddress, children }) {
  const [problem, setProblem] = useState('');
  const [busy, run] = useOneRequest();
  const go = () => run(async () => {
    setProblem('');
    try {
      const { url } = await getAddress();
      window.location.assign(url);
    } catch (err) {
      setProblem(loadProblem(err));
    }
  });
  return (
    <>
      <button type="button" aria-disabled={busy} onClick={go} className={PRIMARY}>{busy ? 'Opening…' : children}</button>
      <p role="alert" className="text-sm text-red-300">{problem}</p>
    </>
  );
}

function SignInForm({ broker: { id, name, beforeSignIn }, inGuide, accessToken }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-zinc-300">You sign in on the page of {name} and come back here. This site never sees your password there, and stores the access you give it, sealed, until you disconnect.</p>
      {inGuide ? <SecondTab /> : <p className="text-sm text-amber-200">{beforeSignIn}</p>}
      <GoButton getAddress={() => startBrokerSignIn(id, accessToken)}>Continue to {name}</GoButton>
    </div>
  );
}

const formOf = ({ kind }) => (kind === 'oauth' ? SignInForm : KeysForm);

/** With `opener` the new tab gets a copy of what this one remembers, and so it opens the same guide. */
function SecondTab() {
  return <p><a href={buildDashboardUrl({ tab: 'trading' })} target="_blank" rel="opener" className={`text-sm ${LINK}`}>Open this guide in a second tab</a></p>;
}

/** The end of the steps on this site: the form of the broker, or word that it is connected. */
function ConnectHere({ broker, isConnected, accessToken, onRefresh }) {
  const [times, setTimes] = useState(0); // how often it was connected here, known before the list of the server says so
  const status = useRef(null);
  useEffect(() => { if (times) status.current.focus(); }, [times]); // the form goes away, and the focus with it
  useEffect(() => { if (!isConnected) setTimes(0); }, [isConnected]); // disconnected

  const Form = formOf(broker);
  const connected = () => {
    setTimes(times + 1);
    onRefresh();
  };
  const form = <Form broker={broker} inGuide accessToken={accessToken} onConnected={connected} />;
  const isHere = isConnected || times > 0;
  return (
    <>
      <p ref={status} role="status" tabIndex={-1} className={isHere ? `text-sm font-medium text-zinc-100 ${FOCUS}` : 'sr-only'}>
        {isHere ? `${broker.name} is connected.` : ''}
      </p>
      {/* A new fold each time, so that the keys that were typed do not stay on the page. */}
      {isHere ? <Fold key={times} title="Connect it again">{form}</Fold> : form}
    </>
  );
}

function AddBrokerage({ isConnected, accessToken }) {
  return (
    <div className="space-y-3">
      <SecondTab />
      {isConnected ? <GoButton getAddress={() => getBrokerPortal('snaptrade', null, accessToken)}>Add a brokerage</GoButton>
        : <p className="text-sm text-zinc-300">The button Add a brokerage comes here when SnapTrade is connected, in the part above.</p>}
    </div>
  );
}

function Way({ label, title, gives, cost, who, reason, isClosed, children }) {
  return (
    <li className="flex min-w-0 flex-col rounded-md border border-zinc-800 p-4 text-sm leading-relaxed text-zinc-300">
      <p className="text-xs text-zinc-400">{label}</p>
      <h4 className="font-semibold text-zinc-100">{title}</h4>
      <p className="mt-2">{gives}</p>
      <dl className="mt-3 space-y-2">
        <div><dt className="text-xs text-zinc-400">What it costs</dt><dd>{cost}</dd></div>
        <div><dt className="text-xs text-zinc-400">Who it is for</dt><dd>{who}</dd></div>
      </dl>
      {reason ? <p className={`mt-3 ${isClosed ? 'text-amber-200' : 'text-zinc-100'}`}>{reason}</p> : null}
      {children}
    </li>
  );
}

const LABELS = { site: 'On this site', assistant: 'With your own AI assistant' };

/** Goes to the card with the links, further down the page. */
const showLinks = () => document.getElementById('own-app').querySelector('h2').focus();

/** The ways to connect one broker, side by side. A closed one says why, and has no button. */
function Ways({ broker, options, onOpen }) {
  return (
    <ul className="mt-4 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr))]">
      {options.map(({ guide, state, reason }) => (
        <Way
          key={guide.id}
          label={LABELS[guide.way]}
          title={guide.title}
          gives={guide.way === 'assistant' ? `${guide.gives} This site is not part of it and sees none of it.` : guide.gives}
          cost={guide.cost}
          who={guide.who}
          reason={reason}
          isClosed={state === 'closed'}
        >
          {state === 'closed' ? null : (
            <div className="mt-auto pt-3"><button type="button" aria-label={`Show the steps: ${guide.title}`} onClick={() => onOpen({ id: guide.id, answer: broker })} className={BUTTON}>Show the steps</button></div>
          )}
        </Way>
      ))}
      {broker === 'none' ? null : (
        <Way
          label="In your broker's own app"
          title="Order there yourself"
          gives="Opens a stock at your broker and copies the order as text. You place the order there, and this site sees nothing of it."
          cost="Nothing for the links. The usual fees of your broker apply."
          who="Everybody. If there is no link for your broker, copy the order as text."
        >
          <div className="mt-auto pt-3"><button type="button" onClick={showLinks} className={BUTTON}>Go to the links</button></div>
        </Way>
      )}
    </ul>
  );
}

/**
 * The way to a connected broker. First which broker it is, then the ways to connect it, then the guide of one way. `guide` is
 * the one that is open, as in useOpenGuide. `again` is the ID of a broker to sign in to again, or null: that needs no guide.
 */
export default function ConnectBroker({ setup, again, guide, onOpenGuide, onChoices, accessToken, onConnected, onRefresh, onClose }) {
  const [answer, setAnswer] = useState(guide?.answer ?? null);
  const brokerOf = (id) => setup.brokers.find((one) => one.id === id);
  const answers = guidesFor(setup);
  const waysOf = (id) => answers.find(({ broker }) => broker === id);
  const ways = waysOf(answer);
  // A guide from the history or from before a reload may be closed to this reader now.
  const open = waysOf(guide?.answer)?.options.find((option) => option.guide.id === guide.id && option.state !== 'closed');
  const signInAgain = open ? null : brokerOf(again);

  const heading = useRef(null);
  const view = open?.guide.id ?? again;
  // A guide that is open from the start was there before a reload or a sign-in: the page then begins at its top.
  const seen = useRef(guide ? view : undefined);
  // The button that was pressed goes away, and the focus with it. A guide is long, so its first line may be out of view.
  useEffect(() => {
    if (seen.current === view) return;
    seen.current = view;
    heading.current.focus({ preventScroll: true });
    heading.current.scrollIntoView({ block: 'nearest' });
  }, [view]);
  useEffect(() => {
    const card = heading.current.closest('section');
    return () => { if (document.activeElement === document.body) card.querySelector('h2').focus({ preventScroll: true }); };
  }, []);

  const title = open?.guide.title ?? (signInAgain ? `Connect ${signInAgain.name}` : 'Connect a broker');
  const AgainForm = signInAgain && formOf(signInAgain);
  const isConnected = open?.state === 'connected';
  return (
    <div className="mt-4 border-t border-zinc-800 pt-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 ref={heading} tabIndex={-1} className={`scroll-mt-28 text-sm font-semibold text-zinc-100 ${FOCUS}`}>{title}</h3>
        <div className="flex gap-2">
          {open || signInAgain ? <button type="button" onClick={onChoices} className={BUTTON}>All choices</button> : null}
          {open ? null : <button type="button" onClick={onClose} className={BUTTON}>Close</button>}
        </div>
      </div>
      {open ? (
        <ConnectGuide
          key={open.guide.id}
          guide={open.guide}
          ends={{
            connect: <ConnectHere broker={brokerOf(open.guide.broker)} isConnected={isConnected} accessToken={accessToken} onRefresh={onRefresh} />,
            brokerage: <AddBrokerage isConnected={isConnected} accessToken={accessToken} />,
          }}
        />
      ) : null}
      {signInAgain ? <AgainForm key={signInAgain.id} broker={signInAgain} accessToken={accessToken} onConnected={onConnected} /> : null}
      {open || signInAgain ? null : (
        <>
          <Choices
            legend="Which broker do you use?"
            name="broker"
            options={answers.map(({ broker, name }) => ({ value: broker, label: name }))}
            value={ways?.broker}
            onChange={setAnswer}
            columns="grid-cols-2 sm:grid-cols-3"
          />
          {ways ? <Ways broker={ways.broker} options={ways.options} onOpen={onOpenGuide} /> : null}
        </>
      )}
    </div>
  );
}
