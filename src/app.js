import { render } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { html } from './lib/html.js';
import { store, isCloud, config } from './lib/store.js';
import { Sidebar } from './components/Sidebar.js';
import { Dashboard } from './features/Dashboard.js';
import { Calendar } from './features/Calendar.js';
import { Fundamental } from './features/Fundamental.js';
import { Analytics } from './features/Analytics.js';
import { AnalyticsDashboard } from './features/AnalyticsDashboard.js';
import { Targets } from './features/Targets.js';
import { ContentModal } from './features/ContentModal.js';
import { Login } from './features/Login.js';
import { Team } from './features/Team.js';
import { ThreadsGuide } from './features/ThreadsGuide.js';
import { InternIdeas } from './features/InternIdeas.js';
import { useUpdateAvailable, isOutdated } from './lib/version.js';
import { syncAllPlatforms } from './features/TikTokConnect.js';
import { Icon } from './components/ui.js';
import { readKV, readKVFresh, writeKV, updateKVEntry } from './lib/kv.js';
import { findPlanMatches, applyPlanMatches, findTrialMatches, applyTrialMatches } from './lib/reconcile.js';
import { initAccounts, setActiveAccount, accountOf, kvKey, kvBase, loadedAccounts, socialAccounts, accountColor, PLATFORM_SHORT } from './lib/account.js';

// "@serigamahq · Threads": the platform is part of the label, since one handle can be on several platforms.
const acctLabel = (a) => '@' + (a.handle || a.display_name) + (PLATFORM_SHORT[a.platform] ? ' · ' + PLATFORM_SHORT[a.platform] : '');

const ROUTES = ['dashboard', 'calendar', 'fundamental', 'overview', 'targets', 'analytics', 'team', 'threads-guide', 'intern-ideas'];
// Pages each team role may open (supabase/team.sql enforces the data side).
const ROLE_ROUTES = { calendar: ['calendar', 'threads-guide', 'intern-ideas'] };

// Planning fields kept per post in app_kv (key `serigama.contentmeta`, map of
// content id -> fields) rather than as columns, so they work without a database
// migration. Merged onto each content on load; split back out on save.
const META_KEY = 'serigama.contentmeta';
const META_FIELDS = ['funnel_stage', 'pillar', 'product', 'assignee', 'hook', 'cta', 'inspo1', 'inspo2', 'trial'];

// Helper so a capture can be written straight to the cloud (and mirrored locally).
// Used when refreshing the manually-pulled Studio figures. `set` takes the exact
// key: use key(base, accountId) for a per-account figure of a non-primary account.
if (typeof window !== 'undefined') {
  window.serigamaCloud = {
    accounts: () => loadedAccounts().map((a) => ({ id: a.id, name: a.display_name || a.handle })),
    key: (base, accountId) => kvKey(base, accountId),
    get: () => store.getKV(),
    set: async (k, v) => { localStorage.setItem(k, v); try { await store.setKV(k, v); return 'ok'; } catch (e) { return 'err: ' + (e.message || e.code || e); } },
    saveStudio: async (rows) => {
      if (!store.client) return 'no-client';
      const { data: { user } } = await store.client.auth.getUser();
      const ids = rows.map((r) => r.external_id);
      await store.client.from('studio_metrics').delete().eq('user_id', user.id).in('external_id', ids);
      const { error } = await store.client.from('studio_metrics').insert(rows.map((r) => ({ ...r, user_id: user.id })));
      return error ? 'err: ' + error.message : 'ok';
    },
  };
}

// Manually-captured figures that used to live only in this browser's localStorage.
// They are now mirrored to Supabase (table app_kv) so they appear on every device.
const KV_KEYS = [
  'serigama.monthly',
  'serigama.goal.views',
  'serigama.audience',
  'serigama.monthlyfollowers',
  'serigama.saves',
  'serigama.newfollowers',
  'serigama.fundamental',
  'serigama.contentmeta',
  'serigama.goals',
  'serigama.reports',
  'serigama.targets',
  'serigama.reels', // Instagram reel extras (written by instagram-sync), keyed by post id
  'serigama.reelsweb', // Instagram per-reel follows / follower split read from instagram.com insights (Thursday capture)
  'serigama.threadsposts', // Threads per-post reposts / quotes / shares (written by threads-sync), keyed by post id
];

