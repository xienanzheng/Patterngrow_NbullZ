import { useEffect, useState } from 'react';
import { Card } from './Card';
import { postChatMessage } from '../services/api';
import { formatMoment } from '../utils/format';
import { BUTTON, FIELD, PRIMARY } from '../utils/ui';

const PROVIDERS = [
  { label: 'OpenAI', value: 'openai', defaultModel: 'gpt-4o-mini', keyName: 'nz-ai-openai-key', keySite: 'platform.openai.com' },
  { label: 'Google Gemini', value: 'google', defaultModel: 'gemini-1.5-flash-latest', keyName: 'nz-ai-google-key', keySite: 'aistudio.google.com' },
];
const HISTORY = 'nz-ai-history';
const KEPT = 20;
const LABEL = 'block text-xs text-zinc-400';

function loadKey(name) {
  try {
    return localStorage.getItem(name) ?? '';
  } catch {
    return '';
  }
}

function saveKey(name, value) {
  try {
    if (value) localStorage.setItem(name, value);
    else localStorage.removeItem(name);
  } catch {
    // Storage is blocked: the key still works until the page is closed.
  }
}

function loadAnswers() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(HISTORY) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function saveAnswers(answers) {
  try {
    sessionStorage.setItem(HISTORY, JSON.stringify(answers));
  } catch {
    // Storage is full or blocked: the answers stay until the page is closed.
  }
}

/** Questions about the stock on the chart, answered by an AI service with the reader's own key. */
export default function MiniAssistant({ accessToken, symbol }) {
  const [providerId, setProviderId] = useState(PROVIDERS[0].value);
  const provider = PROVIDERS.find((item) => item.value === providerId);
  const [model, setModel] = useState(provider.defaultModel);
  const [keys, setKeys] = useState(() => Object.fromEntries(PROVIDERS.map(({ value, keyName }) => [value, loadKey(keyName)])));
  const [temperature, setTemperature] = useState(0.3);
  const [withData, setWithData] = useState(true);
  const [question, setQuestion] = useState('');
  const [answers, setAnswers] = useState(loadAnswers); // newest first
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => saveAnswers(answers), [answers]);

  const ask = async () => {
    if (busy) return;
    const prompt = question.trim();
    if (!prompt) {
      setProblem('Type a question first.');
      return;
    }
    if (!keys[providerId]) {
      setProblem(`Add your ${provider.label} key under Settings first.`);
      return;
    }
    setProblem('');
    setBusy(true);
    try {
      const answer = await postChatMessage({
        prompt, provider: providerId, model, apiKey: keys[providerId], temperature, symbol: withData && symbol ? symbol : undefined,
      }, accessToken);
      const entry = { id: Date.now(), model: answer.model, prompt, message: answer.message, symbol: withData ? symbol : null, grounded: answer.grounded };
      setAnswers((earlier) => [entry, ...earlier].slice(0, KEPT));
      setQuestion('');
    } catch (error) {
      setProblem(error.message);
    }
    setBusy(false);
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start">
      <div className="min-w-0 space-y-4">
        <Card title="Ask about a stock">
          <form onSubmit={(event) => { event.preventDefault(); ask(); }}>
            <textarea
              aria-label="Question"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault();
                  ask();
                }
              }}
              rows={4}
              maxLength={8000}
              placeholder={`For example: what do the indicators of ${symbol} say, and where do they disagree?`}
              className={`py-2 ${FIELD}`}
            />
            <label className="mt-2 flex min-h-10 items-center gap-2 text-sm text-zinc-300">
              <input type="checkbox" checked={withData} onChange={(event) => setWithData(event.target.checked)} className="h-4 w-4 shrink-0 accent-amber-400" />
              Send the indicators, score, forecast and news of {symbol} along
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button type="submit" aria-disabled={busy} className={PRIMARY}>{busy ? 'Waiting for the answer…' : 'Ask'}</button>
              {problem ? <p role="alert" className="text-sm text-red-300">{problem}</p> : null}
            </div>
          </form>
        </Card>

        <Card title="Answers" aside={answers.length ? <button type="button" onClick={() => setAnswers([])} className={BUTTON}>Clear</button> : null}>
          {answers.length ? (
            <ul className="divide-y divide-zinc-800">
              {answers.map((entry) => (
                <li key={entry.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
                  <p className="max-w-prose text-sm font-semibold text-zinc-100">{entry.prompt}</p>
                  <p className="max-w-prose whitespace-pre-wrap text-sm leading-relaxed text-zinc-300">{entry.message}</p>
                  <p className="text-xs text-zinc-400">
                    {entry.model}, {formatMoment(new Date(entry.id).toISOString())}
                    {entry.symbol ? (entry.grounded ? `, with the figures of ${entry.symbol}` : `. The figures of ${entry.symbol} were not available, so the answer is not based on them.`) : ''}
                  </p>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-zinc-300">No questions yet. The last {KEPT} answers are kept until you close this browser tab.</p>}
        </Card>
      </div>

      <Card title="Settings">
        <div className="space-y-3">
          <label className={LABEL}>
            AI service
            <select
              value={providerId}
              onChange={(event) => {
                setProviderId(event.target.value);
                setModel(PROVIDERS.find((item) => item.value === event.target.value).defaultModel);
              }}
              className={`mt-1 ${FIELD}`}
            >
              {PROVIDERS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
          <label className={LABEL}>
            Your {provider.label} key, from {provider.keySite}
            <input
              type="password"
              autoComplete="off"
              value={keys[providerId]}
              onChange={(event) => {
                setKeys({ ...keys, [providerId]: event.target.value });
                saveKey(provider.keyName, event.target.value);
              }}
              className={`mt-1 ${FIELD}`}
            />
          </label>
          <p className="text-xs leading-relaxed text-zinc-400">The key is kept in this browser. Each question sends it through this site to {provider.label}; the site does not store it.</p>
          <label className={LABEL}>
            Model
            <input type="text" autoComplete="off" spellCheck="false" value={model} onChange={(event) => setModel(event.target.value)} className={`mt-1 ${FIELD}`} />
          </label>
          <label className={LABEL}>
            Creativity: {temperature.toFixed(2)}. Lower answers are more predictable.
            <input type="range" min="0" max="1" step="0.05" value={temperature} onChange={(event) => setTemperature(Number(event.target.value))} className="mt-1 block h-10 w-full accent-amber-400 sm:h-8" />
          </label>
        </div>
      </Card>
    </div>
  );
}
