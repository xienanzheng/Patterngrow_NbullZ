import { useState } from 'react';
import { Card, Figure, FoldedCard, RetryButton } from './Card';
import { useAccountData } from '../hooks/useAccountData';
import { getMetadata, upsertMetadataRow, uploadMetadataCsv } from '../services/api';
import { choicesOf, companyRow, filterCompanies, NO_FILTERS, SIZES } from '../utils/companies';
import { NO_VALUE } from '../utils/format';
import { sameSymbol } from '../utils/symbolSearch';
import { BUTTON, FIELD, FOCUS } from '../utils/ui';

const LABEL = 'block min-w-0 text-xs text-zinc-400';
const YEARS = ['1980', '1990', '2000', '2010', '2020'];
const PAGE = 20;
const NO_COMPANY = { symbol: '', name: '', sector: '', region: '', ipo_year: '' };
const COLUMNS = [['Industry', 'industry'], ['Region', 'region'], ['Size', 'size'], ['Volatility', 'volatility'], ['Style', 'styles'], ['Listed', 'listed']];

const shown = (value) => (Array.isArray(value) ? value.join(', ') : value) || NO_VALUE;

/** The whole list, which the server hands out 200 at a time. */
async function loadCompanies() {
  const found = new Map();
  for (let page = 1; page <= 10; page += 1) {
    const { rows } = await getMetadata({ page, pageSize: 200 });
    rows.forEach((row) => found.set(row.symbol, companyRow(row)));
    if (rows.length < 200) break;
  }
  return [...found.values()];
}

function Choice({ label, value, options, onChange }) {
  return (
    <label className={LABEL}>
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)} className={`mt-1 ${FIELD}`}>
        <option value="">All</option>
        {options.map((option) => <option key={option.value ?? option} value={option.value ?? option}>{option.label ?? option}</option>)}
      </select>
    </label>
  );
}

function EditCompanies({ accessToken, onSaved }) {
  const [company, setCompany] = useState(NO_COMPANY);
  const [csv, setCsv] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async (work, done) => {
    if (busy) return;
    setBusy(true);
    setMessage('Saving…');
    try {
      await work();
      setMessage(done);
      onSaved();
    } catch (error) {
      setMessage(error.message);
    }
    setBusy(false);
  };
  const add = (event) => {
    event.preventDefault();
    const symbol = company.symbol.trim().toUpperCase();
    if (!symbol) {
      setMessage('Enter a ticker.');
      return;
    }
    save(async () => {
      const filled = Object.fromEntries(Object.entries({ ...company, symbol }).filter(([, value]) => value));
      await upsertMetadataRow({ ...filled, ...(filled.ipo_year ? { ipo_year: Number(filled.ipo_year) } : {}) }, accessToken);
      setCompany(NO_COMPANY);
    }, `Saved ${symbol}.`);
  };
  const upload = (event) => {
    event.preventDefault();
    if (!csv.trim()) {
      setMessage('Choose a file or paste the rows first.');
      return;
    }
    save(async () => {
      await uploadMetadataCsv(csv, accessToken);
      setCsv('');
    }, 'The rows were saved.');
  };
  const readFile = async (event) => {
    const input = event.target;
    const file = input.files[0];
    if (!file) return;
    try {
      setCsv(await file.text());
      setMessage(`${file.name} is in the box below. Check it, then save.`);
    } catch {
      setMessage(`${file.name} could not be read.`);
    }
    input.value = '';
  };
  const field = (key, label, props) => (
    <label className={LABEL}>
      {label}
      <input type="text" autoComplete="off" value={company[key]} onChange={(event) => setCompany({ ...company, [key]: event.target.value })} className={`mt-1 ${FIELD}`} {...props} />
    </label>
  );

  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-6 md:grid-cols-2">
        <form onSubmit={add} aria-label="One company">
          <div className="grid grid-cols-2 gap-3">
            {field('symbol', 'Ticker', { spellCheck: false })}
            {field('name', 'Name')}
            {field('sector', 'Sector')}
            {field('region', 'Region')}
            {field('ipo_year', 'Year listed', { type: 'number', inputMode: 'numeric', min: 1800, max: new Date().getFullYear() })}
          </div>
          <p className="mt-2 text-xs text-zinc-400">A ticker already in the list is replaced, and what you leave empty is cleared.</p>
          <button type="submit" aria-disabled={busy} className={`mt-3 ${BUTTON}`}>Save company</button>
        </form>
        <form onSubmit={upload} aria-label="Many companies">
          <label className={LABEL}>
            CSV file
            <input type="file" accept=".csv,text/csv" onChange={readFile} className={`mt-1 block min-h-10 w-full text-sm text-zinc-300 file:mr-3 file:min-h-10 file:rounded-md file:border file:border-solid file:border-zinc-700 file:bg-transparent file:px-3 file:text-sm file:font-medium file:text-zinc-200 ${FOCUS}`} />
          </label>
          <label className={`mt-3 ${LABEL}`}>
            Or paste the rows, with the column names first
            <textarea value={csv} onChange={(event) => setCsv(event.target.value)} rows={4} spellCheck="false" placeholder="symbol,name,sector,region,ipo_year" className={`mt-1 py-2 ${FIELD}`} />
          </label>
          <button type="submit" aria-disabled={busy} className={`mt-3 ${BUTTON}`}>Save rows</button>
        </form>
      </div>
      <p role="status" className="mt-3 min-h-5 text-sm text-zinc-200">{message}</p>
    </>
  );
}