// Supabase (app_kv) is the SOURCE OF TRUTH for these manually-captured figures.
// On every load we mirror the cloud value DOWN into localStorage, so every device
// shows the same latest data — and a device holding a stale copy can no longer
// push it up and clobber the cloud. A key the cloud doesn't have yet is seeded
// once from whichever browser first captured it. Writes (a capture, or the goal)
// go to the cloud via setKV, so the cloud always holds the freshest value.
// Runs before the analytics views read localStorage, so values are in place.
// Every account's copy of a key (`<key>@<account id>`, see lib/account.js) is
// mirrored down too; only the primary account's original keys are ever seeded up.
async function syncKV(role = 'owner') {
  if (!isCloud || !store.getKV) return;
  let remote = {};
  try { remote = await store.getKV(); } catch (e) { return; }
  for (const [k, v] of Object.entries(remote)) {
    if (KV_KEYS.includes(kvBase(k)) && localStorage.getItem(k) !== v) localStorage.setItem(k, v);
  }
  if (role === 'calendar') return; // calendar-only logins never seed figures up
  for (const k of KV_KEYS) {
    if (remote[k] == null) {
      const local = localStorage.getItem(k);
      if (local != null) { try { await store.setKV(k, local); } catch (e) { /* keep going */ } }
    }
  }
}
const routeFromHash = () => {
  const r = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
  return ROUTES.includes(r) ? r : 'dashboard';
};

