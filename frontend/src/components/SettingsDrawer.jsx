import { useEffect, useId, useRef, useState } from 'react';
import {
  DEFAULT_WEIGHTS, FORECAST_MODELS, INDICATORS, MAX_CAPITAL, MAX_INDICATORS, parseCapital, STRATEGIES,
} from '../utils/dashboardState';
import { SCORE_PARTS } from '../utils/analysisText';
import { BUTTON, FIELD, FOCUS } from '../utils/ui';

function Section({ title, note, children }) {
  return (
    <fieldset className="border-t border-zinc-800 py-4">
      <legend className="float-left mb-1 w-full text-sm font-semibold text-zinc-100">{title}</legend>
      {note ? <p className="clear-both mb-3 text-xs leading-relaxed text-zinc-400">{note}</p> : null}
      <div className="clear-both">{children}</div>
    </fieldset>
  );
}

function Choice({ label, options, value, onChange, note }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs text-zinc-400">{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)} aria-describedby={`${id}-note`} className={FIELD}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <p id={`${id}-note`} className="mt-1 text-xs leading-relaxed text-zinc-400">{note}</p>
    </div>
  );
}

// Applies on blur or Enter, so typing "25000" does not run five simulations.
function CapitalField({ value, onCommit }) {
  const [draft, setDraft] = useState(null); // null while the field is not being edited
  const commit = () => {
    const amount = parseCapital(draft);
    if (amount != null && amount !== value) onCommit(amount);
    setDraft(null);
  };
  return (
    <label className="mt-3 block text-xs text-zinc-400">
      Starting amount
      <input
        type="number"
        inputMode="decimal"
        min="1"
        max={MAX_CAPITAL}
        step="any"
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => { if (event.key === 'Enter') commit(); }}
        className={`mt-1 ${FIELD}`}
      />
    </label>
  );
}

function Weights({ applied, onApply }) {
  const [draft, setDraft] = useState(applied);
  const changed = Object.keys(applied).some((key) => draft[key] !== applied[key]);
  const total = Object.values(draft).reduce((sum, weight) => sum + weight, 0);
  const nothingToApply = !changed || total === 0;
  return (
    <>
      <div className="space-y-2">
        {Object.entries(SCORE_PARTS).map(([key, name]) => (
          <label key={key} className="grid grid-cols-[7.5rem_1fr_2.5rem] items-center gap-3 text-sm text-zinc-200">
            {name}
            <input
              type="range"
              min="0"
              max="100"
              step="5"
              value={draft[key]}
              onChange={(event) => setDraft((prev) => ({ ...prev, [key]: Number(event.target.value) }))}
              className={`h-10 w-full accent-amber-400 sm:h-8 ${FOCUS}`}
            />
            <span aria-hidden="true" className="text-right">{draft[key]}</span>
          </label>
        ))}
      </div>
      {total === 0 ? <p role="alert" className="mt-2 text-xs text-amber-200">Give at least one indicator a weight.</p> : null}
      <div className="mt-3 flex gap-2">
        <button type="button" aria-disabled={nothingToApply} onClick={() => { if (!nothingToApply) onApply(draft); }} className={BUTTON}>Apply weights</button>
        <button type="button" onClick={() => { setDraft(DEFAULT_WEIGHTS); onApply(DEFAULT_WEIGHTS); }} className={BUTTON}>Reset</button>
      </div>
    </>
  );
}

/**
 * Settings for the chart, the forecast, the simulated trading and the score. A modal
 * <dialog>: the browser keeps the focus inside, closes it on Escape and gives the focus back.
 */
export default function SettingsDrawer({ open, onClose, settings, onChange, weights, onWeights }) {
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => {
    if (open && !ref.current.open) ref.current.showModal();
    if (!open && ref.current.open) ref.current.close();
  }, [open]);

  const { selectedIndicators, forecastModel, strategy, initialCapital } = settings;
  const full = selectedIndicators.length >= MAX_INDICATORS;
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) ref.current.close(); }}
      className="m-0 ml-auto h-dvh max-h-none w-full max-w-none border-l border-zinc-700 bg-zinc-900 p-0 text-zinc-100 backdrop:bg-black/60 sm:w-96"
    >
      {open ? (
        <div className="px-5 pb-6">
          <div className="sticky top-0 z-10 flex items-center justify-between bg-zinc-900 py-3">
            <h2 id={titleId} className="text-base font-semibold">Settings</h2>
            <button type="button" onClick={() => ref.current.close()} className={BUTTON}>Close</button>
          </div>

          <Section title="Lines on the chart" note={`Up to ${MAX_INDICATORS}. They only change the chart, not the simulated trading.`}>
            {INDICATORS.map(({ value, label }) => {
              const on = selectedIndicators.includes(value);
              return (
                <label key={value} className={`flex min-h-10 items-center gap-3 text-sm sm:min-h-9 ${!on && full ? 'text-zinc-400' : 'cursor-pointer text-zinc-200'}`}>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!on && full}
                    onChange={() => onChange({
                      selectedIndicators: on ? selectedIndicators.filter((item) => item !== value) : [...selectedIndicators, value],
                    })}
                    className={`h-4 w-4 accent-amber-400 ${FOCUS}`}
                  />
                  {label}
                </label>
              );
            })}
          </Section>

          <Section title="Forecast">
            <Choice
              label="Model"
              options={FORECAST_MODELS}
              value={forecastModel}
              onChange={(value) => onChange({ forecastModel: value })}
              note={FORECAST_MODELS.find((model) => model.value === forecastModel)?.description}
            />
          </Section>

          <Section title="Simulated trading">
            <Choice
              label="Strategy"
              options={STRATEGIES}
              value={strategy}
              onChange={(value) => onChange({ strategy: value })}
              note={`${STRATEGIES.find((item) => item.value === strategy)?.rule} Its signals are the arrows on the chart.`}
            />
            <CapitalField value={initialCapital} onCommit={(amount) => onChange({ initialCapital: amount })} />
          </Section>

          <Section title="Weights of the signal score" note="How much each indicator counts, in the score and in the weighted vote strategy. They are scaled to add up to 100%.">
            <Weights applied={weights} onApply={onWeights} />
          </Section>
        </div>
      ) : null}
    </dialog>
  );
}
