import { html } from '../lib/html.js';
import { useState, useEffect } from 'preact/hooks';
import { Modal } from '../components/ui.js';
import { PLATFORMS, STATUSES, FORMATS, FUNNELS, PILLAR_SUGGESTIONS } from '../lib/constants.js';
import { toDatetimeLocal, fromDatetimeLocal } from '../lib/date.js';
import { activeAccountId } from '../lib/account.js';
import { igCode } from '../lib/reconcile.js';
import { makeStoryClip, startStoryAudio, canMakeStoryClip, STORY_TEXT, STORY_SECONDS, TEXT_SECONDS } from '../lib/storyclip.js';

// An inspo link as a clickable URL (adds https:// to "vt.tiktok.com/…"), or null.
const inspoHref = (v) => {
  const s = String(v || '').trim();
  if (!s || /\s/.test(s)) return null;
  const u = /^https?:\/\//i.test(s) ? s : (/^[\w-]+(\.[\w-]+)+\//.test(s) ? 'https://' + s : null);
  try { return u && new URL(u).href; } catch (e) { return null; }
};

// Distinct non-empty values already used for a field, for the type-ahead lists.
const usedValues = (contents, key, extra = []) =>
  [...new Set([...extra, ...(contents || []).map((c) => (c[key] || '').trim()).filter(Boolean)])].sort();

