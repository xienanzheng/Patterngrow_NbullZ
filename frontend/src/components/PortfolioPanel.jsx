import { useState } from 'react';
import { Card, Figure, RetryButton } from './Card';
import RemoveButton from './RemoveButton';
import { useAccountData } from '../hooks/useAccountData';
import { checkSymbol, createPosition, deletePosition, getPositions, updatePosition } from '../services/api';
import { formatChange, formatDay, formatGain, formatNumber, formatPrice } from '../utils/format';
import { readHolding, splitText, totalsNotes } from '../utils/portfolio';
import { BUTTON, directionColor, FIELD, FOCUS, PRIMARY, WIDE } from '../utils/ui';

const EMPTY = { symbol: '', shares: '', costBasis: '', openedAt: '' };
const HEAD = 'py-2 pl-2 sm:pl-3 text-right font-medium';
const CELL = 'py-2 pl-2 sm:pl-3 text-right align-top';
const FROM_SM = 'hidden sm:table-cell';

function Field({ label, ...props }) {
  return (
    <label className="block text-xs text-zinc-400">
      {label}
      <input autoComplete="off" className={`mt-1 ${FIELD}`} {...props} />
    </label>
  );
}
const NUMBER = { type: 'number', inputMode: 'decimal', min: '0', step: 'any' };

function Totals({ summary }) {
  const { totalCost, totalValue, totalPnl, totalPnlPct, spyReturnPct, spyNote } = summary;
  const money = (value) => formatPrice(value, 'USD');
  return (
    <Card title="Total of the US dollar holdings">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Figure label="Cost" value={money(totalCost)} />
        <Figure label="Value now" value={money(totalValue)} />
        <Figure label="Gain" value={formatGain(totalPnl, 'USD')} note={totalPnlPct == null ? null : formatChange(totalPnlPct)} className={directionColor(totalPnl)} />
        <Figure label="SPY" value={formatChange(spyReturnPct)} note={spyNote ?? 'S&P 500 ETF return since the oldest holding in this gain'} className={directionColor(spyReturnPct)} />
      </dl>
      <p className="mt-3 text-xs leading-relaxed text-zinc-400">{totalsNotes(summary).join(' ')} Gains and returns exclude dividends.</p>
    </Card>
  );
}

/** Corrects the shares and the cost of one holding, in a row of its own under it. */
function EditRow({ row, onSave, onClose }) {
  const [shares, setShares] = useState(String(row.shares));
  const [costBasis, setCostBasis] = useState(String(row.costBasis));
  const save = (event) => {
    event.preventDefault();
    onSave({ symbol: row.symbol, shares, costBasis });
  };
  return (
    <tr>
      <td colSpan={7} className="pb-3">
        <form onSubmit={save} onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }} className="flex flex-wrap items-end gap-2">
          <div className="w-28"><Field label="Shares" autoFocus value={shares} onChange={(event) => setShares(event.target.value)} {...NUMBER} /></div>
          <div className="w-32"><Field label="Cost per share" value={costBasis} onChange={(event) => setCostBasis(event.target.value)} {...NUMBER} /></div>
          <button type="submit" className={PRIMARY}>Save</button>
          <button type="button" onClick={onClose} className={BUTTON}>Cancel</button>
        </form>
      </td>
    </tr>
  );
}

function Holding({ row, onEdit, onRemove }) {
  const { id, symbol, shares, costBasis, currency, price, notFound, value, pnl, pnlPct, openedAt } = row;
  // Under the value on phones, where a column of its own would not fit.
  const gain = pnl == null ? null : (
    <span className={`font-medium ${directionColor(pnl)}`}>
      {formatGain(pnl, currency)}
      {pnlPct == null ? null : <span className="block text-xs font-normal">{formatChange(pnlPct)}</span>}
    </span>
  );
  return (
    <tr>
      <th scope="row" className="py-2 text-left align-top font-normal">
        <span className="font-semibold text-zinc-100">{symbol}</span>
        <span className="block text-xs text-zinc-400 sm:hidden">{formatNumber(shares, 9)} at {formatPrice(costBasis, currency)}</span>
        {openedAt ? <span className="block text-xs text-zinc-400">Since {formatDay(openedAt)}</span> : null}
      </th>
      <td className={`${CELL} ${FROM_SM}`}>{formatNumber(shares, 9)}</td>
      <td className={`${CELL} ${FROM_SM}`}>{formatPrice(costBasis, currency)}</td>
      <td className={`${CELL} ${FROM_SM}`}>{formatPrice(price, currency)}</td>
      <td className={`${CELL} whitespace-nowrap`}>
        {price == null ? <span className="text-xs text-zinc-400">{notFound ? 'Ticker not found' : 'Price not available'}</span> : formatPrice(value, currency)}
        <span className="block sm:hidden">{gain}</span>
      </td>
      <td className={`${CELL} ${FROM_SM} whitespace-nowrap`}>{gain}</td>
      <td className="py-1 text-right align-top sm:pl-2">
        <span className="inline-flex flex-col sm:flex-row">
          <button id={`edit-${id}`} type="button" aria-label={`Edit ${symbol}`} onClick={onEdit} className={`min-h-10 min-w-10 rounded-md px-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white sm:min-h-8 ${FOCUS}`}>Edit</button>
          <RemoveButton name={symbol} onRemove={onRemove} />
        </span>
      </td>
    </tr>
  );
}

