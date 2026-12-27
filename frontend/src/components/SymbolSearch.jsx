import { useEffect, useId, useRef, useState } from 'react';
import { searchSymbols } from '../services/api';
import { enterChoice } from '../utils/symbolSearch';
import { FIELD } from '../utils/ui';

const SEARCH_DELAY_MS = 200;
const NONE = [];

/**
 * Finds a stock by ticker or company name and hands its symbol, and its name if known, to `onSelect`.
 * `recents` is offered while the field is empty. With `shortcut`, "/" jumps to the field.
 * With `initialText`, the field starts with the focus and the matches for that text.
 */
export default function SymbolSearch({
  onSelect, recents = NONE, label = 'Search by ticker or company name', placeholder = 'Ticker or company', shortcut = false, initialText = '',
}) {
  const id = useId();
  const inputRef = useRef(null);
  const [text, setText] = useState(initialText);
  const [open, setOpen] = useState(Boolean(initialText));
  const [active, setActive] = useState(-1);
  const [answer, setAnswer] = useState(null); // { query, results }, where results is null when the search failed
  const enterPressed = useRef(false); // before the results had arrived

  const query = text.trim();
  const answered = answer?.query === query;
  // The previous matches stay on screen until the next ones arrive.
  const options = query ? answer?.results ?? NONE : recents;

  const choose = ({ symbol, name }) => {
    setText('');
    setAnswer(null);
    setOpen(false);
    setActive(-1);
    enterPressed.current = false;
    // Closes the on-screen keyboard, which would cover the chart.
    if (window.matchMedia('(pointer: coarse)').matches) inputRef.current?.blur();
    onSelect(symbol, name);
  };
  const chooseRef = useRef(choose);
  useEffect(() => {
    chooseRef.current = choose;
  });

  useEffect(() => {
    if (!query) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      let results = null;
      try {
        results = (await searchSymbols(query, { signal: controller.signal }))?.results ?? [];
      } catch {
        // Shown as "not working" below, never as "no match".
      }
      if (controller.signal.aborted) return;
      setAnswer({ query, results });
      // Without results, Enter still opens what was typed if it can be a ticker.
      const choice = enterPressed.current ? enterChoice({ text: query, results: results ?? NONE }) : {};
      enterPressed.current = false;
      if (choice.symbol) chooseRef.current(choice);
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  // Typing then replaces the text it starts with.
  useEffect(() => {
    if (initialText) inputRef.current.select();
  }, [initialText]);

  useEffect(() => {
    if (!shortcut) return undefined;
    const focusField = (event) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target.closest?.('input, textarea, select, [contenteditable="true"], dialog')) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    document.addEventListener('keydown', focusField);
    return () => document.removeEventListener('keydown', focusField);
  }, [shortcut]);

  const onChange = (event) => {
    setText(event.target.value.replace(/^\s*\//, '')); // the "/" of the shortcut, pressed again inside the field
    setActive(-1);
    setOpen(true);
    enterPressed.current = false;
  };

  const onKeyDown = (event) => {
    if (event.nativeEvent.isComposing) return;
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (!options.length) return;
      setActive((current) => (key === 'ArrowDown' ? (current + 1) % options.length : (current <= 0 ? options.length : current) - 1));
    } else if (key === 'Enter') {
      event.preventDefault();
      if (open && options[active]) {
        choose(options[active]);
        return;
      }
      const choice = enterChoice({ text, results: answered ? answer.results ?? NONE : null, recents });
      if (choice.symbol) choose(choice);
      else enterPressed.current = Boolean(choice.wait);
    } else if (key === 'Escape') {
      if (open) setOpen(false);
      else setText('');
      setActive(-1);
      enterPressed.current = false;
    }
  };

  const message = !query ? ''
    : !answered ? (options.length ? '' : 'Searching…')
      : answer.results == null ? 'Search is not working right now. Type an exact ticker, such as AAPL, and press Enter.'
        : options.length ? '' : `Nothing matches "${query}". Check the spelling or type the exact ticker.`;
  const listed = open && options.length > 0;

  return (
    <div className="relative w-full" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={listed}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={listed && options[active] ? `${id}-${active}` : undefined}
        aria-keyshortcuts={shortcut ? '/' : undefined}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck="false"
        autoFocus={Boolean(initialText)}
        enterKeyHint="go"
        placeholder={placeholder}
        value={text}
        onChange={onChange}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className={FIELD}
      />
      {shortcut && !text && !open ? (
        <kbd aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-zinc-700 px-1.5 font-sans text-xs text-zinc-400 sm:block">/</kbd>
      ) : null}
      <div className={`absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-md border border-zinc-700 bg-zinc-900 shadow-xl ${listed || (open && message) ? '' : 'hidden'}`}>
        {listed && !query ? <p className="px-3 pt-2 text-xs text-zinc-400">Recent</p> : null}
        <ul id={`${id}-list`} role="listbox" aria-label={query ? 'Matches' : 'Recent symbols'}>
          {listed ? options.map((item, index) => (
            <li
              key={item.symbol}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === active}
              // Keeps the field focused, so the list does not close before the click arrives.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(item)}
              className={`flex min-h-10 cursor-pointer items-center gap-3 px-3 text-sm hover:bg-zinc-800 ${index === active ? 'bg-zinc-800 outline outline-1 -outline-offset-1 outline-amber-400' : ''}`}
            >
              <span className="w-20 shrink-0 truncate font-semibold text-zinc-100">{item.symbol}</span>
              <span className="min-w-0 flex-1 truncate text-zinc-300">{item.name ?? ''}</span>
              {item.type ? <span className="shrink-0 text-xs text-zinc-400">{[item.type, item.exchange].filter(Boolean).join(', ')}</span> : null}
            </li>
          )) : null}
        </ul>
        <p role="status" className={message ? 'px-3 py-2.5 text-sm text-zinc-300' : 'sr-only'}>
          {message || (listed && query ? `${options.length} ${options.length === 1 ? 'match' : 'matches'}` : '')}
        </p>
      </div>
    </div>
  );
}