// Add / edit a piece of content. `content` is null when creating; `prefill` seeds a
// new post (e.g. "Plan a post" from a Content Funnel inspo clip).
export function ContentModal({ content, contents, allContents, accounts, defaultDate, prefill, canAutopost, igLinkedIds, uploadMedia, mediaUrl, isOutdated, onSubmit, onDelete, onClose }) {
  const c = content || prefill || {};
  const [form, setForm] = useState({
    title: c.title || '',
    // New items start on the platform of the account they're for (Instagram account → Instagram).
    platform: c.platform || ((accounts || []).find((a) => a.id === (c.account_id || activeAccountId())) || {}).platform || (PLATFORMS[0] && PLATFORMS[0].id),
    account_id: c.account_id || (content ? '' : activeAccountId() || ''), // new posts go to the account in the switcher
    format: c.format || 'feed',
    status: c.status || (defaultDate ? 'scheduled' : 'idea'),
    scheduled_local: toDatetimeLocal(c.scheduled_at) || (defaultDate ? toDatetimeLocal(defaultDate) : ''),
    has_final_caption: !!c.has_final_caption,
    post_url: c.post_url || '',
    caption: c.caption || '',
    funnel_stage: c.funnel_stage || '',
    pillar: c.pillar || '',
    product: c.product || '',
    assignee: c.assignee || '',
    hook: c.hook || '',
    cta: c.cta || '',
    inspo1: c.inspo1 || '',
    inspo2: c.inspo2 || '',
    trial: !!c.trial,
  });
  // Auto-posting to Instagram (supabase/publish.sql). `job` is this item's posting job.
  const job = content && content.publishJob && content.publishJob.status !== 'cancelled' ? content.publishJob : null;
  const jobLocked = !!job && (job.status === 'published' || job.status === 'processing');
  // Auto-post is for items not on Instagram yet (a synced post would be posted twice).
  const canAp = canAutopost && !(content && content.external_id && !job);
  // Auto-post shows for Instagram items, and for any item on an Instagram account
  // (some imported plans carry another platform); posting sets the platform to Instagram.
  const igTarget = form.platform === 'instagram' || ((accounts || []).find((a) => a.id === form.account_id) || {}).platform === 'instagram';
  const [ap, setAp] = useState({
    on: !!job,
    file: null,
    cover: null,
    caption: job ? job.caption : (c.caption || ''),
    shareToFeed: job ? job.share_to_feed !== false : true,
    trialMode: (job && job.trial) || 'MANUAL',
    story: job ? !!job.also_story : false,
    facebook: job ? !!job.also_facebook : false,
    storyText: (job && job.story_text) || STORY_TEXT,
    storyStart: job && job.story_start != null ? String(job.story_start) : '0',
  });
  const setA = (k) => (e) => {
    const t = e.target;
    const v = t.type === 'checkbox' ? t.checked : t.type === 'file' ? (t.files && t.files[0]) || null : t.value;
    setAp((a) => ({ ...a, [k]: v }));
  };
  const [busyText, setBusyText] = useState('');
  const isImg = (f) => /^image\//.test((f && f.type) || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Set when a new item was created but a later save step failed: retries update it.
  const [createdId, setCreatedId] = useState(null);

  const set = (k) => (e) => {
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
  };

  const submit = async () => {
    if (!form.title.trim()) { setErr('Give the post a title first.'); return; }
    const wantStory = canAp && igTarget && ap.on && !jobLocked && ap.story && !form.trial;
    const audio = wantStory ? startStoryAudio() : null;
    try {
    await submitInner(wantStory, audio);
    } finally { if (audio) { try { audio.close(); } catch (e) { /* closed */ } } }
  };

  const submitInner = async (wantStory, audio) => {
    // A trial reel's link must be its own: if it's the link of a post Instagram already
    // synced, saving would fold the trial into that post (lib/reconcile.js).
    const code = igCode;
    if (form.trial && !(content && content.external_id) && code(form.post_url)) {
      const twin = (allContents || contents || []).find((x) => x.external_id && x.id !== (content && content.id) && code(x.post_url) === code(form.post_url));
      if (twin) { setErr(`Instagram already synced this reel: “${(twin.title || '').slice(0, 50)}”. Cancel this, open that post in the calendar and tick “Trial reel” there instead, so it isn't counted twice.`); return; }
    }
    const scheduled_at = fromDatetimeLocal(form.scheduled_local);
    let acct = (accounts || []).find((a) => a.id === form.account_id);
    const autopost = canAp && igTarget && ap.on && !jobLocked;
    let publish = null;
    if (autopost) {
      // An auto-post saved from an outdated tab would follow old rules (the Story once went
      // out as the full reel this way): reload first.
      if (isOutdated && (await isOutdated())) { setErr('This tab is running an older version of the planner. Press Reload (top of the page, or Ctrl + Shift + R), then save again — nothing was saved.'); return; }
      if (!acct || acct.platform !== 'instagram') { setErr('To post automatically, set Account to your Instagram account.'); return; }
      // The poster finds the Instagram login by the account id, so the job must name the
      // account entry the connection belongs to. Two entries can share a handle (e.g. one
      // added by hand, one made when Instagram was connected): use the connected one.
      const linked = igLinkedIds ? await igLinkedIds() : null; // null = can't tell (team login)
      if (linked && !linked.includes(acct.id)) {
        const handle = (a) => String(a.handle || a.display_name || '').toLowerCase().replace(/^@/, '');
        const twin = (accounts || []).find((a) => a.platform === 'instagram' && linked.includes(a.id) && handle(a) === handle(acct));
        if (!twin) {
          const names = (accounts || []).filter((a) => linked.includes(a.id)).map((a) => '@' + handle(a)).join(', ');
          setErr(`@${handle(acct)} isn't connected for auto-posting${names ? ` (connected: ${names})` : ''}. Pick a connected account in Account, or connect @${handle(acct)} in Post Performance.`);
          return;
        }
        acct = twin;
      }
      if (!scheduled_at) { setErr('To post automatically, pick the date and time to post.'); return; }
      if (!ap.file && !(job && job.media_path)) { setErr('Choose the video (MP4 / MOV) or photo (JPG) to post.'); return; }
      const isImage = ap.file ? isImg(ap.file) : job.kind === 'image';
      if (ap.file && !/^(video\/(mp4|quicktime)|image\/jpe?g)$/.test(ap.file.type)) { setErr('Instagram takes MP4 / MOV videos and JPG photos only.'); return; }
      if (ap.file && ap.file.size > 50 * 1024 * 1024) { setErr('That file is over 50 MB. Export a smaller version (1080p, under 50 MB) and try again.'); return; }
      if (isImage && form.trial) { setErr('Trial reels must be videos.'); return; }
      setBusy(true); setErr('');
      try {
        setBusyText(ap.file ? 'Uploading… (a big video can take a minute)' : 'Saving…');
        const media_path = ap.file ? await uploadMedia(ap.file) : job.media_path;
        // The cover stays unless a new one is chosen (choosing the video again used to drop it).
        // Photos have no cover.
        if (ap.cover && !/^image\/jpe?g$/.test(ap.cover.type || '')) throw new Error('The cover must be a JPG image (Instagram only takes JPG covers).');
        const cover_path = isImage ? null : ap.cover ? await uploadMedia(ap.cover) : (job ? job.cover_path || null : null);
        // Story: a 15-second 9:16 preview with the "Watch Full Video @…" banner, made here
        // (re-made when the file, text or start time changes).
        const storyText = (ap.storyText || '').trim() || STORY_TEXT;
        const storyStart = Math.max(0, Number(ap.storyStart) || 0);
        let story_path = null;
        const oldStory = [];
        if (wantStory) {
          const same = job && job.story_path && !ap.file && (job.story_text || STORY_TEXT) === storyText && Number(job.story_start || 0) === storyStart;
          if (same) story_path = job.story_path;
          else {
            if (!isImage && !canMakeStoryClip()) throw new Error('This browser can’t make the 15-second Story clip. Use Chrome on a computer, or Safari on iPhone, or untick the Story option.');
            setBusyText('Making the 15-second Story clip…');
            const source = ap.file || (mediaUrl ? await mediaUrl(job.media_path) : null);
            if (!source) throw new Error('Couldn’t open the uploaded video to make the Story clip. Choose the file again.');
            const clip = await makeStoryClip(source, { isImage, start: storyStart, text: storyText, audio,
              onProgress: (p) => setBusyText(`Making the 15-second Story clip… ${Math.round(p * 100)}% (keep this tab open)`) });
            setBusyText('Uploading the Story clip…');
            story_path = await uploadMedia(clip);
            if (job && job.story_path) oldStory.push(job.story_path);
          }
        } else if (job && job.story_path) oldStory.push(job.story_path);
        publish = { action: 'save', old: job ? [ap.file ? job.media_path : null, (ap.cover || isImage) ? job.cover_path : null, ...oldStory] : [], job: {
          account_id: acct.id, platform: 'instagram', kind: isImage ? 'image' : 'reel', media_path, cover_path,
          caption: ap.caption || '', share_to_feed: !!ap.shareToFeed, trial: form.trial && !isImage ? ap.trialMode : null,
          also_facebook: !!ap.facebook && !form.trial, fb_status: null, fb_post_id: null, fb_permalink: null, fb_error: null,
          also_story: wantStory, story_path, story_text: wantStory ? storyText : null, story_start: wantStory ? storyStart : null,
          story_status: null, story_container_id: null, story_media_id: null, story_error: null,
          scheduled_at, status: 'queued', container_id: null, media_id: null, error: null, attempts: 0, lock_until: null,
        } };
      } catch (e) { setErr('Couldn’t get it ready: ' + ((e && e.message) || e)); setBusy(false); setBusyText(''); return; }
    } else if (job && !jobLocked && !ap.on) {
      publish = { action: 'cancel', old: [job.media_path, job.cover_path, job.story_path] };
    }
    setBusy(true);
    setErr('');
    const prev = content || {};
    const patch = {
      title: form.title.trim(),
      platform: autopost ? 'instagram' : form.platform,
      account_id: (autopost && acct ? acct.id : form.account_id) || null,
      format: form.format,
      status: form.status,
      scheduled_at,
      has_final_caption: form.has_final_caption,
      post_url: form.post_url.trim(),
      caption: form.caption,
      // When marking published, stamp published_at if not already set.
      published_at:
        form.status === 'published' ? prev.published_at || scheduled_at || new Date().toISOString() : null,
      funnel_stage: form.funnel_stage,
      pillar: form.pillar.trim(),
      product: form.product.trim(),
      assignee: form.assignee.trim(),
      hook: form.hook,
      cta: form.cta.trim(),
      inspo1: inspoHref(form.inspo1) || form.inspo1.trim(),
      inspo2: inspoHref(form.inspo2) || form.inspo2.trim(),
      trial: form.trial ? true : '',
    };
    if (publish) patch._publish = publish;
    if (publish && publish.action === 'save') {
      if (!['published', 'takedown'].includes(form.status)) patch.status = 'scheduled';
      patch.published_at = null;
    }
    try {
      await onSubmit(patch, content ? content.id : createdId);
    } catch (e) {
      if (e && e.createdId) setCreatedId(e.createdId);
      setErr('Could not save — ' + ((e && e.message) || 'please check your connection and try again.'));
    }
    setBusy(false);
    setBusyText('');
  };

  const footer = html`
    <div>
      ${content
        ? html`<button class="btn btn-danger btn-sm" onClick=${() => { if (confirm('Delete this post?')) onDelete(content.id); }}>Delete</button>`
        : html`<span></span>`}
    </div>
    <div style=${{ display: 'flex', gap: '8px' }}>
      <button class="btn" onClick=${onClose}>Cancel</button>
      <button class="btn btn-gold" onClick=${submit} disabled=${busy}>
        ${busy ? busyText || 'Saving…' : content ? 'Save changes' : 'Add content'}
      </button>
    </div>`;

  const list = (id, values) => html`<datalist id=${id}>${values.map((v) => html`<option value=${v} />`)}</datalist>`;
  // Inspo link field: the URL box, plus an "Open ↗" button once it holds a real link.
  const inspoField = (key, label) => {
    const href = inspoHref(form[key]);
    return html`<div class="field">
      <label>${label}</label>
      <div style=${{ display: 'flex', gap: '6px', alignItems: 'center' }}>
        <input type="url" value=${form[key]} onInput=${set(key)} placeholder="Paste a TikTok / Instagram / YouTube link" style=${{ flex: 1, minWidth: 0 }} />
        ${href ? html`<a class="btn btn-sm" href=${href} target="_blank" rel="noopener" title=${href} style=${{ whiteSpace: 'nowrap', textDecoration: 'none' }}>Open ↗</a>` : ''}
      </div>
    </div>`;
  };

  const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '');
  const jobLine = () => {
    if (!job) return '';
    const story = !job.also_story ? '' : job.story_status === 'published' ? ' · Story ✓'
      : job.story_status === 'failed' ? html` · <span style=${{ color: '#991b1b' }}>Story failed: ${job.story_error || ''}</span>`
      : ' · Story posting…';
    const fb = !job.also_facebook ? '' : job.fb_status === 'published'
      ? html` · Facebook ✓${job.fb_permalink ? html` <a href=${job.fb_permalink} target="_blank" rel="noopener">open ↗</a>` : ''}`
      : job.fb_status === 'failed' ? html` · <span style=${{ color: '#991b1b' }}>Facebook failed: ${job.fb_error || ''}</span>`
      : ' · Facebook posting…';
    if (job.status === 'published') return html`<div class="ap-status ap-ok">✅ Posted to Instagram${job.permalink ? html` · <a href=${job.permalink} target="_blank" rel="noopener">open ↗</a>` : ''}${story}${fb}</div>`;
    if (job.status === 'processing') return html`<div class="ap-status ap-wait">⏳ Posting now. Instagram is processing the video…</div>`;
    if (job.status === 'failed') return html`<div class="ap-status ap-bad">⚠️ Couldn't post: ${job.error || 'unknown error'}<br/><span class="muted">Fix it and press Save to try again (pick a new time if this one has passed), or untick to post it yourself.</span></div>`;
    return html`<div class="ap-status ap-wait">⏱ Will post ${when(job.scheduled_at)}${job.error ? html` · last try: ${job.error}` : ''}</div>`;
  };
  const showCover = !(ap.file ? isImg(ap.file) : job && job.kind === 'image');
  const autopostBox = () => html`<div class="field ap-box">
      <label class="check">
        <input type="checkbox" checked=${ap.on || jobLocked} disabled=${jobLocked} onChange=${setA('on')} />
        <span><strong>📤 Post to Instagram automatically</strong> at the scheduled date & time</span>
      </label>
      ${jobLine()}
      ${ap.on && !jobLocked ? html`
        <div class="field" style=${{ marginTop: '10px' }}>
          <label>Video (MP4 / MOV) or photo (JPG) · max 50 MB</label>
          <input type="file" accept="video/mp4,video/quicktime,image/jpeg" onChange=${setA('file')} />
          ${!ap.file && job && job.media_path ? html`<${SavedMedia} job=${job} mediaUrl=${mediaUrl} />` : ''}
        </div>
        ${showCover ? html`<div class="field">
          <label>Cover image (optional, JPG)</label>
          <input type="file" accept="image/jpeg" onChange=${setA('cover')} />
          ${ap.cover ? html`<div class="help">New cover chosen: ${ap.cover.name}. It replaces the saved one when you save.</div>`
            : job && job.cover_path ? html`<div class="help" style=${{ color: '#065f46' }}>✅ Cover saved (shown above). “No file chosen” is normal: choose a file only to replace it.</div>`
            : job ? html`<div class="help">No cover saved yet. Instagram will pick a frame from the video.</div>` : ''}
        </div>` : ''}
        <div class="field">
          <label>Caption to post</label>
          <textarea rows="4" value=${ap.caption} onInput=${setA('caption')} placeholder="The caption that goes on Instagram, with hashtags"></textarea>
        </div>
        ${form.trial ? html`<div class="field">
          <label><span class="trial-tag">Trial reel</span> After the trial</label>
          <select value=${ap.trialMode} onChange=${setA('trialMode')}>
            <option value="MANUAL">Keep it a trial (I'll share it to followers myself)</option>
            <option value="SS_PERFORMANCE">Share to followers automatically if it does well</option>
          </select>
        </div>` : html`<label class="check" style=${{ marginBottom: '6px' }}>
          <input type="checkbox" checked=${ap.shareToFeed} onChange=${setA('shareToFeed')} /> Also show the reel on the profile grid
        </label>`}
        ${form.trial ? '' : html`<label class="check" style=${{ marginBottom: '6px' }}>
          <input type="checkbox" checked=${ap.facebook} onChange=${setA('facebook')} /> Also post to our Facebook Page <span class="muted">— the same ${(ap.file ? isImg(ap.file) : job && job.kind === 'image') ? 'photo' : 'video, as a Facebook Reel,'} and caption, right after Instagram</span>
        </label>`}
        ${form.trial ? html`<div class="help" style=${{ marginBottom: '6px' }}>Trial reels aren't posted to Story or Facebook (that would show them to your followers).</div>`
          : html`<label class="check" style=${{ marginBottom: '6px' }}>
          <input type="checkbox" checked=${ap.story} onChange=${setA('story')} /> Also post to my Story <span class="muted">— a ${STORY_SECONDS}-second preview, with the text below shown over the video for the last ${TEXT_SECONDS} seconds, right after the post goes live</span>
        </label>
        ${ap.story ? html`<div class="field-row" style=${{ marginBottom: '6px' }}>
          <div class="field" style=${{ flex: 2 }}>
            <label>Text on the Story</label>
            <input value=${ap.storyText} onInput=${setA('storyText')} placeholder=${STORY_TEXT} maxlength="60" />
          </div>
          ${!(ap.file ? isImg(ap.file) : job && job.kind === 'image') ? html`<div class="field" style=${{ flex: 1 }}>
            <label>Story starts at (second of the reel)</label>
            <input type="number" min="0" step="1" value=${ap.storyStart} onInput=${setA('storyStart')} />
            <div class="help">0 = from the beginning. The Story is ${STORY_SECONDS} s from here (the whole reel if it's shorter).</div>
          </div>` : ''}
        </div>
        <div class="help" style=${{ marginBottom: '6px' }}>Instagram doesn't let apps add tappable link stickers, so the text points people to tap <strong>@serigamahq</strong> at the top of the Story to reach the full reel. The clip is made when you press Save (about 15 seconds; keep this tab open).</div>` : ''}`}
        <div class="help">It posts within 5 minutes of the scheduled time (Malaysia time). Tick “Trial reel” above to post it as a trial. The file is deleted from the planner once it's posted.</div>` : ''}
    </div>`;

  return html`<${Modal} title=${content ? 'Edit content' : 'New content'} onClose=${onClose} footer=${footer}>
    ${err ? html`<div class="toast toast-err" style=${{ marginBottom: '12px' }}>${err}</div>` : ''}
    <div class="field">
      <label>Title</label>
      <input value=${form.title} onInput=${set('title')} placeholder="e.g. New arrival teaser" autofocus />
    </div>

    <div class="field-row">
      <div class="field">
        <label>Status</label>
        <select value=${form.status} onChange=${set('status')}>
          ${STATUSES.map((s) => html`<option value=${s.id}>${s.label}</option>`)}
        </select>
      </div>
      <div class="field">
        <label>Scheduled date & time</label>
        <input type="datetime-local" value=${form.scheduled_local} onInput=${set('scheduled_local')} />
        <div class="help">Leave blank to keep it in the unscheduled backlog.</div>
      </div>
    </div>

    <div class="field-row">
      <div class="field">
        <label>Platform</label>
        <select value=${form.platform} onChange=${set('platform')}>
          ${PLATFORMS.map((p) => html`<option value=${p.id}>${p.label}</option>`)}
        </select>
      </div>
      <div class="field">
        <label>Format</label>
        <select value=${form.format} onChange=${set('format')}>
          ${FORMATS.map((f) => html`<option value=${f.id}>${f.label}</option>`)}
        </select>
      </div>
    </div>

    <div class="field-row">
      <div class="field">
        <label>Funnel stage</label>
        <select value=${form.funnel_stage} onChange=${set('funnel_stage')}>
          <option value="">— Not set</option>
          ${FUNNELS.map((f) => html`<option value=${f.id}>${f.emoji} ${f.name} (${f.tag})</option>`)}
        </select>
      </div>
      <div class="field">
        <label>Content pillar</label>
        <input value=${form.pillar} onInput=${set('pillar')} list="dl-pillar" placeholder="e.g. Testimonial" />
        ${list('dl-pillar', usedValues(contents, 'pillar', PILLAR_SUGGESTIONS))}
      </div>
    </div>

    <div class="field-row">
      <div class="field">
        <label>Product featured</label>
        <input value=${form.product} onInput=${set('product')} list="dl-product" placeholder="e.g. Jeli Gamat" />
        ${list('dl-product', usedValues(contents, 'product'))}
      </div>
      <div class="field">
        <label>Assigned to</label>
        <input value=${form.assignee} onInput=${set('assignee')} list="dl-assignee" placeholder="Who is making it?" />
        ${list('dl-assignee', usedValues(contents, 'assignee'))}
      </div>
    </div>

    <div class="field">
      <label>Account</label>
      <select value=${form.account_id} onChange=${set('account_id')}>
        <option value="">—</option>
        ${accounts.map((a) => html`<option value=${a.id}>${a.display_name || a.handle}</option>`)}
      </select>
    </div>

    <div class="field">
      <label>Hook / script</label>
      <textarea rows="8" value=${form.hook} onInput=${set('hook')} placeholder="Opening line for the first 2 seconds, then the script or shot list…"></textarea>
    </div>

    <div class="field">
      <label>Call-to-action</label>
      <input value=${form.cta} onInput=${set('cta')} placeholder="e.g. Tap the yellow basket · Comment 'NAK' for the link" />
    </div>

    <div class="field-row">
      ${inspoField('inspo1', 'Inspo 1')}
      ${inspoField('inspo2', 'Inspo 2')}
    </div>

    <div class="field">
      <label>Caption / notes</label>
      <textarea value=${form.caption} onInput=${set('caption')} placeholder="Draft your caption or add notes…"></textarea>
    </div>

    <div class="field">
      <label class="check">
        <input type="checkbox" checked=${form.has_final_caption} onChange=${set('has_final_caption')} />
        Final caption is ready
      </label>
    </div>

    <div class="field">
      <label class="check">
        <input type="checkbox" checked=${form.trial} onChange=${set('trial')} />
        <span><span class="trial-tag">Trial reel</span> Posted as an Instagram trial reel (shown to non-followers first)</span>
      </label>
      ${form.trial ? html`<div class="help">Instagram syncs trial reels like normal reels, with their numbers, but doesn't say which ones are trials. So once the sync brings the reel in, open it in the calendar and tick this box. (Only add a trial reel by hand if it hasn't synced yet.)</div>` : ''}
    </div>

    ${canAp && igTarget ? autopostBox() : ''}

    <div class="field">
      <label>Post link (once published)</label>
      <input value=${form.post_url} onInput=${set('post_url')} placeholder="https://…  (used for auto-syncing metrics)" />
    </div>
  <//>`;
}

