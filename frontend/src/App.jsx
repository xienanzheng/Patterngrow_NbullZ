import { Component } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import AuthForm from './components/AuthForm';
import Dashboard from './components/Dashboard';
import MarketResearchPage from './components/MarketResearchPage';
import { useSupabaseAuth } from './hooks/useSupabaseAuth';
import { DASHBOARD_PATH, returnUrl } from './utils/dashboardState';

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    console.error('Uncaught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-zinc-950 px-6 text-zinc-200">
          <div className="flex flex-col items-center gap-4 text-center">
            <p className="text-sm text-zinc-400">Something went wrong. Please refresh the page.</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
            >
              Reload
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950 text-zinc-400">
      <div className="flex flex-col items-center gap-2">
        <span className="h-3 w-3 animate-pulse rounded-full bg-amber-400" />
        <p className="text-sm text-zinc-400">Loading session…</p>
      </div>
    </div>
  );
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
        <Routes>
        <Route path="/research" element={<MarketResearchPage />} />
        <Route path="/login" element={<AuthForm user={user} loading={loading} />} />
        <Route
          path="/dashboard"
          element={
            user ? (
              <Dashboard user={user} session={session} onSignOut={signOut} />
            ) : (
              <SignInFirst />
            )
          }
        />
        <Route path="*" element={<Navigate to={user ? '/dashboard' : '/research'} replace />} />
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  );
}

export default App;
