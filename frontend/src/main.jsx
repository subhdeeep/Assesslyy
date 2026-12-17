import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './pwa.css';
import { AuthProvider } from './context/AuthContext';

// Capture the install event before authenticated screens mount.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    window.__assesslyInstallPrompt = event;
    window.dispatchEvent(new Event('assessly-install-available'));
  });
}

// Register only the production service worker; Vite development stays unmodified.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .catch((error) => console.warn('Assessly offline support could not be enabled:', error));
  });
}
createRoot(document.getElementById('root')).render(<React.StrictMode><AuthProvider><App/></AuthProvider></React.StrictMode>);
