import { Component } from 'react';
import { BUTTON, PRIMARY } from '../utils/ui';

/** Catches what goes wrong while drawing. With `section`, only that part of the page is replaced. */
export default class ErrorBoundary extends Component {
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
    if (!this.state.hasError) return this.props.children;
    const reload = () => window.location.reload();
    // A new version of the site can remove the files of the one that is open, so a reload is what helps.
    if (this.props.section) {
      return (
        <div role="alert" className="text-sm text-zinc-300">
          <p>This part of the page could not be loaded. Reload the page to get it back.</p>
          <button type="button" onClick={reload} className={`mt-2 ${BUTTON}`}>Reload</button>
        </div>
      );
    }
    return (
      <div role="alert" className="flex min-h-screen flex-col items-center justify-center gap-4 bg-zinc-950 px-6 text-center text-sm text-zinc-300">
        <p>The page stopped working. Reload it to continue.</p>
        <button type="button" onClick={reload} className={PRIMARY}>Reload</button>
      </div>
    );
  }
}
