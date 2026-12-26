import SymbolSearch from './SymbolSearch';

/** The top of every page: name, search, what `actions` adds on the right, and the tabs as children. */
export default function PageHeader({ recents, onSelect, actions, children }) {
  return (
    <header className="z-20 border-b border-zinc-800 bg-zinc-950 sm:sticky sm:top-0">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
        <p className="text-base font-semibold text-zinc-100">Patterngrow</p>
        <div className="order-last w-full sm:order-none sm:w-auto sm:max-w-md sm:flex-1">
          <SymbolSearch shortcut recents={recents} onSelect={onSelect} />
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-3">{actions}</div>
      </div>
      {children}
    </header>
  );
}
