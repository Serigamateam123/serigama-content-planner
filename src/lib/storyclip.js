// Story preview clip for auto-posting (features/ContentModal.js → instagram-publish).
// Instagram's API can't add link stickers to Stories, so the Story is a short 9:16 clip of
// the reel with a "Watch Full Video @serigamahq" banner drawn on it; viewers tap the
// account name to reach the full reel. Made in the browser (Supabase's servers can't
// edit video).
//
// How (2026-12-16): the clip is built frame by frame with the browser's video encoder
// (WebCodecs) and saved as a normal MP4 at a steady 30 fps, with the sound cut from the
// same part of the reel. The old way recorded the canvas live (MediaRecorder), so a busy
// computer dropped or bunched frames and the Story looked laggy (measured: 21 fps, uneven).
// The live recording is kept only as a fallback for browsers without WebCodecs.

export const STORY_TEXT = 'Watch Full Video @serigamahq';
export const STORY_SECONDS = 15;

const W = 1080, H = 1920; // Instagram Story size
const FPS = 30;
const MUXER = 'https://esm.sh/mp4-muxer@5.1.3';
const MP4_TYPES = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4'];
const AVC = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028'];

const canSteady = () => typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined'
  && typeof HTMLVideoElement !== 'undefined' && 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
const canLive = () => typeof MediaRecorder !== 'undefined' && MP4_TYPES.some((t) => MediaRecorder.isTypeSupported(t));

export const canMakeStoryClip = () => canSteady() || canLive();

// Scale (sw × sh) to cover the Story frame, centred.
function cover(sw, sh) {
  const s = Math.max(W / sw, H / sh);
  const w = sw * s, h = sh * s;
  return [(W - w) / 2, (H - h) / 2, w, h];
}

// The text: plain white words laid over the video (no box), with a soft shadow so they
// read on light and dark footage. "Watch Full Video @serigamahq" breaks before the @handle.
function drawBanner(ctx, text) {
  const t = String(text || '').trim();
  if (!t) return;
  const at = t.lastIndexOf(' @');
  const lines = at > 0 ? [t.slice(0, at), t.slice(at + 1)] : [t];
  const sizes = lines.map((_, i) => (i === 0 ? 76 : 64));
  const gap = 16;
  const total = sizes.reduce((a, b) => a + b, 0) + gap * (lines.length - 1);
  let ty = H * 0.74 - total / 2;
  ctx.save();
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0,0,0,0.75)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 3;
  lines.forEach((l, i) => {
    ctx.font = `${i === 0 ? 800 : 700} ${sizes[i]}px "Segoe UI", -apple-system, "Helvetica Neue", Arial, sans-serif`;
    ctx.fillText(l, W / 2, ty, W - 120);
    ty += sizes[i] + gap;
  });
  ctx.restore();
}

// The banner drawn once on its own transparent layer (its blurred shadow is slow to draw on
// every frame), then laid over each frame with `alpha`.
function bannerLayer(text) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  drawBanner(c.getContext('2d'), text);
  return c;
}

// The text shows for the last TEXT_SECONDS of the clip (fading in over half a second).
export const TEXT_SECONDS = 7;
const bannerAlpha = (left) => Math.max(0, Math.min(1, (TEXT_SECONDS - left) / 0.5));

const once = (el, ev) => new Promise((res, rej) => {
  const ok = () => { el.removeEventListener('error', bad); res(); };
  const bad = () => { el.removeEventListener(ev, ok); rej(new Error('Could not read the video for the Story clip.')); };
  el.addEventListener(ev, ok, { once: true });
  el.addEventListener('error', bad, { once: true });
});

// Photo → 1080×1920 JPEG with the banner (blurred fill behind a fitted photo).
async function photoClip(src, text) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = src;
  await img.decode();
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.filter = 'blur(40px) brightness(0.7)';
  ctx.drawImage(img, ...cover(img.naturalWidth, img.naturalHeight));
  ctx.filter = 'none';
  const s = Math.min(W / img.naturalWidth, H / img.naturalHeight);
  const w = img.naturalWidth * s, h = img.naturalHeight * s;
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
  drawBanner(ctx, text);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  return new File([blob], 'story.jpg', { type: 'image/jpeg' });
}

