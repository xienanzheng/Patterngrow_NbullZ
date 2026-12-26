import { useEffect, useMemo, useRef, useState } from 'react';
import { getMetadata, upsertMetadataRow, uploadMetadataCsv } from '../services/api';
import { matchesMarketCapBucket } from '../utils/dashboardState';
import { sameSymbol } from '../utils/symbolSearch';

const ITEMS_PER_PAGE = 10;

function IpoYearSlider({ value, onCommit }) {
  const [draft, setDraft] = useState(value);
  const inputRef = useRef(null);

  // React's onChange fires on every step of a drag. The browser's own "change"
  // event fires on release, which is when the filter should apply.
  useEffect(() => {
    const input = inputRef.current;
    const commit = () => onCommit(Number(input.value));
    input.addEventListener('change', commit);
    return () => input.removeEventListener('change', commit);
  }, [onCommit]);

  return (
    <label className="text-xs uppercase tracking-wide text-zinc-400">
      IPO year min ({draft})
      <input
        ref={inputRef}
        type="range"
        min="1975"
        max={new Date().getFullYear()}
        step="1"
        value={draft}
        onChange={(event) => setDraft(Number(event.target.value))}
        className="mt-1 w-48 accent-amber-400"
      />
    </label>
  );
}

export default function MetadataExplorer({ symbol, symbolMetadata, accessToken, onSelectSymbol }) {
  const [metadataRows, setMetadataRows] = useState([]);
  const [metadataFacets, setMetadataFacets] = useState(null);
  const [metadataLoading, setMetadataLoading] = useState(true);
  const [metadataError, setMetadataError] = useState(null);
  const [ipoYearMin, setIpoYearMin] = useState(1990);
  const [metadataSymbolFilter, setMetadataSymbolFilter] = useState('');
  const [facetFilters, setFacetFilters] = useState({
    sector: '',
    region: '',
    marketCapBucket: '',
    riskBucket: '',
    styleFactor: '',
  });
  // Market cap is filtered here, not by the server: one choice covers several
  // stored values, and the server only compares exactly.
  const metadataFilters = useMemo(
    () => ({
      symbol: metadataSymbolFilter || undefined,
      sector: facetFilters.sector || undefined,
      region: facetFilters.region || undefined,
      riskBucket: facetFilters.riskBucket || undefined,
      styleFactor: facetFilters.styleFactor || undefined,
      minIpoYear: ipoYearMin || undefined,
      pageSize: facetFilters.marketCapBucket ? 200 : undefined,
    }),
    [facetFilters, ipoYearMin, metadataSymbolFilter],
  );
  const [metadataPage, setMetadataPage] = useState(1);
  const [newTicker, setNewTicker] = useState({ symbol: '', name: '', sector: '', region: '', ipoYear: '' });
  const [csvText, setCsvText] = useState('');
  const [metadataUploading, setMetadataUploading] = useState(false);
  const [metadataActionStatus, setMetadataActionStatus] = useState(null);
  const csvFileInputRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setMetadataLoading(true);
      setMetadataError(null);
      try {
        const payload = await getMetadata(metadataFilters);
        if (cancelled) return;
        setMetadataRows(payload?.rows ?? []);
        setMetadataFacets(payload?.facets ?? null);
      } catch (err) {
        if (cancelled) return;
        setMetadataRows([]);
        setMetadataFacets(null);
        setMetadataError(err instanceof Error ? err.message : 'Unable to load metadata.');
      } finally {
        if (!cancelled) setMetadataLoading(false);
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [metadataFilters]);

  const currentMetadata = useMemo(() => {
    if (symbolMetadata) return symbolMetadata;
    // The table stores BRK.B; the rest of the app writes BRK-B.
    return metadataRows.find((row) => sameSymbol(row.symbol, symbol)) ?? null;
  }, [symbolMetadata, metadataRows, symbol]);

  const currentIndustryLabel = currentMetadata
    ? currentMetadata.industryGroup || currentMetadata.industry_group || currentMetadata.sector
    : null;
  const currentStyleFactors = currentMetadata?.styleFactors || currentMetadata?.style_factors || [];
  const currentPrototypeScore = currentMetadata?.prototypeScore ?? currentMetadata?.prototype_score ?? null;
  const currentIpoYear = currentMetadata?.ipo_year ?? currentMetadata?.ipoYear ?? null;

  const filteredMetadata = useMemo(() => {
    return metadataRows
      .filter((row) => {
        if (metadataSymbolFilter && row.symbol !== metadataSymbolFilter) return false;
        if (ipoYearMin && row.ipo_year && row.ipo_year < ipoYearMin) {
          return false;
        }
        if (facetFilters.sector && row.sector !== facetFilters.sector) return false;
        if (facetFilters.region && row.region !== facetFilters.region) return false;
        if (!matchesMarketCapBucket(row.marketCapBucket ?? row.market_cap_bucket, facetFilters.marketCapBucket)) return false;
        if (facetFilters.riskBucket && (row.riskBucket ?? row.risk_bucket) !== facetFilters.riskBucket) return false;
        if (facetFilters.styleFactor && !(row.styleFactors || row.style_factors || []).includes(facetFilters.styleFactor)) return false;
        return true;
      })
      .sort((a, b) => (b.ipo_year ?? 0) - (a.ipo_year ?? 0));
  }, [facetFilters, ipoYearMin, metadataRows, metadataSymbolFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredMetadata.length / ITEMS_PER_PAGE));
  const safePage = Math.min(metadataPage, totalPages);
  const visibleMetadata = filteredMetadata.slice(0, safePage * ITEMS_PER_PAGE);

  useEffect(() => {
    setMetadataPage(1);
  }, [facetFilters, ipoYearMin, metadataRows, metadataSymbolFilter]);

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 className="text-lg font-semibold text-white">Metadata Explorer</h3>
            <p className="text-xs text-zinc-400">
              Rule-based regions, faceted tags, IPO-year filtering, and search across symbols/names.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <IpoYearSlider value={ipoYearMin} onCommit={setIpoYearMin} />
            <label className="text-xs uppercase tracking-wide text-zinc-400">
              Sector
              <select
                value={facetFilters.sector}
                onChange={(event) => setFacetFilters((prev) => ({ ...prev, sector: event.target.value }))}
                className="mt-1 w-40 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
              >
                <option value="">All</option>
                {(metadataFacets?.sector ?? []).map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs uppercase tracking-wide text-zinc-400">
              Region
              <select
                value={facetFilters.region}
                onChange={(event) => setFacetFilters((prev) => ({ ...prev, region: event.target.value }))}
                className="mt-1 w-32 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
              >
                <option value="">All</option>
                {(metadataFacets?.region ?? []).map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs uppercase tracking-wide text-zinc-400">
              Market Cap
              <select
                value={facetFilters.marketCapBucket}
                onChange={(event) => setFacetFilters((prev) => ({ ...prev, marketCapBucket: event.target.value }))}
                className="mt-1 w-44 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
              >
                <option value="">All Market Caps</option>
                <option value="large">Large Cap (&gt;$10B)</option>
                <option value="mid">Mid Cap ($2B–$10B)</option>
                <option value="small">Small Cap (&lt;$2B)</option>
              </select>
            </label>
            <label className="text-xs uppercase tracking-wide text-zinc-400">
              Risk Bucket
              <select
                value={facetFilters.riskBucket}
                onChange={(event) => setFacetFilters((prev) => ({ ...prev, riskBucket: event.target.value }))}
                className="mt-1 w-40 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
              >
                <option value="">All</option>
                {(metadataFacets?.risk_bucket ?? metadataFacets?.riskBucket ?? []).map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs uppercase tracking-wide text-zinc-400">
              Style Factor
              <select
                value={facetFilters.styleFactor}
                onChange={(event) => setFacetFilters((prev) => ({ ...prev, styleFactor: event.target.value }))}
                className="mt-1 w-40 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
              >
                <option value="">All</option>
                {(metadataFacets?.style_factors ?? metadataFacets?.styleFactors ?? []).map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {metadataError ? (
          <p className="mt-3 rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
            {metadataError}
          </p>
        ) : null}

        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
            <p className="text-xs uppercase tracking-wide text-zinc-400">Current Symbol</p>
            {currentMetadata ? (
              <div className="mt-2 space-y-1 text-sm text-zinc-200">
                <p className="text-lg font-semibold text-white">{currentMetadata.symbol}</p>
                <p className="text-zinc-400">{currentIndustryLabel} · {currentMetadata.region}</p>
                <p className="text-zinc-300">
                  IPO Year: <span className="font-semibold text-zinc-100">{currentIpoYear ?? '--'}</span>
                </p>
                {currentPrototypeScore != null ? (
                  <p className="text-zinc-300">
                    Prototype score: <span className="font-semibold text-zinc-100">{Number(currentPrototypeScore).toFixed(2)}</span>
                  </p>
                ) : null}
                <p className="text-xs text-zinc-400">
                  {currentMetadata.evidence}
                </p>
                {currentStyleFactors.length ? (
                  <p className="text-xs text-zinc-500">Style: {currentStyleFactors.join(', ')}</p>
                ) : null}
              </div>
            ) : metadataLoading ? (
              <p className="mt-2 text-sm text-zinc-400">Loading metadata…</p>
            ) : (
              <p className="mt-2 text-sm text-zinc-400">
                No metadata available for {symbol}. Use the Add Single Ticker form below to seed it.
              </p>
            )}
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
            <p className="text-xs uppercase tracking-wide text-zinc-400">Facet Summary</p>
            <ul className="mt-2 space-y-1 text-sm text-zinc-300">
              <li className="flex items-center gap-2">
                <span>Symbol → {metadataSymbolFilter || 'Any'}</span>
                {metadataSymbolFilter ? (
                  <button
                    type="button"
                    onClick={() => setMetadataSymbolFilter('')}
                    className="text-xs font-semibold text-amber-300 underline-offset-2 hover:underline"
                  >
                    Clear
                  </button>
                ) : null}
              </li>
            <li>Sector → {facetFilters.sector || 'Any'}</li>
            <li>Region → {facetFilters.region || 'Any'}</li>
              <li>Risk → {facetFilters.riskBucket || 'Any'}</li>
              <li>Style → {facetFilters.styleFactor || 'Any'}</li>
              <li>IPO Year ≥ {ipoYearMin}</li>
              <li>Matches → {filteredMetadata.length}</li>
            </ul>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
            <p className="text-xs uppercase tracking-wide text-zinc-400">Faceted Retrieval Examples</p>
            <ul className="mt-2 space-y-2 text-sm text-zinc-300">
              <li className="rounded-lg border border-zinc-800 bg-zinc-900/80 p-2">US · High Vol · Momentum → AI-adjacent semis</li>
              <li className="rounded-lg border border-zinc-800 bg-zinc-900/80 p-2">EU · Growth → Lithography prototype</li>
              <li className="rounded-lg border border-zinc-800 bg-zinc-900/80 p-2">Mega Cap · Low Vol → Core software</li>
            </ul>
          </div>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
            <p className="text-xs uppercase tracking-wide text-zinc-400">Add Single Ticker</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                placeholder="Symbol (required)"
                value={newTicker.symbol}
                onChange={(e) => setNewTicker((prev) => ({ ...prev, symbol: e.target.value }))}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
              />
              <input
                type="text"
                placeholder="Name"
                value={newTicker.name}
                onChange={(e) => setNewTicker((prev) => ({ ...prev, name: e.target.value }))}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
              />
              <input
                type="text"
                placeholder="Sector"
                value={newTicker.sector}
                onChange={(e) => setNewTicker((prev) => ({ ...prev, sector: e.target.value }))}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
              />
              <input
                type="text"
                placeholder="Region"
                value={newTicker.region}
                onChange={(e) => setNewTicker((prev) => ({ ...prev, region: e.target.value }))}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
              />
              <input
                type="number"
                placeholder="IPO Year"
                value={newTicker.ipoYear}
                onChange={(e) => setNewTicker((prev) => ({ ...prev, ipoYear: e.target.value }))}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
              />
            </div>
            <button
              type="button"
              onClick={async () => {
                setMetadataActionStatus(null);
                if (!newTicker.symbol.trim()) {
                  setMetadataActionStatus({ type: 'error', text: 'Symbol is required to add a ticker.' });
                  setTimeout(() => setMetadataActionStatus(null), 4000);
                  return;
                }
                try {
                  await upsertMetadataRow({
                    symbol: newTicker.symbol,
                    name: newTicker.name || undefined,
                    sector: newTicker.sector || undefined,
                    region: newTicker.region || undefined,
                    ipo_year: newTicker.ipoYear ? Number(newTicker.ipoYear) : undefined,
                  }, accessToken);
                  setMetadataActionStatus({ type: 'success', text: `Saved ${newTicker.symbol.toUpperCase()}.` });
                  setTimeout(() => setMetadataActionStatus(null), 4000);
                  setNewTicker({ symbol: '', name: '', sector: '', region: '', ipoYear: '' });
                  const payload = await getMetadata();
                  setMetadataRows(payload?.rows ?? []);
                  setMetadataFacets(payload?.facets ?? null);
                } catch (err) {
                  setMetadataActionStatus({ type: 'error', text: err instanceof Error ? err.message : 'Unable to add ticker.' });
                  setTimeout(() => setMetadataActionStatus(null), 4000);
                }
              }}
              className="mt-3 rounded-lg bg-amber-400 px-3 py-2 text-sm font-semibold text-zinc-900 transition hover:bg-amber-300"
            >
              Add Ticker
            </button>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
            <p className="text-xs font-medium text-zinc-400">Upload CSV <span className="font-normal text-zinc-500">(columns: symbol, name, sector, region, ipo_year)</span></p>
            <input
              ref={csvFileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                try {
                  const text = await file.text();
                  setCsvText(text);
                  setMetadataActionStatus({ type: 'success', text: `Loaded ${file.name}. Review and click Upload CSV to save.` });
                  setTimeout(() => setMetadataActionStatus(null), 4000);
                } catch {
                  setMetadataActionStatus({ type: 'error', text: 'Unable to read CSV file. Try again or paste the contents.' });
                  setTimeout(() => setMetadataActionStatus(null), 4000);
                } finally {
                  event.target.value = '';
                }
              }}
            />
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => csvFileInputRef.current?.click()}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-semibold text-zinc-100 transition hover:border-amber-400 hover:text-amber-200"
              >
                Choose CSV File
              </button>
              <span className="text-xs text-zinc-400">or paste CSV text below.</span>
            </div>
            <textarea
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              rows={6}
              placeholder="symbol,name,sector,region,ipo_year&#10;AAPL,Apple Inc.,Technology,US,1980"
              className="mt-2 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25"
            />
            <button
              type="button"
              onClick={async () => {
                setMetadataActionStatus(null);
                if (!csvText.trim()) {
                  setMetadataActionStatus({ type: 'error', text: 'Choose a CSV file or paste CSV text before uploading.' });
                  setTimeout(() => setMetadataActionStatus(null), 4000);
                  return;
                }
                setMetadataUploading(true);
                setMetadataActionStatus({ type: 'info', text: 'Uploading…' });
                try {
                  await uploadMetadataCsv(csvText, accessToken);
                  setMetadataActionStatus({ type: 'success', text: 'CSV uploaded and saved.' });
                  setTimeout(() => setMetadataActionStatus(null), 4000);
                  setCsvText('');
                  const payload = await getMetadata();
                  setMetadataRows(payload?.rows ?? []);
                  setMetadataFacets(payload?.facets ?? null);
                } catch (err) {
                  setMetadataActionStatus({ type: 'error', text: err instanceof Error ? err.message : 'Unable to upload CSV.' });
                  setTimeout(() => setMetadataActionStatus(null), 4000);
                } finally {
                  setMetadataUploading(false);
                }
              }}
              disabled={metadataUploading}
              className="mt-3 rounded-lg border border-amber-400/50 bg-amber-400/10 px-3 py-2 text-sm font-semibold text-amber-200 transition hover:border-amber-400 hover:bg-amber-400/20"
            >
              {metadataUploading ? 'Uploading…' : 'Upload CSV'}
            </button>
          </div>
        </div>

        {metadataActionStatus ? (
          <p className={`mt-3 text-sm ${metadataActionStatus.type === 'success' ? 'text-emerald-300' : metadataActionStatus.type === 'error' ? 'text-red-300' : 'text-zinc-400'}`}>
            {metadataActionStatus.text}
          </p>
        ) : null}

        <div className="mt-4 overflow-x-auto rounded-xl border border-zinc-800">
          <table className="min-w-full divide-y divide-zinc-800 text-sm text-zinc-200">
            <thead className="bg-zinc-900/60 text-xs uppercase tracking-wide text-zinc-400">
              <tr>
                <th className="px-4 py-2 text-left">Symbol</th>
                <th className="px-4 py-2 text-left">Sector</th>
                <th className="px-4 py-2 text-left">Region</th>
                <th className="px-4 py-2 text-left">IPO Year</th>
                <th className="px-4 py-2 text-left">Prototype</th>
                <th className="px-4 py-2 text-left">Risk</th>
                <th className="px-4 py-2 text-left">Style</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {metadataLoading ? (
                <tr>
                  <td colSpan="7" className="px-4 py-3 text-zinc-400">Loading metadata…</td>
                </tr>
              ) : filteredMetadata.length === 0 ? (
                <tr>
                  <td colSpan="7" className="px-4 py-3 text-zinc-500">No tickers match the current facet selection.</td>
                </tr>
              ) : (
                visibleMetadata.map((row) => {
                  const isActive = sameSymbol(row.symbol, symbol) || row.symbol === metadataSymbolFilter;
                  return (
                    <tr
                      key={row.symbol}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        onSelectSymbol(row.symbol);
                        setMetadataSymbolFilter(row.symbol);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onSelectSymbol(row.symbol);
                          setMetadataSymbolFilter(row.symbol);
                        }
                      }}
                      className={`${isActive ? 'bg-amber-400/10' : ''} cursor-pointer transition hover:bg-amber-400/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60`}
                    >
                    <td className="px-4 py-2 font-semibold text-white">{row.symbol}</td>
                    <td className="px-4 py-2 text-zinc-300">{row.industryGroup || row.industry_group || row.sector}</td>
                    <td className="px-4 py-2 text-zinc-300">{row.region}</td>
                    <td className="px-4 py-2 text-zinc-300">{row.ipo_year ?? row.ipoYear ?? '--'}</td>
                    <td className="px-4 py-2 text-zinc-300">
                      {row.prototypeScore != null
                        ? row.prototypeScore.toFixed(2)
                        : row.prototype_score != null
                          ? Number(row.prototype_score).toFixed(2)
                          : '--'}
                    </td>
                    <td className="px-4 py-2">{row.riskBucket || row.risk_bucket}</td>
                    <td className="px-4 py-2 text-zinc-300">{(row.styleFactors || row.style_factors || []).join(', ')}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-zinc-400">
          <span>
            Showing {Math.min(visibleMetadata.length, filteredMetadata.length)} of {filteredMetadata.length} tickers
            {totalPages > 1 ? ` · Page ${safePage}/${totalPages}` : ''}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMetadataPage((prev) => Math.max(1, prev - 1))}
              disabled={safePage <= 1}
              className="rounded-lg border border-zinc-700 px-3 py-1 text-xs font-semibold text-zinc-200 transition hover:border-amber-400 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Prev
            </button>
            <button
              type="button"
              onClick={() => setMetadataPage((prev) => Math.min(totalPages, prev + 1))}
              disabled={safePage >= totalPages}
              className="rounded-lg border border-zinc-700 px-3 py-1 text-xs font-semibold text-zinc-200 transition hover:border-amber-400 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
