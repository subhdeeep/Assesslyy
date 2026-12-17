import { useEffect, useState } from 'react';

const HISTORY_INDEX = '__assesslyHistoryIndex';

let navigationGuard = null;
let currentIndex = 0;
let lastKnownPath = typeof window === 'undefined' ? '/' : pathToPage();
let restoringBlockedPop = false;
let bypassNextPop = false;

if (typeof window !== 'undefined') {
  const stateIndex = window.history.state?.[HISTORY_INDEX];
  if (Number.isInteger(stateIndex)) {
    currentIndex = stateIndex;
  } else {
    window.history.replaceState({ ...(window.history.state || {}), [HISTORY_INDEX]: currentIndex }, '', window.location.href);
  }

  window.addEventListener('popstate', handlePopState);
}

export function pathToPage(path = window.location.pathname) {
  const clean = path.replace(/\/+$/, '') || '/';
  return clean;
}

function dispatchRouteChange() {
  window.dispatchEvent(new Event('assessly:navigate'));
}

function rawNavigate(path) {
  const next = pathToPage(path);
  if (next === pathToPage()) return;

  currentIndex += 1;
  window.history.pushState({ ...(window.history.state || {}), [HISTORY_INDEX]: currentIndex }, '', next);
  lastKnownPath = next;
  dispatchRouteChange();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function guardIsDirty() {
  try {
    return Boolean(navigationGuard?.isDirty());
  } catch {
    return false;
  }
}

function acceptPopState(event) {
  const next = pathToPage();
  const stateIndex = event.state?.[HISTORY_INDEX];
  if (Number.isInteger(stateIndex)) {
    currentIndex = stateIndex;
  } else {
    currentIndex -= 1;
    window.history.replaceState({ ...(event.state || {}), [HISTORY_INDEX]: currentIndex }, '', window.location.href);
  }
  lastKnownPath = next;
  dispatchRouteChange();
}

function handlePopState(event) {
  const next = pathToPage();

  if (restoringBlockedPop) {
    restoringBlockedPop = false;
    const restoredIndex = event.state?.[HISTORY_INDEX];
    if (Number.isInteger(restoredIndex)) currentIndex = restoredIndex;
    lastKnownPath = next;
    return;
  }

  if (bypassNextPop) {
    bypassNextPop = false;
    acceptPopState(event);
    return;
  }

  if (!navigationGuard || !guardIsDirty() || next === lastKnownPath) {
    acceptPopState(event);
    return;
  }

  const fromPath = lastKnownPath;
  const fromIndex = currentIndex;
  const targetIndex = event.state?.[HISTORY_INDEX];
  const delta = Number.isInteger(targetIndex) ? targetIndex - fromIndex : null;

  navigationGuard.onBlock(() => {
    bypassNextPop = true;
    if (delta !== null && delta !== 0) {
      window.history.go(delta);
    } else {
      // The destination was outside this router's indexed history. We restore
      // the current URL with a new entry, then return to the original target.
      window.history.go(-1);
    }
  }, { type: 'history', from: fromPath, to: next });

  if (delta !== null && delta !== 0) {
    restoringBlockedPop = true;
    window.history.go(-delta);
  } else {
    // Existing browser entries may not have router state. Pushing the prior
    // URL restores the page without losing the original destination behind it.
    window.history.pushState({ ...(window.history.state || {}), [HISTORY_INDEX]: fromIndex }, '', fromPath);
    lastKnownPath = fromPath;
  }
}

function handleBeforeUnload(event) {
  if (!guardIsDirty()) return;
  event.preventDefault();
  event.returnValue = '';
}

function handleDocumentClick(event) {
  if (!navigationGuard || !guardIsDirty() || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!anchor || anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return;

  let destination;
  try {
    destination = new URL(anchor.href, window.location.href);
  } catch {
    return;
  }
  if (destination.origin !== window.location.origin) return;

  const next = pathToPage(destination.pathname);
  if (next === pathToPage()) return;
  event.preventDefault();
  requestNavigationAction(() => rawNavigate(next), { type: 'link', to: next });
}

export function registerNavigationGuard(guard) {
  navigationGuard = guard;
  window.addEventListener('beforeunload', handleBeforeUnload);
  document.addEventListener('click', handleDocumentClick, true);

  return () => {
    if (navigationGuard !== guard) return;
    navigationGuard = null;
    window.removeEventListener('beforeunload', handleBeforeUnload);
    document.removeEventListener('click', handleDocumentClick, true);
  };
}

export function requestNavigationAction(action, details = { type: 'route' }) {
  if (navigationGuard && guardIsDirty()) {
    navigationGuard.onBlock(action, details);
    return false;
  }
  action();
  return true;
}

export function navigate(path) {
  const next = pathToPage(path);
  if (next === pathToPage()) return;
  requestNavigationAction(() => rawNavigate(next), { type: 'route', to: next });
}

export function useRoute() {
  const [path, setPath] = useState(() => pathToPage());

  useEffect(() => {
    const sync = () => setPath(pathToPage());
    window.addEventListener('assessly:navigate', sync);
    return () => window.removeEventListener('assessly:navigate', sync);
  }, []);

  return path;
}