// Opens the video and works out the part to use: always a full clip — the whole reel when
// it's shorter than `seconds`; otherwise `seconds` long, with the start moved back if it
// would run past the end (a start of 15 s on an 11 s reel once gave a 1.5 s Story).
async function openVideo(src, start, seconds, muted) {
  const v = document.createElement('video');
  v.crossOrigin = 'anonymous';
  v.playsInline = true;
  v.preload = 'auto';
  v.muted = muted;
  v.src = src;
  await once(v, 'loadedmetadata');
  // Some files don't report a length (Infinity) or can't be seeked: then start at 0.
  const known = Number.isFinite(v.duration) && v.duration > 0;
  const want = known ? Math.min(seconds, v.duration) : seconds;
  let from = known ? Math.max(0, Math.min(Number(start) || 0, v.duration - want)) : 0;
  if (from > 0) {
    v.currentTime = from;
    try { await Promise.race([once(v, 'seeked'), new Promise((_, rej) => setTimeout(() => rej(new Error('seek')), 8000))]); }
    catch (e) { from = 0; v.currentTime = 0; }
  }
  const length = Math.max(1, Math.min(want, known ? v.duration - from : want));
  return { v, known, from, length };
}

// ---- Steady clip (WebCodecs): every frame at an exact 1/30 s step -----------------------

// The reel's sound for [from, from + length), as 48 kHz stereo; null when it has none.
async function readSound(src, from, length) {
  try {
    const buf = await (await fetch(src)).arrayBuffer();
    const ab = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(buf);
    const a = Math.round(from * ab.sampleRate), n = Math.round(length * ab.sampleRate);
    const ch = [0, 1].map((i) => ab.getChannelData(Math.min(i, ab.numberOfChannels - 1)).subarray(a, a + n));
    return { rate: ab.sampleRate, left: ch[0], right: ch[1] };
  } catch (e) { return null; } // no sound track, or it can't be read: a silent clip
}

