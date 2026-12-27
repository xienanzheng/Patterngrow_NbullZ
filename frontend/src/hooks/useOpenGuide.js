import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { loadOpenGuide, saveOpenGuide } from '../utils/brokerGuides';

/**
 * [guide, open, close]: the guide that is open, as { id, answer }, or null. It has a place of its own in the history of the
 * browser, so that Back leaves the guide and not the site. After a reload, or a visit to the broker's page, it opens again.
 */
export function useOpenGuide() {
  const { pathname, search, state, key } = useLocation();
  const cameBy = useNavigationType();
  const navigate = useNavigate();
  const inHistory = state?.guide ?? null;
  const [guide, setGuide] = useState(() => inHistory ?? loadOpenGuide());
  useEffect(() => saveOpenGuide(guide), [guide]);

  const open = useCallback((next) => {
    setGuide(next);
    navigate(`${pathname}${search}`, { state: { guide: next } });
  }, [navigate, pathname, search]);

  // Only Back and Forward decide what is open. A new address, such as that of another tab, leaves the guide where it is.
  const seen = useRef(null); // the place in the history that was looked at last
  useEffect(() => {
    if (seen.current === key) return;
    const isFirst = seen.current === null;
    seen.current = key;
    if (!isFirst && cameBy === 'POP') setGuide(inHistory);
    if (isFirst && guide && !inHistory) open(guide);
  }, [key, cameBy, inHistory, guide, open]);

  const close = () => {
    if (inHistory) navigate(-1);
    else setGuide(null);
  };
  return [guide, open, close];
}
