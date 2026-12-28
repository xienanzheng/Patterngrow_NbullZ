import { useEffect, useId, useState } from 'react';
import { checkedWords, givesOf, loadProgress, meantFor, saveProgress, stepsFor, tickOf } from '../../utils/brokerGuides';
import { BUTTON, FOCUS } from '../../utils/ui';
import Choices from './Choices';

const TITLE = 'text-sm font-semibold text-zinc-100';
const TEXT = 'text-sm leading-relaxed text-zinc-300';

export function Fold({ title, children }) {
  return (
    <details>
      <summary className={`cursor-pointer py-3 text-sm font-medium text-zinc-200 ${FOCUS}`}>{title}</summary>
      {children}
    </details>
  );
}

function Points({ title, points, className = '' }) {
  return (
    <div className={className}>
      <h4 className={TITLE}>{title}</h4>
      <ul className={`mt-1 list-disc space-y-1.5 pl-5 ${TEXT}`}>
        {points.map((point) => <li key={point}>{point}</li>)}
      </ul>
    </div>
  );
}

function Question({ name, choices, value, onChange }) {
  return (
    <Choices
      legend="Which one do you want to use?"
      name={name}
      options={choices.map(({ id, label }) => ({ value: id, label }))}
      value={value}
      onChange={onChange}
      columns="sm:grid-cols-2"
    />
  );
}

function OpenPage({ link }) {
  return <a href={link} target="_blank" rel="noopener noreferrer" className={`mt-2 ${BUTTON}`}>Open {new URL(link).hostname}</a>;
}

function Step({ step: { number, text, link }, isDone, onTick }) {
  const id = useId();
  return (
    <li className="flex items-start gap-3 border-t border-zinc-800 py-1 first:border-t-0">
      <label className="flex min-h-10 shrink-0 cursor-pointer items-center gap-2 text-sm text-zinc-400 sm:min-h-9">
        <input type="checkbox" checked={isDone} onChange={onTick} aria-label={`Step ${number} is done`} aria-describedby={id} className={`h-5 w-5 accent-amber-400 ${FOCUS}`} />
        <span aria-hidden="true" className="w-5 text-right">{number}</span>
      </label>
      <div className="min-w-0 py-2">
        <p id={id} className={`break-words text-sm leading-relaxed ${isDone ? 'text-zinc-400' : 'text-zinc-100'}`}>{text}</p>
        {link ? <OpenPage link={link} /> : null}
      </div>
    </li>
  );
}

/**
 * One guide, from what is needed to how to disconnect. `hint` says where to begin, or is null. `ends` holds what a part of the
 * steps ends in on this page: the form or button that connects, and the button for a brokerage at SnapTrade.
 */
export default function ConnectGuide({ guide, hint, ends }) {
  const [progress, setProgress] = useState(() => loadProgress(guide));
  // The steps ask the reader to open the guide in a second tab, and the browser only tells the other tabs of a change.
  useEffect(() => {
    const follow = () => setProgress(loadProgress(guide));
    window.addEventListener('storage', follow);
    return () => window.removeEventListener('storage', follow);
  }, [guide]);
  const change = (next) => {
    const all = { ...progress, ...next };
    setProgress(all);
    saveProgress(guide, all);
  };

  const { choices } = guide;
  const isAsked = choices.length > 1;
  const choice = (isAsked ? choices.find(({ id }) => id === progress.choice) : choices[0])?.id ?? null;
  const tick = (one) => {
    const { done } = progress;
    change({ done: done.includes(one) ? done.filter((other) => other !== one) : [...done, one] });
  };

  const contentOf = (part) => {
    const { choices: apps, steps, ends: end } = part;
    return (
      <>
        {apps ? <Question name="guide-app" choices={apps} value={progress.app} onChange={(app) => change({ app })} /> : null}
        {!apps || apps.some(({ id }) => id === progress.app) ? (
          <ol className="mt-1">
            {steps.map((step) => {
              const name = tickOf(part, step, choice);
              return <Step key={step.id} step={step} isDone={progress.done.includes(name)} onTick={() => tick(name)} />;
            })}
          </ol>
        ) : null}
        {end ? <div className="mt-3 rounded-md border border-zinc-700 p-4">{ends[end]}</div> : null}
      </>
    );
  };

  return (
    <div className="max-w-3xl space-y-5">
      <p className={TEXT}>{givesOf(guide)}</p>
      {hint ? <p className="text-sm leading-relaxed text-zinc-100">{hint}</p> : null}
      <Points title="Before you connect" points={guide.safety} className="rounded-md border border-amber-400/40 bg-amber-400/5 p-4" />
      <Points title="What you need" points={guide.before} />
      <dl className="grid gap-4 sm:grid-cols-2">
        <div><dt className={TITLE}>What it costs</dt><dd className={`mt-1 ${TEXT}`}>{guide.cost}</dd></div>
        <div><dt className={TITLE}>Who it is for</dt><dd className={`mt-1 ${TEXT}`}>{guide.who}</dd></div>
      </dl>
      <Fold title="More to know">
        <ul className={`list-disc space-y-1.5 pl-5 ${TEXT}`}>
          {guide.more.map((point) => <li key={point}>{point}</li>)}
        </ul>
      </Fold>

      {isAsked ? <Question name="guide-choice" choices={choices} value={choice} onChange={(id) => change({ choice: id })} /> : null}
      {isAsked && !choice ? null : (
        <>
          {stepsFor(guide, choice, progress.app).map((part) => (part.optional ? (
            <Fold key={part.title} title={`If you want: ${part.title}`}>{contentOf(part)}</Fold>
          ) : (
            <section key={part.title} aria-label={part.title}>
              <h4 className={TITLE}>{part.title}</h4>
              {contentOf(part)}
            </section>
          )))}
          <div>
            <h4 className={TITLE}>How to see that it worked</h4>
            <p className={`mt-1 ${TEXT}`}>{guide.check}</p>
          </div>
          <Fold title="How to disconnect">
            <ol className={`list-decimal space-y-2 pl-6 ${TEXT}`}>
              {meantFor(guide.disconnect, choice).map(({ text, link }) => (
                <li key={text}>
                  <p>{text}</p>
                  {link ? <OpenPage link={link} /> : null}
                </li>
              ))}
            </ol>
          </Fold>
        </>
      )}
      <p className="text-xs text-zinc-400">{checkedWords(guide)}</p>
    </div>
  );
}