async function videoClipSteady(src, { start, seconds, text, onProgress }) {
  const { Muxer, ArrayBufferTarget } = await import(MUXER);
  let codec = null;
  for (const c of AVC) {
    const s = await VideoEncoder.isConfigSupported({ codec: c, width: W, height: H, bitrate: 6_000_000, framerate: FPS });
    if (s.supported) { codec = c; break; }
  }
  if (!codec) throw new Error('no-avc');
  const { v, known, from, length } = await openVideo(src, start, seconds, true);
  if (!known) throw new Error('no-length');

  const sound = await readSound(src, from, length);
  const aacOk = sound && typeof AudioEncoder !== 'undefined'
    && (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: sound.rate, numberOfChannels: 2, bitrate: 128_000 })).supported;
  if (sound && !aacOk) throw new Error('no-aac'); // the live way keeps the sound instead

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target, fastStart: 'in-memory', firstTimestampBehavior: 'offset',
    video: { codec: 'avc', width: W, height: H, frameRate: FPS },
    ...(sound ? { audio: { codec: 'aac', numberOfChannels: 2, sampleRate: sound.rate } } : {}),
  });
  let failed = null;
  const venc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { failed = e; } });
  venc.configure({ codec, width: W, height: H, bitrate: 6_000_000, framerate: FPS, avc: { format: 'avc' } });

  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { alpha: false });
  const layer = bannerLayer(text);
  const total = Math.max(1, Math.round(length * FPS));
  const step = 1e6 / FPS;
  let next = 0;
  const emit = () => {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    ctx.drawImage(v, ...cover(v.videoWidth || W, v.videoHeight || H));
    const a = bannerAlpha(length - next / FPS);
    if (a > 0) { ctx.globalAlpha = a; ctx.drawImage(layer, 0, 0); ctx.globalAlpha = 1; }
    const f = new VideoFrame(c, { timestamp: Math.round(next * step), duration: Math.round(step) });
    venc.encode(f, { keyFrame: next % (FPS * 2) === 0 });
    f.close();
    next++;
    if (onProgress) onProgress(0.9 * next / total);
  };

  // The video plays at half speed (muted) so every frame is caught; each 1/30 s step takes
  // the newest frame shown by then. Frame times come from the video itself, not the clock,
  // so a busy computer can't make the clip uneven. Paused while the tab is hidden.
  v.playbackRate = 0.5;
  let lastCall = performance.now();
  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return; settled = true;
      clearInterval(watch); document.removeEventListener('visibilitychange', onVis);
      v.pause();
      err ? reject(err) : resolve();
    };
    const onFrame = async (now, md) => {
      if (settled) return;
      lastCall = performance.now();
      try {
        while (next < total && from + next / FPS <= md.mediaTime + 0.5 / FPS) emit();
        if (failed) return finish(failed);
        if (next >= total) return finish();
        if (venc.encodeQueueSize > 20) { // let the encoder catch up
          v.pause();
          while (venc.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 30));
          if (!document.hidden) await v.play();
        }
      } catch (e) { return finish(e); }
      v.requestVideoFrameCallback(onFrame);
    };
    const onVis = () => { if (document.hidden) v.pause(); else if (!settled) v.play().catch(() => {}); };
    document.addEventListener('visibilitychange', onVis);
    v.addEventListener('ended', () => { // the reel ran out: hold its last frame
      if (settled) return;
      try { while (next < total) emit(); finish(); } catch (e) { finish(e); }
    }, { once: true });
    // Watchdog: no new frame for 15 s while visible → give up (the live way takes over).
    const watch = setInterval(() => {
      if (document.hidden || venc.encodeQueueSize > 4) { lastCall = performance.now(); return; }
      if (performance.now() - lastCall > 15000) finish(new Error('stuck'));
    }, 1000);
    v.requestVideoFrameCallback(onFrame);
    v.play().catch(finish);
  });
  await venc.flush();
  venc.close();
  if (failed) throw failed;

  if (sound) {
    const aenc = new AudioEncoder({ output: (chunk, meta) => muxer.addAudioChunk(chunk, meta), error: (e) => { failed = e; } });
    aenc.configure({ codec: 'mp4a.40.2', sampleRate: sound.rate, numberOfChannels: 2, bitrate: 128_000 });
    const n = Math.min(sound.left.length, sound.right.length), block = 1024;
    for (let off = 0; off < n; off += block) {
      const len = Math.min(block, n - off);
      const data = new Float32Array(len * 2);
      data.set(sound.left.subarray(off, off + len), 0);
      data.set(sound.right.subarray(off, off + len), len);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: sound.rate, numberOfFrames: len, numberOfChannels: 2, timestamp: Math.round(off / sound.rate * 1e6), data });
      aenc.encode(ad);
      ad.close();
    }
    await aenc.flush();
    aenc.close();
    if (failed) throw failed;
  }
  muxer.finalize();
  if (onProgress) onProgress(1);
  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  if (blob.size < 10_000) throw new Error('empty');
  return new File([blob], 'story.mp4', { type: 'video/mp4' });
}

// ---- Live clip (fallback): plays once and records the canvas ------------------------------

