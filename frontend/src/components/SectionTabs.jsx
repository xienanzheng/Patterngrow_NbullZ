import { useEffect, useRef, useState } from 'react';
import { nextTab } from '../utils/dashboardState';
import { FOCUS } from '../utils/ui';

export const TAB = `flex min-h-10 shrink-0 items-center border-b-2 px-2.5 text-sm transition focus-visible:-outline-offset-2 ${FOCUS}`;
export const PLAIN_TAB = 'border-transparent text-zinc-300 hover:text-zinc-50';

// While more follow on the right, the row fades out there. The scroll padding keeps a link that gets the focus out of the fade.
const FADE = 'scroll-pr-12 [mask-image:linear-gradient(to_left,transparent,black_3rem)]';

/**
 * The sections of a page. On a phone the row scrolls sideways and keeps the open section in view.
 * Links to other pages go in as children, after the tabs.
 */
export default function SectionTabs({ tabs, active, onChange, children }) {
  const rowRef = useRef(null);
  /** Brings a tab to the middle of the row, and gives it. */
  const center = (id) => {
    const row = rowRef.current;
    const tab = document.getElementById(`tab-${id}`);
    // Moves the row only. scrollIntoView could move the page as well.
    row.scrollTo({ left: tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2 });
    return tab;
  };
  useEffect(() => { center(active); }, [active]);

  const [hasMore, setHasMore] = useState(false);
  const look = () => {
    const row = rowRef.current;
    setHasMore(row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
  };
  useEffect(() => {
    look();
    window.addEventListener('resize', look);
    return () => window.removeEventListener('resize', look);
  }, []);

  // Arrow keys move along the row; Enter or Space opens the section, because opening one can load data.
  const onKeyDown = (event) => {
    const target = nextTab(tabs, event.target.id.slice('tab-'.length), event.key);
    if (!target) return;
    event.preventDefault();
    center(target).focus();
  };

  return (
    <div ref={rowRef} onScroll={look} className={`relative mx-auto flex max-w-7xl gap-1 overflow-x-auto px-3 ${hasMore ? FADE : ''}`}>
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
            className={`${TAB} ${tab.id === active ? 'border-amber-400 font-medium text-zinc-50' : PLAIN_TAB}`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

/** The content of one section. */
export function SectionPanel({ id, ...props }) {
  return <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} {...props} />;
}
