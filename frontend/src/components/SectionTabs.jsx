import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { nextTab } from '../utils/dashboardState';
import { FOCUS } from '../utils/ui';

const ITEM = `flex min-h-10 shrink-0 items-center border-b-2 px-2.5 text-sm transition focus-visible:-outline-offset-2 ${FOCUS}`;
const PLAIN = 'border-transparent text-zinc-300 hover:text-zinc-50';

/** The sections of the dashboard. On a phone the row scrolls sideways and keeps the open section in view. */
export default function SectionTabs({ tabs, active, onChange }) {
  const rowRef = useRef(null);
  useEffect(() => {
    const row = rowRef.current;
    const tab = document.getElementById(`tab-${active}`);
    // Moves the row only. scrollIntoView could move the page as well.
    row.scrollTo({ left: tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2 });
  }, [active]);

  // Arrow keys move along the row; Enter or Space opens the section, because opening one can load data.
  const onKeyDown = (event) => {
    const target = nextTab(tabs, event.target.id.slice('tab-'.length), event.key);
    if (!target) return;
    event.preventDefault();
    document.getElementById(`tab-${target}`).focus();
  };

  return (
    <div ref={rowRef} className="relative mx-auto flex max-w-7xl gap-1 overflow-x-auto px-3">
      <div role="tablist" aria-label="Sections" onKeyDown={onKeyDown} className="flex shrink-0 gap-1">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            id={`tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={tab.id === active}
            aria-controls={tab.id === active ? `panel-${tab.id}` : undefined}
            tabIndex={tab.id === active ? 0 : -1}
            onClick={() => onChange(tab.id)}
            className={`${ITEM} ${tab.id === active ? 'border-amber-400 font-medium text-zinc-50' : PLAIN}`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <Link to="/research" className={`${ITEM} ${PLAIN}`}>Research</Link>
    </div>
  );
}

/** The content of one section. */
export function SectionPanel({ id, ...props }) {
  return <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} {...props} />;
}