// Files already uploaded for this auto-post: shown with their length and a small player,
// because a file picker always reads "No file chosen" when a form reopens.
function SavedMedia({ job, mediaUrl }) {
  const [urls, setUrls] = useState({});
  const [len, setLen] = useState({});
  useEffect(() => {
    let alive = true;
    (async () => {
      if (!mediaUrl) return;
      const out = {};
      for (const [k, p] of [['post', job.media_path], ['cover', job.cover_path], ['story', job.story_path]]) {
        if (!p) continue;
        try { out[k] = await mediaUrl(p); } catch (e) { /* not available */ }
      }
      if (alive) setUrls(out);
    })();
    return () => { alive = false; };
  }, [job.media_path, job.cover_path, job.story_path]);
  const isPhoto = (p) => /\.jpe?g$/i.test(p || '');
  const secs = (k) => (len[k] ? ` · ${Math.round(len[k])} s` : '');
  const item = (k, label, path) => html`<div class="ap-saved-item">
    ${urls[k] ? (isPhoto(path)
      ? html`<img src=${urls[k]} alt=${label} />`
      : html`<video src=${urls[k]} controls playsinline preload="metadata"
          onLoadedMetadata=${(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d)) setLen((l) => ({ ...l, [k]: d })); }}></video>`)
      : html`<div class="ap-saved-ph">…</div>`}
    <div><strong>✅ ${label}</strong>${secs(k)}</div>
  </div>`;
  return html`<div class="ap-saved">
    <div class="ap-saved-row">
      ${item('post', job.kind === 'image' ? 'Photo uploaded' : 'Video uploaded', job.media_path)}
      ${job.cover_path ? item('cover', 'Cover saved', job.cover_path) : ''}
      ${job.story_path ? item('story', 'Story clip ready', job.story_path) : ''}
    </div>
    <div class="help">Saved: “No file chosen” above is normal. Choose a file only to replace the video.</div>
  </div>`;
}
