-- Apply in the Supabase SQL editor. Safe to run twice.
-- The table was filled with ^SPY and ^QQQ, which have no prices. The funds are SPY and QQQ.
-- Where the plain ticker already has a row, that row stays and the one with ^ is removed.

BEGIN;

UPDATE public.ticker_metadata AS old
SET symbol = substr(old.symbol, 2)
WHERE old.symbol IN ('^SPY', '^QQQ')
  AND NOT EXISTS (SELECT 1 FROM public.ticker_metadata AS kept WHERE kept.symbol = substr(old.symbol, 2));

DELETE FROM public.ticker_metadata WHERE symbol IN ('^SPY', '^QQQ');

COMMIT;