export default function PortfolioPanel({ accessToken }) {
  const { data, error, reload } = useAccountData(getPositions, accessToken);
  const [form, setForm] = useState(EMPTY);
  const [message, setMessage] = useState('');
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const field = (key) => ({ value: form[key], onChange: (event) => setForm((prev) => ({ ...prev, [key]: event.target.value })) });

  // True when it was saved.
  const change = async (work, done) => {
    setMessage('');
    let saved = false;
    try {
      await work();
      setMessage(done);
      saved = true;
    } catch (err) {
      setMessage(err.message);
    }
    await reload();
    return saved;
  };

  const add = async (event) => {
    event.preventDefault();
    if (adding) return;
    const { holding, problem } = readHolding(form);
    if (problem) {
      setMessage(problem);
      return;
    }
    setAdding(true);
    await change(async () => {
      await checkSymbol(holding.symbol);
      await createPosition(holding, accessToken);
      setForm(EMPTY);
    }, `Added ${holding.symbol}.`);
    setAdding(false);
  };

  const stopEditing = (id) => {
    setEditingId(null);
    document.getElementById(`edit-${id}`)?.focus(); // the form takes the focus with it when it goes
  };
  const saveEdit = async (row, values) => {
    const { holding, problem } = readHolding(values);
    if (problem) setMessage(problem);
    else if (await change(() => updatePosition(row.id, holding, accessToken), `Saved ${row.symbol}.`)) stopEditing(row.id);
  };

  if (!accessToken) return <Card title="Portfolio"><p className="text-sm text-zinc-300">Sign in to keep track of what you hold.</p></Card>;

  const rows = data?.rows ?? [];
  return (
    <div className="space-y-4">
      {rows.length ? <Totals summary={data.summary} /> : null}

      <Card title="Holdings">
        {data && error ? <p role="alert" className="mb-3 text-sm text-amber-200">The holdings could not be refreshed, so these are the figures from before. {error}</p> : null}
        {!data && error ? (
          <>
            <p role="alert" className="text-sm text-zinc-300">The holdings could not be loaded. {error}</p>
            <RetryButton onRetry={reload} />
          </>
        ) : null}
        {!data && !error ? <p className="min-h-20 text-sm text-zinc-400">Loading…</p> : null}
        {data && !rows.length ? <p className="text-sm text-zinc-300">Nothing here yet. Add what you hold below to see its value and gain.</p> : null}
        {rows.length ? (
          <div className={WIDE}><table className="w-full text-sm text-zinc-100">
            <thead className="border-b border-zinc-800 text-xs text-zinc-400">
              <tr>
                <th scope="col" className="py-2 text-left font-medium">Name</th>
                <th scope="col" className={`${HEAD} ${FROM_SM}`}>Shares</th>
                <th scope="col" className={`${HEAD} ${FROM_SM}`}>Cost per share</th>
                <th scope="col" className={`${HEAD} ${FROM_SM}`}>Price</th>
                <th scope="col" className={HEAD}>Value<span className="sm:hidden"> and gain</span></th>
                <th scope="col" className={`${HEAD} ${FROM_SM}`}>Gain</th>
                <th scope="col"><span className="sr-only">Change</span></th>
              </tr>
            </thead>
            {rows.map((row) => (
              <tbody key={row.id} className="border-b border-zinc-800 last:border-0">
                <Holding
                  row={row}
                  onEdit={() => { setMessage(''); setEditingId(row.id); }}
                  onRemove={() => change(() => deletePosition(row.id, accessToken), `Removed ${row.symbol}.`)}
                />
                {[row.costNotice, row.splitNotice ? splitText(row.splitNotice) : null].filter(Boolean).map((notice) => (
                  <tr key={notice}><td colSpan={7} className="pb-2 text-xs leading-relaxed text-amber-200">{notice}</td></tr>
                ))}
                {editingId === row.id ? <EditRow row={row} onSave={(values) => saveEdit(row, values)} onClose={() => stopEditing(row.id)} /> : null}
              </tbody>
            ))}
          </table></div>
        ) : null}
        <p role="status" className={message ? 'mt-3 text-sm text-zinc-200' : 'sr-only'}>{message}</p>
      </Card>

      <Card title="Add a holding">
        <form onSubmit={add} className="grid grid-cols-2 items-end gap-3 md:grid-cols-[1fr_1fr_1fr_1fr_auto]">
          <Field label="Ticker" spellCheck="false" value={form.symbol} onChange={(event) => setForm((prev) => ({ ...prev, symbol: event.target.value.toUpperCase() }))} />
          <Field label="Shares" {...NUMBER} {...field('shares')} />
          <Field label="Cost per share" {...NUMBER} {...field('costBasis')} />
          <Field label="Bought on (optional)" type="date" {...field('openedAt')} />
          <button type="submit" aria-disabled={adding} className={`col-span-2 md:col-span-1 ${PRIMARY}`}>{adding ? 'Adding…' : 'Add'}</button>
        </form>
        <p className="mt-2 text-xs leading-relaxed text-zinc-400">Give the cost in the currency the stock trades in; for London that is pounds, not pence. Nothing here is connected to a broker.</p>
      </Card>
    </div>
  );
}
