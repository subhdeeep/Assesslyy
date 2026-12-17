import { useEffect, useState } from 'react';
import { Download, Share } from 'lucide-react';

function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function isAppleMobile() {
  const ua = window.navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
}

export default function InstallAppButton() {
  const [installPrompt, setInstallPrompt] = useState(() => window.__assesslyInstallPrompt || null);
  const [showIosHelp, setShowIosHelp] = useState(false);
  const [installed, setInstalled] = useState(isStandalone);
  const [isIos, setIsIos] = useState(false);

  useEffect(() => {
    setIsIos(isAppleMobile());
    const onBeforeInstall = () => {
      setInstallPrompt(window.__assesslyInstallPrompt || null);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallPrompt(null);
    };
    const onDisplayMode = () => setInstalled(isStandalone());

    window.addEventListener('assessly-install-available', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    const media = window.matchMedia?.('(display-mode: standalone)');
    media?.addEventListener?.('change', onDisplayMode);

    return () => {
      window.removeEventListener('assessly-install-available', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
      media?.removeEventListener?.('change', onDisplayMode);
    };
  }, []);

  if (installed || (!installPrompt && !isIos)) return null;

  const install = async () => {
    if (isIos && !installPrompt) {
      setShowIosHelp(true);
      return;
    }
    if (!installPrompt) return;
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice?.outcome === 'accepted') setInstalled(true);
    } finally {
      setInstallPrompt(null);
      window.__assesslyInstallPrompt = null;
    }
  };

  return (
    <>
      <button
        type="button"
        className="icon-btn install-app-trigger"
        onClick={install}
        aria-label="Install Assessly app"
        title="Install Assessly app"
      >
        <Download size={17} />
      </button>

      {showIosHelp && (
        <div className="install-app-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setShowIosHelp(false)}>
          <section className="install-app-dialog" role="dialog" aria-modal="true" aria-labelledby="install-app-title">
            <button className="install-app-close" type="button" onClick={() => setShowIosHelp(false)} aria-label="Close">×</button>
            <div className="install-app-logo">✦</div>
            <h2 id="install-app-title">Install Assessly</h2>
            <p>To add Assessly to your iPhone or iPad home screen:</p>
            <ol>
              <li>Open this website in Safari.</li>
              <li>Tap the <Share size={14} aria-hidden="true"/> Share button.</li>
              <li>Select <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li>
            </ol>
            <button type="button" className="btn btn-primary install-app-done" onClick={() => setShowIosHelp(false)}>Got it</button>
          </section>
        </div>
      )}
    </>
  );
}
