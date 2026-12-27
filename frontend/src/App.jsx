import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import AuthForm from './components/AuthForm';
import ErrorBoundary from './components/ErrorBoundary';
import { useSupabaseAuth } from './hooks/useSupabaseAuth';
import { DASHBOARD_PATH, returnUrl } from './utils/dashboardState';

// Each page is its own download, so signing in does not wait for the charts.
const Dashboard = lazy(() => import('./components/Dashboard'));
const MarketResearchPage = lazy(() => import('./components/MarketResearchPage'));

function LoadingScreen() {
  return <p role="status" className="flex min-h-screen items-center justify-center bg-zinc-950 text-sm text-zinc-300">Loading…</p>;
}

// The symbol and range of the link stay in the address, so that signing in opens them.
function SignInFirst() {
  const { search } = useLocation();
  return <Navigate to={returnUrl(search).replace(DASHBOARD_PATH, '/login')} replace />;
}

function App() {
  const { user, session, loading, signOut } = useSupabaseAuth();

  if (loading) {
    return <LoadingScreen />;
  }

  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Suspense fallback={<LoadingScreen />}>
          <Routes>
            <Route path="/research" element={<MarketResearchPage />} />
            <Route path="/login" element={<AuthForm user={user} loading={loading} />} />
            <Route path="/dashboard" element={user ? <Dashboard key={user.id} user={user} session={session} onSignOut={signOut} /> : <SignInFirst />} />
            <Route path="*" element={<Navigate to={user ? '/dashboard' : '/research'} replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </ErrorBoundary>
  );
}

export default App;
