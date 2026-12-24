// CLOUD SYNC backend: talks to Supabase (Postgres + Auth). Active when config.js
// has a supabaseUrl + anon key. Same async interface as the local store.
//
// Data lives in four tables (see supabase/schema.sql): accounts, campaigns,
// contents, content_metrics. Row Level Security scopes every row to auth.uid(),
// so each signed-in user only ever sees their own data.

import { createClient } from '@supabase/supabase-js';
import { loadMetricRows, forgetMetrics } from './metrics-cache.js';

export function makeSupabaseStore(url, anonKey) {
  const sb = createClient(url, anonKey);
  let userId = null;
  // Whose planner data this login works on: its own (the owner), or — for a team
  // member — the owner who invited it (supabase/team.sql). New rows are written
  // under that id so the whole team shares one plan.
  let dataOwnerId = null;

  const requireUser = () => {
    if (!userId) throw new Error('Not signed in');
    return dataOwnerId || userId;
  };

  // Attach the latest metric row to each content as `.metrics` (or null).
  // Read a whole table past PostgREST's 1000-rows-per-response cap: count it first,
  // then fetch the pages in parallel (6 at a time) instead of one after another.
  const PAGE = 1000;
  async function fetchAllRows(table, columns, orderCol) {
    const { count, error } = await sb.from(table).select('id', { count: 'exact', head: true });
    if (error) throw error;
    const pages = Math.max(1, Math.ceil((count || 0) / PAGE));
    const out = new Array(pages);
    let next = 0;
    const worker = async () => {
      while (next < pages) {
        const p = next++;
        const { data, error: e } = await sb.from(table).select(columns)
          .order(orderCol, { ascending: true }).order('id', { ascending: true })
          .range(p * PAGE, p * PAGE + PAGE - 1);
        if (e) throw e;
        out[p] = data || [];
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, pages) }, worker));
    return out.flat();
  }
  // content_metrics is needed by listContents (latest per video) and listMetricsHistory
  // (all rows): read it once per data load (lib/metrics-cache.js).
  let metricsInFlight = null;
  function metricRowsOnce() {
    if (!metricsInFlight) {
      const run = loadMetricRows(sb, `${userId}|${dataOwnerId || userId}`)
        .catch((e) => { console.warn('[planner] could not load the numbers', e); return { rows: [], rest: null }; });
      metricsInFlight = run;
      run.then(() => setTimeout(() => { if (metricsInFlight === run) metricsInFlight = null; }, 3000));
    }
    return metricsInFlight;
  }

  function attachMetrics(contents, metricRows) {
    const latest = new Map();
    for (const m of metricRows || []) {
      const prev = latest.get(m.content_id);
      if (!prev || new Date(m.fetched_at) > new Date(prev.fetched_at)) latest.set(m.content_id, m);
    }
    return contents.map((c) => ({ ...c, metrics: latest.get(c.id) || null }));
  }

  return {
    isCloud: true,
    client: sb,

    // --- auth (magic-link / OTP email) ---
    async getSession() {
      const { data } = await sb.auth.getSession();
      userId = data?.session?.user?.id || null;
      return data?.session || null;
    },
    async signIn(email) {
      const { error } = await sb.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: window.location.origin + window.location.pathname },
      });
      if (error) return { ok: false, message: error.message };
      return { ok: true, message: 'Check your email for the sign-in link.' };
    },
    // Password sign-in — no email sent, so it never hits the email rate limit.
    async signInWithPassword(email, password) {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) return { ok: false, message: error.message };
      userId = data?.user?.id || null;
      return { ok: true };
    },
    // Set/change the password for the currently signed-in user (no email needed).
    async setPassword(password) {
      const { error } = await sb.auth.updateUser({ password });
      if (error) return { ok: false, message: error.message };
      // A team member chose their own password: forget the starting one the owner set.
      try { await sb.rpc('mark_my_password_changed'); } catch (e) { /* not on a team */ }
      return { ok: true, message: 'Password saved — you can now sign in with email + password.' };
    },
    async signOut() {
      await sb.auth.signOut();
      await forgetMetrics();
      metricsInFlight = null;
      userId = null;
      dataOwnerId = null;
      return { ok: true };
    },

    // --- team (supabase/team.sql + Edge Function team-invite) ---
    // Which planner this login works on, and with which role:
    //   { ownerId, role: 'owner' | 'full' | 'calendar', email }
    async teamContext() {
      const { data: { user } } = await sb.auth.getUser();
      if (!user) return null;
      userId = user.id;
      const email = String(user.email || '').toLowerCase();
      let row = null;
      const { data, error } = await sb.from('team_members').select('owner_id,role').eq('email', email).order('invited_at').limit(1);
      if (!error && data && data.length) row = data[0];
      dataOwnerId = row ? row.owner_id : user.id;
      return { ownerId: dataOwnerId, role: row ? row.role : 'owner', email };
    },
    async listTeam() {
      // start_password / password_changed come from supabase/team_passwords.sql;
      // fall back to the basic columns if that hasn't been run.
      let { data, error } = await sb.from('team_members').select('email,role,invited_at,start_password,password_changed').eq('owner_id', userId).order('invited_at');
      if (error) ({ data, error } = await sb.from('team_members').select('email,role,invited_at').eq('owner_id', userId).order('invited_at'));
      if (error) throw error;
      return data || [];
    },
    async setTeamRole(email, role) {
      const { error } = await sb.from('team_members').update({ role }).eq('owner_id', userId).eq('email', email);
      if (error) throw error;
    },
    async teamInvite(body) {
      const { data, error } = await sb.functions.invoke('team-invite', { body });
      if (error) {
        let msg = error.message;
        try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* keep generic */ }
        throw new Error(msg);
      }
      if (data && data.ok === false) throw new Error(data.error || 'Could not update the team.');
      return data;
    },
    onAuthChange(cb) {
      const { data } = sb.auth.onAuthStateChange((_e, session) => {
        const next = session?.user?.id || null;
        if (next !== userId) dataOwnerId = null; // re-read by teamContext() on the next load
        userId = next;
        cb(session);
      });
      return () => data?.subscription?.unsubscribe();
    },

    // --- key/value settings (app_kv) ---
    // Small per-user store for manually-captured figures that used to live only in
    // browser localStorage (monthly report, goal, audience, saves, …). Backing them
    // with Supabase makes them show up on every device, not just the browser they
    // were captured in. Values are stored as the raw localStorage string.
    async getKV() {
      // Only the data owner's rows: a team member can also see stray rows under their
      // own id (written before they joined), and mixing the two made saved edits
      // (e.g. a post's hook / script) come back as the stale copy on reload.
      let q = sb.from('app_kv').select('k,v');
      if (dataOwnerId || userId) q = q.eq('user_id', dataOwnerId || userId);
      const { data, error } = await q;
      // Throw rather than return {}: callers would read "nothing in the cloud" and upload
      // this browser's (possibly stale) copy over everyone's data (app.js syncKV, kv.js).
      if (error) throw error;
      const out = {};
      for (const r of data || []) out[r.k] = r.v;
      return out;
    },
    async setKV(k, v) {
      const { error } = await sb
        .from('app_kv')
        .upsert({ user_id: requireUser(), k, v, updated_at: new Date().toISOString() }, { onConflict: 'user_id,k' });
      if (error) throw error;
      return { ok: true };
    },

    // --- reads ---
    async listAccounts() {
      const { data, error } = await sb.from('accounts').select('*').order('display_name');
      if (error) throw error;
      return data;
    },
    async listCampaigns() {
      const { data, error } = await sb.from('campaigns').select('*').order('start_date');
      if (error) throw error;
      return data;
    },
    async listAccountStats() {
      // Daily follower/like snapshots (written server-side by tiktok-sync). The
      // table may not exist yet on older projects — treat that as "no data".
      const { data, error } = await sb.from('account_stats').select('*').order('day');
      if (error) return [];
      return data || [];
    },
    async listStudioMetrics() {
      // Richer per-video metrics captured from TikTok Studio (hook, watch time,
      // new vs returning, etc.). Table may not exist yet — treat as "no data".
      const { data, error } = await sb.from('studio_metrics').select('*');
      if (error) return [];
      return data || [];
    },
    async listMetricsHistory() {
      // Every snapshot row (not just the latest) so we can compute period deltas.
      // Oldest first.
      return (await metricRowsOnce()).rows;
    },
    // When listMetricsHistory only had the last few days: a promise of every row
    // (or of null if that failed). null when it already had everything.
    async restOfMetrics() {
      const { rest } = await metricRowsOnce();
      return rest ? { rows: rest } : null;
    },
    withLatestMetrics: attachMetrics,
    async listContents() {
      // contents passed 1000 rows (Nov 2026: ~1,400 with serigama.hq), and PostgREST
      // caps one response at 1000 — so read it in pages too, or items go missing.
      const [contents, metrics] = await Promise.all([
        fetchAllRows('contents', '*', 'created_at'),
        metricRowsOnce(),
      ]);
      return attachMetrics(contents, metrics.rows);
    },

    // --- content ---
    async createContent(data) {
      const { metrics, ...row } = data;
      const { data: created, error } = await sb
        .from('contents')
        .insert({ ...row, user_id: requireUser() })
        .select()
        .single();
      if (error) throw error;
      return { ...created, metrics: null };
    },
    async updateContent(id, patch) {
      const { metrics, ...row } = patch;
      const { data, error } = await sb.from('contents').update(row).eq('id', id).select().single();
      if (error) throw error;
      return data;
    },
    async deleteContent(id) {
      const { error } = await sb.from('contents').delete().eq('id', id);
      if (error) throw error;
      return { ok: true };
    },
    // --- auto-posting (supabase/publish.sql + Edge Function instagram-publish) ---
    async listPublishJobs() {
      const { data, error } = await sb.from('publish_jobs')
        .select('*');
      if (error) return []; // table not created yet
      return data || [];
    },
    // Upload a video / photo for posting; returns its path in the private bucket.
    async uploadPublishMedia(file) {
      const ext = (String(file.name || '').match(/\.([a-z0-9]+)$/i) || [, 'bin'])[1].toLowerCase();
      const path = `${requireUser()}/${crypto.randomUUID()}.${ext}`;
      const { error } = await sb.storage.from('publish-media').upload(path, file, { contentType: file.type || undefined, upsert: false });
      if (error) throw new Error(/exceeded|too large|size/i.test(error.message) ? 'That file is over 50 MB — export a smaller version and try again.' : error.message);
      return path;
    },
    // A short-lived link to an uploaded file (to re-make its Story clip in the browser).
    async publishMediaUrl(path) {
      const { data, error } = await sb.storage.from('publish-media').createSignedUrl(path, 3600);
      if (error) throw error;
      return data.signedUrl;
    },
    async removePublishMedia(paths) {
      const list = (paths || []).filter(Boolean);
      if (list.length) await sb.storage.from('publish-media').remove(list);
    },
    // One job per planner item: create, change, or re-queue it.
    async savePublishJob(contentId, job) {
      const row = { ...job, content_id: contentId, user_id: requireUser(), updated_at: new Date().toISOString() };
      const { data, error } = await sb.from('publish_jobs').upsert(row, { onConflict: 'content_id' }).select().single();
      if (error) throw error;
      return data;
    },
    async cancelPublishJob(contentId) {
      const { error } = await sb.from('publish_jobs').update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('content_id', contentId).in('status', ['queued', 'failed']);
      if (error) throw error;
    },
    async runPublisher() {
      try { await sb.functions.invoke('instagram-publish', { body: {} }); } catch (e) { /* the 5-minute run will do it */ }
    },

    async saveMetrics(id, metrics) {
      const { error } = await sb.from('content_metrics').insert({
        content_id: id,
        user_id: requireUser(),
        source: 'manual',
        fetched_at: new Date().toISOString(),
        ...metrics,
      });
      if (error) throw error;
      metricsInFlight = null; // the reload that follows must see it
      return { ok: true };
    },

    // --- campaigns ---
    async createCampaign(data) {
      const { data: created, error } = await sb
        .from('campaigns')
        .insert({ status: 'active', ...data, user_id: requireUser() })
        .select()
        .single();
      if (error) throw error;
      return created;
    },
    async updateCampaign(id, patch) {
      const { data, error } = await sb.from('campaigns').update(patch).eq('id', id).select().single();
      if (error) throw error;
      return data;
    },
    async deleteCampaign(id) {
      const { error } = await sb.from('campaigns').delete().eq('id', id);
      if (error) throw error;
      return { ok: true };
    },

    // --- accounts ---
    async createAccount(data) {
      const { data: created, error } = await sb
        .from('accounts')
        .insert({ ...data, user_id: requireUser() })
        .select()
        .single();
      if (error) throw error;
      return created;
    },
    async deleteAccount(id) {
      const { error } = await sb.from('accounts').delete().eq('id', id);
      if (error) throw error;
      return { ok: true };
    },
  };
}