function App() {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState(null);
  const [route, setRoute] = useState(routeFromHash());
  const [all, setData] = useState({ contents: [], accounts: [], accountStats: [], metricsHistory: [], studioMetrics: [] });
  // Calendar moves made in the last minute (id → new date). A data load that was
  // already in flight when a card was dropped would otherwise put it back on screen.
  const recentMoves = useRef(new Map());
  const [accountId, setAccountId] = useState(null); // TikTok account shown (sidebar switcher)
  // Content Calendar scope: 'all' = every account on one calendar, 'account' = the switcher's account.
  const [calScope, setCalScope] = useState(() => { try { return localStorage.getItem('serigama.calScope') === 'all' ? 'all' : 'account'; } catch (e) { return 'account'; } });
  const rememberCalScope = (s) => { setCalScope(s); try { localStorage.setItem('serigama.calScope', s); } catch (e) { /* per-browser preference only */ } };
  const [modal, setModal] = useState(null); // { content, defaultDate, prefill } | null
  const [dataVersion, setDataVersion] = useState(0); // bumps after each load so KV-backed views re-read
  const [loadingData, setLoadingData] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false); // older numbers still downloading (first visit)
  const loadSeq = useRef(0);
  const [pwModal, setPwModal] = useState(false); // "set password" dialog
  // { ownerId, role: 'owner' | 'full' | 'calendar', email } — whose plan this login sees.
  const [team, setTeam] = useState(null);
  const [navOpen, setNavOpen] = useState(false); // phone: slide-out menu
  const updateReady = useUpdateAvailable(); // a newer planner is live: ask to reload

  // --- routing via hash ---
  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);
  // `r` may carry a query (e.g. 'analytics?from=…&to=…') for the page to read on open.
  const navigate = (r) => { location.hash = '/' + r; setRoute(r.split('?')[0]); };

  // --- auth bootstrap ---
  useEffect(() => {
    let unsub = () => {};
    (async () => {
      const s = await store.getSession();
      setSession(s);
      setReady(true);
      unsub = store.onAuthChange((ns) => setSession(ns));
    })();
    return () => unsub();
  }, []);

  const loadData = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoadingData(true);
    // Team role first: it decides whose data this login works on.
    const ctx = isCloud && store.teamContext ? (await store.teamContext()) || { role: 'owner' } : { role: 'owner' };
    // A different login than last time in this browser: drop the cached figures,
    // so a calendar-only login never sees report numbers cached by a full login.
    try {
      const who = ctx.email || '';
      const prev = localStorage.getItem('serigama.cacheUser');
      if ((prev && prev !== who) || (!prev && ctx.role === 'calendar')) {
        Object.keys(localStorage).filter((k) => KV_KEYS.includes(kvBase(k))).forEach((k) => localStorage.removeItem(k));
      }
      localStorage.setItem('serigama.cacheUser', who);
    } catch (e) { /* cache only */ }
    setTeam(ctx);
    // Saved figures (app_kv → localStorage) download alongside the tables; nothing
    // below reads them until all of it has arrived.
    const [, contents, accounts, accountStats, metricsHistory, studioMetrics, publishJobs, rest] = await Promise.all([
      syncKV(ctx.role),
      store.listContents(),
      store.listAccounts(),
      store.listAccountStats(),
      store.listMetricsHistory(),
      store.listStudioMetrics(),
      store.listPublishJobs && ctx.role !== 'calendar' ? store.listPublishJobs() : [],
      store.restOfMetrics ? store.restOfMetrics() : null,
    ]);
    const jobBy = new Map((publishJobs || []).filter((j) => j.status !== 'cancelled').map((j) => [j.content_id, j]));
    const studioBy = new Map((studioMetrics || []).map((s) => [String(s.external_id), s]));
    let savesBy = {};
    let newFollowersBy = {};
    try { savesBy = JSON.parse(localStorage.getItem('serigama.saves') || '{}'); } catch (e) { savesBy = {}; }
    try { newFollowersBy = JSON.parse(localStorage.getItem('serigama.newfollowers') || '{}'); } catch (e) { newFollowersBy = {}; }
    const metaBy = readKV(META_KEY, {});
    const withStudio = contents.map((c) => ({
      ...c,
      ...(metaBy[c.id] || {}),
      publishJob: jobBy.get(c.id) || null,
      studio: c.external_id ? studioBy.get(String(c.external_id)) || null : null,
      saves: c.external_id ? Number(savesBy[String(c.external_id)]) || 0 : 0,
      newFollowers: c.external_id && newFollowersBy[String(c.external_id)] != null ? Number(newFollowersBy[String(c.external_id)]) : null,
    }));
    setAccountId(initAccounts(accounts));
    // A planned item whose video has now been posted (synced) is replaced by the
    // posted video, keeping the plan's script / pillar / notes on it (lib/reconcile.js).
    let finalContents = withStudio;
    if (isCloud && ctx.role !== 'calendar') {
      const pairs = findPlanMatches(withStudio, accountOf);
      if (pairs.length) {
        try {
          const nextMeta = await applyPlanMatches(pairs, await readKVFresh(META_KEY, {}), store);
          await writeKV(META_KEY, nextMeta);
          const gone = new Set(pairs.map((p) => p.plan.id));
          const byPost = new Map(pairs.map((p) => [p.post.id, p]));
          finalContents = withStudio.filter((c) => !gone.has(c.id)).map((c) => (byPost.has(c.id)
            ? { ...c, ...(nextMeta[c.id] || {}), caption: c.caption || ['Plan: ' + byPost.get(c.id).plan.title, byPost.get(c.id).plan.caption].filter(Boolean).join('\n\n') }
            : c));
          console.info(`[planner] ${pairs.length} planned item(s) replaced by their posted video`);
        } catch (e) { console.warn('[planner] could not merge plans into posted videos', e); }
      }
    }
    // A trial reel typed in by hand, now synced from Instagram (shared to followers):
    // keep the synced copy, carrying the "Trial reel" label across (lib/reconcile.js).
    if (isCloud && ctx.role !== 'calendar') {
      const tpairs = findTrialMatches(finalContents);
      if (tpairs.length) {
        try {
          const nextMeta = await applyTrialMatches(tpairs, await readKVFresh(META_KEY, {}), store);
          await writeKV(META_KEY, nextMeta);
          const gone = new Set(tpairs.map((p) => p.plan.id));
          finalContents = finalContents.filter((c) => !gone.has(c.id)).map((c) => (nextMeta[c.id] && nextMeta[c.id].trial ? { ...c, ...nextMeta[c.id] } : c));
          console.info(`[planner] ${tpairs.length} trial reel(s) matched to their synced reel`);
        } catch (e) { console.warn('[planner] could not match trial reels', e); }
      }
    }
    const moves = recentMoves.current;
    if (moves.size) finalContents = finalContents.map((c) => (moves.has(c.id) ? { ...c, scheduled_at: moves.get(c.id) } : c));
    setData({ contents: finalContents, accounts, accountStats, metricsHistory, studioMetrics });
    setDataVersion((v) => v + 1);
    setLoadingData(false);
    // First visit on this browser: the page is up with recent numbers; add the rest when
    // it arrives. Only the numbers change, so edits made meanwhile are kept.
    if (seq !== loadSeq.current) return;
    setHistoryLoading(!!rest);
    if (rest) {
      rest.rows.then((rows) => {
        if (seq !== loadSeq.current) return; // a newer load took over
        if (rows) {
          setData((d) => ({ ...d, contents: store.withLatestMetrics(d.contents, rows), metricsHistory: rows }));
          setDataVersion((v) => v + 1);
        }
        setHistoryLoading(false);
      });
    }
  }, []);

  useEffect(() => { if (session) loadData(); }, [session, loadData]);

  // Account ids that have an Instagram connection (integrations), for auto-posting.
  // null when it can't be read (team logins can't see integrations): don't block then.
  const igLinkedIds = async () => {
    if (!isCloud || !store.client) return null;
    try {
      const { data, error } = await store.client.from('integrations').select('account_id').eq('platform', 'instagram');
      if (error || !data || !data.length) return null;
      return data.map((r) => r.account_id).filter(Boolean);
    } catch (e) { return null; }
  };

  // --- mutations (optimistic-ish: mutate then reload) ---
  // Throws on failure so the form can show the error and keep what was typed.
  const saveContent = async (patch, id) => {
    const row = { ...patch };
    const publish = row._publish;
    delete row._publish;
    const meta = {};
    for (const k of META_FIELDS) { if (k in row) { meta[k] = row[k]; delete row[k]; } }
    let contentId = id;
    if (id) await store.updateContent(id, row);
    else contentId = (await store.createContent(row)).id;
    try {
      await saveContentExtras(contentId, meta, publish);
    } catch (e) {
      // The item itself was created: tell the form, so retrying updates it, not adds a copy.
      if (!id && e && typeof e === 'object') e.createdId = contentId;
      throw e;
    }
    setModal(null);
    await loadData();
  };
  const saveContentExtras = async (contentId, meta, publish) => {
    await updateKVEntry(META_KEY, contentId, meta);
    // Auto-posting job for this item (features/ContentModal.js → supabase/publish.sql).
    if (publish && publish.action === 'save') {
      await store.savePublishJob(contentId, { ...publish.job, created_by: (team && team.email) || null });
      try { await store.removePublishMedia(publish.old); } catch (e) { /* leftover file is harmless */ }
      // Due now (or in the past)? Don't wait for the 5-minute run.
      if (new Date(publish.job.scheduled_at).getTime() <= Date.now() + 60000) store.runPublisher();
    } else if (publish && publish.action === 'cancel') {
      await store.cancelPublishJob(contentId);
      try { await store.removePublishMedia(publish.old); } catch (e) { /* harmless */ }
    }
  };
  const deleteContent = async (id) => {
    const j = (all.contents.find((c) => c.id === id) || {}).publishJob;
    await store.deleteContent(id);
    if (j && j.status !== 'published' && store.removePublishMedia) { try { await store.removePublishMedia([j.media_path, j.cover_path]); } catch (e) { /* harmless */ } }
    try { await updateKVEntry(META_KEY, id, null); } catch (e) { /* orphaned meta is harmless */ }
    setModal(null);
    await loadData();
  };
  // Calendar drag & drop: move a post to another day (or back to the backlog with null).
  // The card moves at once (optimistic) and the new date saves in the background;
  // only a failed save reloads, which puts the card back where it was.
  const rescheduleContent = async (id, scheduledAt) => {
    recentMoves.current.set(id, scheduledAt);
    setData((d) => ({ ...d, contents: d.contents.map((c) => (c.id === id ? { ...c, scheduled_at: scheduledAt } : c)) }));
    try {
      await store.updateContent(id, { scheduled_at: scheduledAt });
      // A queued auto-post follows the card to its new day (or stops if unscheduled).
      const j = (all.contents.find((c) => c.id === id) || {}).publishJob;
      if (j && j.status === 'queued') {
        if (scheduledAt) await store.savePublishJob(id, { ...j, scheduled_at: scheduledAt, error: null });
        else await store.cancelPublishJob(id);
      }
      setTimeout(() => { if (recentMoves.current.get(id) === scheduledAt) recentMoves.current.delete(id); }, 60000);
    } catch (e) {
      recentMoves.current.delete(id);
      alert('Could not move that post: ' + (e.message || e));
      await loadData();
    }
  };
  const saveMetrics = async (id, m) => { await store.saveMetrics(id, m); await loadData(); };

  const openNew = (defaultDate = null, prefill = null) => setModal({ content: null, defaultDate, prefill });
  const openEdit = (content) => setModal({ content, defaultDate: null, prefill: null });

  if (!ready) return html`<div class="boot">Loading…</div>`;
  if (isCloud && !session) return html`<${Login} config=${config}
    onSignIn=${(e) => store.signIn(e)}
    onPasswordSignIn=${(e, p) => store.signInWithPassword(e, p)} />`;

  // Team role: which pages this login may open, and the one to fall back to.
  // The owner can preview a member's view (Team page) — menus and pages only; it
  // doesn't change what the owner's login can reach in the database.
  const realRole = (team && team.role) || 'owner';
  const previewRole = realRole === 'owner' ? (() => { try { return sessionStorage.getItem('serigama.previewRole'); } catch (e) { return null; } })() : null;
  const role = previewRole === 'calendar' || previewRole === 'full' ? previewRole : realRole;
  const setPreview = (r) => { try { r ? sessionStorage.setItem('serigama.previewRole', r) : sessionStorage.removeItem('serigama.previewRole'); } catch (e) { /* session only */ } navigate(r === 'calendar' ? 'calendar' : r ? 'dashboard' : 'team'); setDataVersion((v) => v + 1); };
  const allowed = ROLE_ROUTES[role] || ROUTES.filter((r) => r !== 'team' || role === 'owner');
  const locked = ROUTES.filter((r) => !allowed.includes(r));
  // Opening the planner with no page in the address lands on the first allowed page;
  // a page picked from the menu that the role can't open shows a "no access" notice.
  const noHash = !(location.hash || '').replace(/^#\/?/, '');
  const page = noHash && !allowed.includes(route) ? allowed[0] : route;
  const denied = !allowed.includes(page);

  // Every screen shows the account picked in the sidebar: its posts, their metric
  // history and its follower snapshots (per-account app_kv figures resolve in kv.js).
  const { accounts } = all;
  // Signed in, data loaded, but this login has no planner of its own and isn't on a team.
  if (isCloud && team && role === 'owner' && !loadingData && dataVersion > 0 && !accounts.length && !all.contents.length) {
    return html`<div class="boot" style=${{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', boxSizing: 'border-box', gap: '12px', textAlign: 'center', padding: '24px' }}>
      <div style=${{ fontSize: '18px', fontWeight: 700 }}>You don't have access to this planner yet</div>
      <div class="muted" style=${{ maxWidth: '420px' }}>Ask the planner owner to add <strong>${team.email}</strong> on the Team page, then sign in again.</div>
      <button class="btn" onClick=${async () => { await store.signOut(); setSession(null); }}>Sign out</button>
    </div>`;
  }
  // Threads replies (format 'reply') are the account's comments on other people's
  // threads: they only appear in Post Performance's Replies section, never in the
  // calendar, dashboard or post counts.
  const isReply = (c) => c.format === 'reply';
  const contents = all.contents.filter((c) => accountOf(c) === accountId && !isReply(c));
  const replies = all.contents.filter((c) => accountOf(c) === accountId && isReply(c));
  const ids = new Set(contents.map((c) => c.id));
  const metricsHistory = all.metricsHistory.filter((m) => ids.has(m.content_id));
  const accountStats = all.accountStats.filter((s) => accountOf(s) === accountId);
  const switchAccount = (id) => { setActiveAccount(id); setAccountId(id); setDataVersion((v) => v + 1); rememberCalScope('account'); };
  // Sidebar Content Calendar sub-items: 'all', or an account id.
  const pickCalendar = (scope) => {
    if (scope === 'all') rememberCalScope('all');
    else if (scope !== accountId) switchAccount(scope);
    else rememberCalScope('account');
    navigate('calendar');
  };
  const socialIds = new Set(socialAccounts(accounts).map((a) => a.id));
  const allCalendar = calScope === 'all' && socialIds.size > 1;
  // Threads replies show on the calendar too (red "Reply" label), so all activity is in one place.
  const calendarContents = allCalendar ? all.contents.filter((c) => socialIds.has(accountOf(c))) : [...contents, ...replies];
  // The Threads guide button shows on the Threads calendar and on All accounts (when a Threads account exists).
  const hasThreads = accounts.some((a) => a.platform === 'threads');
  const showGuide = hasThreads && (allCalendar || (accounts.find((x) => x.id === accountId) || {}).platform === 'threads');
  // The intern podcast Content Idea button shows on @serigama.intern's calendar and on All accounts.
  const isIntern = (a) => a && a.platform === 'tiktok' && /^@?serigama\.intern$/i.test(String(a.handle || a.display_name || ''));
  const internAcct = accounts.find(isIntern);
  const showIdeas = !!internAcct && (allCalendar || internAcct.id === accountId);
  const accountTag = (c) => {
    const a = accounts.find((x) => x.id === accountOf(c));
    return a ? { id: a.id, label: acctLabel(a), color: accountColor(a.id, accounts) } : null;
  };

  // Phone: the sidebar is a slide-out menu; picking anything in it closes it.
  const closeNav = (fn) => (...args) => { setNavOpen(false); return fn && fn(...args); };
  const curAccount = accounts.find((x) => x.id === accountId);
  const mobileTitle = page === 'calendar' && allCalendar ? 'All accounts' : (curAccount ? '@' + (curAccount.handle || curAccount.display_name) : '');

  return html`<div class="app">
    <${Sidebar}
      open=${navOpen}
      route=${page}
      role=${role}
      locked=${locked}
      onNavigate=${closeNav(navigate)}
      onNew=${closeNav(() => openNew())}
      config=${config}
      accounts=${accounts}
      accountId=${accountId}
      loading=${isCloud && dataVersion === 0}
      onSwitchAccount=${closeNav(switchAccount)}
      calScope=${allCalendar ? 'all' : 'account'}
      onCalendarScope=${closeNav(pickCalendar)}
      session=${session}
      isCloud=${isCloud}
      onSetPassword=${closeNav(() => setPwModal(true))}
      onSignOut=${async () => { setNavOpen(false); await store.signOut(); setSession(null); }}
    />
    ${navOpen ? html`<div class="nav-backdrop" onClick=${() => setNavOpen(false)}></div>` : ''}
    <main class="main">
      ${updateReady ? html`<div class="update-bar" role="status">
        <span>✨ The planner was updated. Reload to use the latest version before you save anything.</span>
        <button class="btn btn-sm btn-gold" onClick=${() => location.reload()}>Reload</button>
      </div>` : ''}
      ${isCloud && dataVersion === 0 ? html`<div class="load-bar" role="status">Loading your posts…</div>`
        : historyLoading ? html`<div class="load-bar" role="status">Loading older numbers… some views and totals may look low for a few seconds.</div>` : ''}
      <div class="mobile-bar">
        <button class="mb-btn" onClick=${() => setNavOpen(true)} aria-label="Open menu"><${Icon} name="menu" size=${20} /></button>
        <div class="mb-title">
          <div class="mb-page">${PAGE_NAMES[page] || 'Serigama'}</div>
          ${mobileTitle ? html`<div class="mb-sub">${mobileTitle}</div>` : ''}
        </div>
        <button class="mb-btn mb-new" onClick=${() => openNew()} aria-label="New content"><${Icon} name="plus" size=${20} /></button>
      </div>
      <div class="main-inner" key=${(page === 'calendar' && allCalendar ? 'all' : accountId) || 'none'}>
        ${role !== realRole ? html`<div class="toast" style=${{ margin: '0 0 14px', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', background: '#eef2ff', color: '#3730a3', borderColor: '#c7d2fe' }}>
          <strong>Preview:</strong> this is what a <strong>${role === 'calendar' ? 'Calendar only' : 'Full access'}</strong> team member sees.
          <button class="btn btn-sm" style=${{ marginLeft: 'auto' }} onClick=${() => setPreview(null)}>Exit preview</button>
        </div>` : ''}
        ${denied
          ? html`<${NoAccess} page=${page} role=${role} onCalendar=${() => navigate('calendar')} canCalendar=${allowed.includes('calendar')} />`
          : page === 'team'
          ? html`<${Team} store=${store} ownerEmail=${team && team.email} onPreview=${setPreview} />`
          : page === 'dashboard'
          ? html`<${Dashboard} contents=${contents} config=${config}
              onNew=${() => openNew()} onOpen=${openEdit} onNavigate=${navigate} onRefresh=${loadData} />`
          : page === 'calendar'
          ? html`<${Calendar} contents=${calendarContents}
              accounts=${allCalendar ? socialAccounts(accounts).map((a) => ({ id: a.id, label: acctLabel(a), color: accountColor(a.id, accounts) })) : null}
              accountTag=${allCalendar ? accountTag : null}
              scopeLabel=${allCalendar ? 'All accounts' : (() => { const a = accounts.find((x) => x.id === accountId); return a ? '@' + (a.handle || a.display_name) : ''; })()}
              onNew=${() => openNew()} onOpen=${openEdit} onNewOnDate=${(d) => openNew(d)} onReschedule=${rescheduleContent}
              onGuide=${showGuide ? () => navigate('threads-guide') : null}
              onIdeas=${showIdeas ? () => navigate('intern-ideas') : null}
              onSync=${isCloud && realRole === 'owner' ? async () => { const r = await syncAllPlatforms(); await loadData(); return r; } : null} />`
          : page === 'threads-guide'
          ? html`<${ThreadsGuide} onBack=${() => navigate('calendar')} />`
          : page === 'intern-ideas'
          ? html`<${InternIdeas} onBack=${() => navigate('calendar')} />`
          : page === 'fundamental'
          ? html`<${Fundamental} contents=${contents} dataVersion=${dataVersion} onPlan=${(prefill) => openNew(null, prefill)} />`
          : page === 'overview'
          ? html`<${AnalyticsDashboard} contents=${contents} accounts=${accounts} accountStats=${accountStats}
              onNavigate=${navigate} onRefresh=${loadData} />`
          : page === 'targets'
          ? html`<${Targets} contents=${contents} metricsHistory=${metricsHistory} />`
          : html`<${Analytics} contents=${contents} replies=${replies} accounts=${accounts} accountStats=${accountStats} metricsHistory=${metricsHistory} onSaveMetrics=${saveMetrics} />`}
      </div>
    </main>

    ${modal
      ? html`<${ContentModal}
          content=${modal.content}
          defaultDate=${modal.defaultDate}
          prefill=${modal.prefill}
          contents=${contents}
          allContents=${all.contents}
          accounts=${accounts}
          canAutopost=${isCloud && role !== 'calendar' && !!store.savePublishJob}
          isOutdated=${isOutdated}
          igLinkedIds=${igLinkedIds}
          uploadMedia=${(f) => store.uploadPublishMedia(f)}
          mediaUrl=${store.publishMediaUrl ? (p) => store.publishMediaUrl(p) : null}
          onSubmit=${saveContent}
          onDelete=${deleteContent}
          onClose=${() => setModal(null)}
        />`
      : null}

    ${pwModal ? html`<${PasswordModal} onSave=${(pw) => store.setPassword(pw)} onClose=${() => setPwModal(false)} />` : null}
  </div>`;
}

// Small dialog to set/change the account password (works because the user is
// already signed in — no email is sent, so it never hits the email rate limit).
// Shown in place of a page this login's role can't open (supabase/team.sql).
const PAGE_NAMES = { dashboard: 'Content Dashboard', calendar: 'Content Calendar', fundamental: 'Content Funnel', overview: 'Monthly Report', analytics: 'Post Performance', targets: 'Targets', team: 'Team', 'threads-guide': 'Threads guide', 'intern-ideas': 'Content idea' };
function NoAccess({ page, role, canCalendar, onCalendar }) {
  const name = PAGE_NAMES[page] || 'this page';
  return html`<div class="card no-access">
    <div class="no-access-icon"><${Icon} name="lock" size=${24} /></div>
    <h2 style=${{ margin: '0 0 8px', fontSize: '19px' }}>You don't have access to ${name}</h2>
    <p class="muted" style=${{ margin: '0 0 18px', fontSize: '13.5px', lineHeight: 1.55 }}>
      ${role === 'calendar'
        ? 'Your account can view and plan content in the Content Calendar only. If you need this page, ask the planner owner to change your access.'
        : 'Only the planner owner can open this page. If you need it, ask the planner owner.'}
    </p>
    ${canCalendar ? html`<button class="btn btn-gold" onClick=${onCalendar}>Go to Content Calendar</button>` : ''}
  </div>`;
}

function PasswordModal({ onSave, onClose }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const save = async (e) => {
    e.preventDefault();
    if (pw.length < 6) { setMsg({ ok: false, text: 'Use at least 6 characters.' }); return; }
    if (pw !== pw2) { setMsg({ ok: false, text: 'The two passwords do not match.' }); return; }
    setBusy(true);
    let res;
    try { res = await onSave(pw); } catch (err) { res = { ok: false, message: (err && err.message) || 'Could not save.' }; }
    setBusy(false);
    setMsg({ ok: res.ok, text: res.message || (res.ok ? 'Password saved.' : 'Could not save.') });
    if (res.ok) setTimeout(onClose, 1400);
  };

  return html`<div class="overlay" onClick=${onClose}>
    <div class="modal" style=${{ maxWidth: '380px' }} onClick=${(e) => e.stopPropagation()}>
      <div class="modal-head"><h3>Set a password</h3></div>
      <form onSubmit=${save} style=${{ padding: '18px 22px' }}>
        <p class="muted" style=${{ fontSize: '13px', marginTop: 0 }}>Set a password so you can sign in without waiting for an email link.</p>
        <div class="field"><label>New password</label>
          <input type="password" value=${pw} onInput=${(e) => setPw(e.target.value)} placeholder="At least 6 characters" autofocus /></div>
        <div class="field"><label>Confirm password</label>
          <input type="password" value=${pw2} onInput=${(e) => setPw2(e.target.value)} placeholder="Re-type it" /></div>
        ${msg ? html`<div class=${'toast' + (msg.ok ? '' : ' toast-err')}>${msg.text}</div>` : null}
        <div style=${{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '14px' }}>
          <button type="button" class="btn" onClick=${onClose}>Cancel</button>
          <button type="submit" class="btn btn-primary" disabled=${busy}>${busy ? 'Saving…' : 'Save password'}</button>
        </div>
      </form>
    </div>
  </div>`;
}

render(html`<${App} />`, document.getElementById('app'));
