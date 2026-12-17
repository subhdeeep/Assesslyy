import React from 'react';
import { clearAssesslySession } from '../utils/client-session.js';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error) {
    if (import.meta.env.DEV) console.error('Assessly frontend error:', error?.name || 'UnknownError');
  }

  handleReload = () => window.location.reload();
  handleClearSession = () => {
    clearAssesslySession(sessionStorage);
    clearAssesslySession(localStorage);
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <div className="fatal-error-page">
        <div className="fatal-error-card glass-panel">
          <div className="fatal-error-mark">!</div>
          <div className="eyebrow">Application error</div>
          <h1>Assessly could not load this screen.</h1>
          <p>Reload the page to try again. If the problem continues, contact support.</p>
          <div className="modal-actions">
            <button className="btn btn-primary" onClick={this.handleReload}>Reload</button>
            <button className="btn btn-secondary" onClick={this.handleClearSession}>Clear local session</button>
          </div>
        </div>
      </div>
    );
  }
}