async function videoClipLive(src, { start, seconds, text, onProgress, audio }) {
  const type = MP4_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
  if (!type) throw new Error('This browser can’t make the Story clip — use Chrome on a computer, or Safari on iPhone.');
  const { v, from, length } = await openVideo(src, start, seconds, false);

  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const layer = bannerLayer(text);
  const draw = () => {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    ctx.drawImage(v, ...cover(v.videoWidth || W, v.videoHeight || H));
    const a = bannerAlpha(length - (v.currentTime - from));
    if (a > 0) { ctx.globalAlpha = a; ctx.drawImage(layer, 0, 0); ctx.globalAlpha = 1; }
  };
  draw();

  const stream = c.captureStream(30);
  // The sound goes into the recording only (not the speakers). Browsers only allow sound
  // after a click, so the form starts the AudioContext when Save is clicked (audio option);
  // if sound is still blocked, the clip is made silent rather than getting stuck.
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = audio || (AC ? new AC() : null);
  let withSound = false;
  if (ac) {
    try {
      await Promise.race([ac.resume(), new Promise((_, rej) => setTimeout(() => rej(new Error('blocked')), 2500))]);
      if (ac.state === 'running') {
        const dest = ac.createMediaStreamDestination();
        ac.createMediaElementSource(v).connect(dest);
        dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
        withSound = true;
      }
    } catch (e) { /* silent clip */ }
  }
  if (!withSound) v.muted = true;

  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6_000_000, audioBitsPerSecond: 128_000 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((r) => { rec.onstop = r; });

  // Recorded time is wall-clock time, so a stalled video would leave a frozen stretch:
  // pause the recorder while the video is stuck, stop if it stays stuck, and never record
  // more than `length` seconds of actual playback. ('stalled' alone isn't used: it fires
  // on a slow download while the video keeps playing, which cut bits out of the clip.)
  let raf = 0, done = false, lastTime = from, lastMove = performance.now(), recorded = 0, runStart = 0;
  const stop = () => {
    if (done) return; done = true;
    v.pause();
    if (rec.state !== 'inactive') rec.stop();
  };
  const loop = () => {
    if (done) return;
    if (v.currentTime !== lastTime) {
      lastTime = v.currentTime; lastMove = performance.now();
      if (rec.state === 'paused') { rec.resume(); runStart = performance.now(); } // moving again
    }
    draw();
    const played = v.currentTime - from;
    if (onProgress) onProgress(Math.min(1, played / length));
    if (played >= length || v.ended) { stop(); return; }
    raf = v.requestVideoFrameCallback ? v.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
  };
  const onWait = () => { if (rec.state === 'recording') { rec.pause(); recorded += performance.now() - runStart; } };
  const onPlay = () => { if (rec.state === 'paused') { rec.resume(); runStart = performance.now(); } };
  v.addEventListener('waiting', onWait);
  v.addEventListener('playing', onPlay);
  rec.start(1000);
  runStart = performance.now();
  try { await v.play(); }
  catch (e) { v.muted = true; await v.play(); } // sound not allowed: record it silent
  loop();
  // Watchdog: frames stopped for 3 s (stuck file, hidden tab) or recorded time is up.
  const watch = setInterval(() => {
    const live = rec.state === 'recording' ? performance.now() - runStart : 0;
    if (performance.now() - lastMove > 3000) {
      if (rec.state === 'recording') { rec.pause(); recorded += performance.now() - runStart; }
      if (performance.now() - lastMove > 6000) stop();
    }
    if ((recorded + live) / 1000 >= length + 0.3) stop();
  }, 250);
  await stopped;
  clearInterval(watch);
  v.removeEventListener('waiting', onWait);
  v.removeEventListener('playing', onPlay);
  if (v.cancelVideoFrameCallback && raf) { try { v.cancelVideoFrameCallback(raf); } catch (e) { /* done */ } }
  stream.getTracks().forEach((t) => t.stop());
  if (ac && !audio) { try { await ac.close(); } catch (e) { /* closed */ } }
  const blob = new Blob(chunks, { type: 'video/mp4' });
  if (blob.size < 10_000) throw new Error('The Story clip came out empty — keep this tab open while saving and try again.');
  return new File([blob], 'story.mp4', { type: 'video/mp4' });
}

async function videoClip(src, opts) {
  if (canSteady()) {
    try { return await videoClipSteady(src, opts); }
    catch (e) { console.warn('Story clip: steady method failed, using live recording', e); }
  }
  return videoClipLive(src, opts);
}

// source: a File (just chosen) or a URL (an already-uploaded file's signed link).
export async function makeStoryClip(source, { isImage = false, start = 0, seconds = STORY_SECONDS, text = STORY_TEXT, onProgress, audio = null } = {}) {
  const url = typeof source === 'string' ? source : URL.createObjectURL(source);
  try {
    return isImage ? await photoClip(url, text) : await videoClip(url, { start, seconds, text, onProgress, audio });
  } finally {
    if (typeof source !== 'string') URL.revokeObjectURL(url);
  }
}

// Call synchronously inside the Save click, so the browser allows sound for the clip.
export function startStoryAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try { const ac = new AC(); ac.resume(); return ac; } catch (e) { return null; }
}
