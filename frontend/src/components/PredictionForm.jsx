import { useState } from 'react';
import SymbolSearch from './SymbolSearch';
import ToggleButton from './ToggleButton';
import { HORIZON_WORDS } from '../utils/home';
import { FIELD, PRIMARY } from '../utils/ui';

const LABEL = 'text-xs text-zinc-400';
const HORIZONS = Object.entries(HORIZON_WORDS).map(([days, words]) => [Number(days), words]);

/** One choice of a few, as buttons. `options` are pairs of a value and its words. */
function Choices({ label, options, value, onChange }) {
  return (
    <div role="group" aria-label={label}>
      <p aria-hidden="true" className={LABEL}>{label}</p>
      <div className="mt-1 inline-flex gap-0.5 rounded-md border border-zinc-700">
        {options.map(([option, words]) => (
          <ToggleButton key={option} pressed={value === option} onClick={() => onChange(option)}>{words}</ToggleButton>
        ))}
      </div>
    </div>
  );
}

export const HorizonChoices = (props) => <Choices options={HORIZONS} {...props} />;

/**
 * Calls a stock up or down. Without a `symbol` the reader chooses the stock here. `horizonDays` is the reader's usual
 * one, where the form starts, and `predictions` what usePredictions gives.
 */
export default function PredictionForm({ symbol, horizonDays, predictions }) {
  const [picked, setPicked] = useState(null); // { symbol, name }
  const [direction, setDirection] = useState(null);
  const [ownHorizon, setOwnHorizon] = useState(null); // null follows `horizonDays`
  const [note, setNote] = useState('');
  const [asked, setAsked] = useState(false); // Save was pressed while something was missing
  const [saving, setSaving] = useState(false);
  const { notSetUp, message, add } = predictions;
  if (notSetUp) return <p className="text-sm text-zinc-300">Calls cannot be saved on this site yet.</p>;

  const stock = symbol ?? picked?.symbol;
  const missing = !stock ? 'Choose a stock first.' : !direction ? 'Choose up or down.' : null;
  // On the Stock tab only what is about this stock.
  const answer = message && (!symbol || message.symbol === symbol) ? message.text : '';
  const status = (asked && missing) || answer;

  const save = async (event) => {
    event.preventDefault();
    if (saving) return;
    setAsked(Boolean(missing));
    if (missing) return;
    setSaving(true);
    // Without a direction, a second press cannot save the same call again.
    if (await add({ symbol: stock, direction, horizonDays: ownHorizon ?? horizonDays, note })) {
      setDirection(null);
      setNote('');
    }
    setSaving(false);
  };

  return (
    <form onSubmit={save} className="space-y-3">
      {symbol ? null : (
        <div>
          <SymbolSearch label="Stock for your call" placeholder="Ticker or company" onSelect={(ticker, name) => setPicked({ symbol: ticker, name })} />
          <p role="status" className="mt-1 text-sm text-zinc-300">
            {picked ? <><span className="font-semibold text-zinc-100">{picked.symbol}</span> {picked.name}</> : 'No stock chosen yet.'}
          </p>
        </div>
      )}
      <Choices label="Where the price goes" options={[['up', 'Up'], ['down', 'Down']]} value={direction} onChange={setDirection} />
      <HorizonChoices label="Over how long" value={ownHorizon ?? horizonDays} onChange={setOwnHorizon} />
      <label className={`block ${LABEL}`}>
        Note (optional)
        <input type="text" autoComplete="off" maxLength={280} value={note} onChange={(event) => setNote(event.target.value)} className={`mt-1 ${FIELD}`} />
      </label>
      <p className="text-xs leading-relaxed text-zinc-400">Saved with today's price. You can withdraw it, but not change it.</p>
      <button type="submit" aria-disabled={saving} className={PRIMARY}>{saving ? 'Saving…' : 'Save call'}</button>
      <p role="status" className={status ? 'text-sm text-zinc-200' : 'sr-only'}>{status}</p>
    </form>
  );
}
