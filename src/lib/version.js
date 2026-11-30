// Planner version check. A tab left open across an update keeps running the old code
// (it once saved auto-posts the old way, so the Story went out as the full reel). The
// running version is APP_VERSION; public/version.json holds the published one. Bump BOTH
// together on every release (DATA-SYNC.md §5g).

import { useState, useEffect } from 'preact/hooks';

export const APP_VERSION = '2026-11-30.1';

// The published version, read fresh (no cache). null if it can't be read (offline).
export async function liveVersion() {
  try {
    const r = await fetch(`./public/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return null;
    return String((await r.json()).version || '') || null;
  } catch (e) { return null; }
}

// true when a newer planner is live than the one running in this tab.
export async function isOutdated() {
  const v = await liveVersion();
  return !!v && v !== APP_VERSION;
}

// Checks every 5 minutes and whenever the tab comes back into view.
export function useUpdateAvailable() {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = async () => { if (alive && (await isOutdated())) setStale(true); };
    check();
    const t = setInterval(check, 5 * 60 * 1000);
    const onVis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
  }, []);
  return stale;
}
