// The daily numbers of every post (table content_metrics: one row per post per sync,
// ~69,000 rows by Dec 2026). Downloading all of it on every open made the planner take
// ~28 s to show anything, so (2026-12-24):
//   • the rows are kept in this browser (IndexedDB) and only new ones are downloaded.
//     Rows are only ever added, never edited, so a kept row stays right;
//   • the number of rows is compared with the database on every load; if it differs
//     (a post was deleted, say) everything is downloaded again in the background;
//   • a browser with nothing kept yet shows the last few days' numbers first, while the
//     rest downloads.

const COLS = ['id', 'content_id', 'reach', 'impressions', 'views', 'likes', 'comments', 'shares', 'engagement', 'engagement_rate', 'source', 'fetched_at', 'created_at'];
const PAGE = 1000; // PostgREST's cap per response
const OVERLAP = 60 * 60 * 1000; // re-read the last hour, in case a sync was still saving
const RECENT = 2 * 24 * 60 * 60 * 1000;
const DB = 'serigama-planner', STORE = 'metrics';

const byTime = (a, b) => (a.fetched_at < b.fetched_at ? -1 : a.fetched_at > b.fetched_at ? 1 : 0);

// --- kept copy (one entry, for the login that made it) ------------------------------
function openDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('blocked'));
  });
}
async function idb(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((res, rej) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => res(req && req.result);
      tx.onerror = tx.onabort = () => rej(tx.error);
    });
  } finally { db.close(); }
}
async function readKept(who) {
  try {
    const k = await idb('readonly', (s) => s.get('rows'));
    if (!k || k.who !== who || k.cols !== COLS.join()) return null;
    return k.rows.map((r) => Object.fromEntries(COLS.map((c, i) => [c, r[i]])));
  } catch (e) { return null; } // private window, storage full…: just download
}
async function keep(who, rows) {
  try { await idb('readwrite', (s) => s.put({ who, cols: COLS.join(), rows: rows.map((r) => COLS.map((c) => r[c])) }, 'rows')); }
  catch (e) { /* only a speed-up */ }
}
export async function forgetMetrics() {
  try { await idb('readwrite', (s) => s.clear()); } catch (e) { /* nothing kept */ }
}

// --- downloads -----------------------------------------------------------------------
async function countRows(sb) {
  const { count, error } = await sb.from('content_metrics').select('id', { count: 'exact', head: true });
  if (error) throw error;
  return count || 0;
}
async function rowsSince(sb, iso) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from('content_metrics').select(COLS.join()).gte('created_at', iso)
      .order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...data);
    if (data.length < PAGE) return out;
  }
}
// Everything, split by id (random ids spread evenly), 6 parts at a time. Much quicker
// than reading page 1, 2, 3…, where the database re-sorts the whole table each time.
async function allRows(sb, count) {
  const parts = Math.max(1, Math.ceil(count / 600));
  const edge = (i) => Math.floor((i * 65536) / parts).toString(16).padStart(4, '0') + '0000-0000-0000-0000-000000000000';
  const out = [];
  let next = 0;
  const worker = async () => {
    while (next < parts) {
      const i = next++;
      let after = null;
      for (;;) {
        let query = sb.from('content_metrics').select(COLS.join());
        query = after ? query.gt('id', after) : query.gte('id', edge(i));
        if (i + 1 < parts) query = query.lt('id', edge(i + 1));
        const { data, error } = await query.order('id', { ascending: true }).limit(PAGE);
        if (error) throw error;
        for (const r of data) out.push(r);
        if (data.length < PAGE) break;
        after = data[data.length - 1].id;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, parts) }, worker));
  return out.sort(byTime);
}

// Returns { rows, rest }: rows to show now (oldest first), and — only when those aren't
// the whole history — `rest`, a promise of all of it (null if it couldn't be read).
export async function loadMetricRows(sb, who) {
  const [kept, count] = await Promise.all([readKept(who), countRows(sb)]);
  if (!count) { // nothing recorded, or this login may not see numbers
    if (kept) await forgetMetrics();
    return { rows: [], rest: null };
  }
  let rows = null;
  if (kept && kept.length) {
    const last = kept.reduce((mx, r) => (r.created_at > mx ? r.created_at : mx), '');
    const fresh = await rowsSince(sb, new Date(new Date(last).getTime() - OVERLAP).toISOString());
    const byId = new Map(kept.map((r) => [r.id, r]));
    for (const r of fresh) byId.set(r.id, r);
    rows = [...byId.values()].sort(byTime);
    // A sync may have added rows between the count and the read, so count again.
    if (rows.length === count || rows.length === await countRows(sb)) {
      if (rows.length !== kept.length) keep(who, rows);
      return { rows, rest: null };
    }
  } else {
    rows = (await rowsSince(sb, new Date(Date.now() - RECENT).toISOString())).sort(byTime);
  }
  const rest = allRows(sb, count).then((r) => { keep(who, r); return r; })
    .catch((e) => { console.warn('[planner] could not load the full view history', e); return null; });
  return { rows, rest };
}