/** Companies by sector, region and size. `symbolMetadata` is the stored row of the stock on the chart. */
export default function MetadataExplorer({ symbol, symbolMetadata, accessToken, onSelectSymbol }) {
  const { data: companies, error, reload } = useAccountData(loadCompanies, accessToken);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [limit, setLimit] = useState(PAGE);
  const choose = (change) => {
    setFilters({ ...filters, ...change });
    setLimit(PAGE);
  };
  // The list stores BRK.B; the rest of the app writes BRK-B.
  const current = companyRow(symbolMetadata) ?? companies?.find((row) => sameSymbol(row.symbol, symbol));
  const rows = companies ? filterCompanies(companies, filters) : [];
  const filtered = Object.values(filters).some(Boolean);

  return (
    <div className="space-y-4">
      {current ? (
        <Card title={`${symbol}${current.name ? `, ${current.name}` : ''}`}>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
            {COLUMNS.map(([label, key]) => <Figure key={key} label={label} value={shown(current[key])} />)}
          </dl>
          {current.note ? <p className="mt-3 max-w-prose text-sm leading-relaxed text-zinc-300">{current.note}</p> : null}
        </Card>
      ) : null}

      <Card
        title="Companies"
        aria-busy={!companies && !error}
        aside={companies ? <p role="status" className="text-xs text-zinc-400">{rows.length === companies.length ? companies.length : `${rows.length} of ${companies.length}`} companies</p> : null}
      >
        {error ? (
          <div className="mb-3">
            <p role="alert" className="text-sm text-zinc-300">The list could not be {companies ? 'refreshed' : 'loaded'}. {error}</p>
            <RetryButton onRetry={reload} />
          </div>
        ) : null}
        {!companies && !error ? <p className="min-h-64 text-sm text-zinc-400">Loading…</p> : null}
        {companies ? (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
              <label className={`col-span-2 sm:col-span-1 ${LABEL}`}>
                Ticker or name
                <input type="text" autoComplete="off" spellCheck="false" value={filters.text} onChange={(event) => choose({ text: event.target.value })} className={`mt-1 ${FIELD}`} />
              </label>
              <Choice label="Sector" value={filters.sector} options={choicesOf(companies, 'sector')} onChange={(sector) => choose({ sector })} />
              <Choice label="Region" value={filters.region} options={choicesOf(companies, 'region')} onChange={(region) => choose({ region })} />
              <Choice label="Size" value={filters.size} options={SIZES} onChange={(size) => choose({ size })} />
              <Choice label="Volatility" value={filters.volatility} options={choicesOf(companies, 'volatility')} onChange={(volatility) => choose({ volatility })} />
              <Choice label="Style" value={filters.style} options={choicesOf(companies, 'styles')} onChange={(style) => choose({ style })} />
              <Choice label="Listed since" value={filters.since} options={YEARS} onChange={(since) => choose({ since })} />
            </div>
            {rows.length ? (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-zinc-800 text-left text-xs text-zinc-400">
                    <tr>
                      <th scope="col" className="py-2 pl-0 pr-3 font-medium">Company</th>
                      {COLUMNS.map(([label]) => <th key={label} scope="col" className="px-3 py-2 font-medium">{label}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800">
                    {rows.slice(0, limit).map((row) => (
                      <tr key={row.symbol} className={sameSymbol(row.symbol, symbol) ? 'bg-amber-400/10' : ''}>
                        <th scope="row" className="p-0 text-left font-normal">
                          <button type="button" onClick={() => onSelectSymbol(row.symbol, row.name)} className={`group min-h-11 w-full rounded-md py-1 pr-3 text-left leading-tight focus-visible:-outline-offset-2 ${FOCUS}`}>
                            <span className="block font-semibold text-zinc-100 group-hover:text-amber-300">{row.symbol}</span>
                            {row.name ? <span className="block text-xs text-zinc-400">{row.name}</span> : null}
                          </button>
                        </th>
                        {COLUMNS.map(([, key]) => <td key={key} className="px-3 py-1 text-zinc-300">{shown(row[key])}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-4 text-sm text-zinc-300">{filtered ? 'No company fits these filters.' : 'The list is empty.'}</p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {rows.length > limit ? <button type="button" onClick={() => setLimit(limit + PAGE)} className={BUTTON}>Show {Math.min(PAGE, rows.length - limit)} more</button> : null}
              {filtered ? <button type="button" onClick={() => choose(NO_FILTERS)} className={BUTTON}>Clear filters</button> : null}
            </div>
            <p className="mt-3 text-xs leading-relaxed text-zinc-400">This list is stored on the site, not live, so the groups can be out of date.</p>
          </>
        ) : null}
      </Card>

      <FoldedCard title="Add or change companies" note="For administrators">
        <EditCompanies accessToken={accessToken} onSaved={reload} />
      </FoldedCard>
    </div>
  );
}
