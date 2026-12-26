// Mirrors the Python PKCE redirect handling from analytics_backend/app.py
// by exchanging OAuth codes for a Supabase session inside the browser.

import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { DASHBOARD_PATH, takeReturn } from '../utils/dashboardState';

let pendingCodeExchange = null;

function exchangeCodeOnce(code) {
  if (!pendingCodeExchange) {
    pendingCodeExchange = supabase.auth.exchangeCodeForSession(code)
      .finally(() => {
        pendingCodeExchange = null;
      });
  }
  return pendingCodeExchange;
}

/**
 * Handles Supabase PKCE redirects by extracting the auth code from the URL,
 * asking Supabase to exchange it for a session, and finally cleaning up the query string.
 * This keeps the React client aligned with the previous Streamlit implementation.
 */
export function useSupabasePkceRedirect() {
  const [loading, setLoading] = useState(() => {
    if (!supabase || typeof window === 'undefined') return false;
    const params = new URL(window.location.href).searchParams;
    return params.has('code') || params.has('error_description');
  });

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const url = new URL(window.location.href);
    const code = url.searchParams.get('code');
    const hasError = url.searchParams.has('error_description');

    if (!code && !hasError) {
      setLoading(false);
      return undefined;
    }

    let cancelled = false;

    const exchangeSession = async () => {
      try {
        if (code && supabase) {
          const { error } = await exchangeCodeOnce(code);
          if (error) {
            console.error('Supabase PKCE exchange failed', error);
          }
        }
      } catch (err) {
        console.error('Supabase PKCE exchange threw', err);
      } finally {
        if (!cancelled) {
          ['code', 'state', 'error', 'error_description'].forEach((param) => url.searchParams.delete(param));
          const newSearch = url.searchParams.toString();
          // Also after a failed sign-in: the login page then still knows where to go.
          const cleanUrl = url.pathname === DASHBOARD_PATH && !newSearch
            ? takeReturn() : `${url.pathname}${newSearch ? `?${newSearch}` : ''}${url.hash}`;
          window.history.replaceState({}, document.title, cleanUrl);
          setLoading(false);
        }
      }
    };

    exchangeSession();
    return () => {
      cancelled = true;
    };
  }, []);

  return loading;
}
