// player.js -- the watch page's player (design section 7).
//
// - The state machine is machine.fpr's table, embedded in the page as JSON
//   (#vp-machine). This file only looks transitions up in it and runs what
//   entering a state means; it defines no states of its own.
// - Playback uses the browser's own HLS where it has it, and otherwise a small
//   MSE player: fetch, verify (every object is named by its SHA-256), append.
//   ?engine=mse or ?engine=native picks one.
// - The rendition choice is choose(), the twin of abr.fpr, in the same integer
//   arithmetic (every value stays below 2^53, so JavaScript computes exactly
//   what FP-RISC does; the browser check compares them on generated cases).
// - What the timing contract (section 7.3) needs is measured as it happens
//   and kept in window.vpMetrics.

// ---- rendition choice (abr.fpr) ------------------------------------------------------

const SCALE = 1000000000000;

// floor(a / b) for 0 <= a and 0 < b below 2^53: a float division can round up
// across an integer, so the quotient is corrected to the exact one
function idiv(a, b) {
  let q = Math.floor(a / b);
  while (q * b > a) q -= 1;
  while ((q + 1) * b <= a) q += 1;
  return q;
}

export function estimate(samples) {
  const recent = samples.slice(Math.max(0, samples.length - 5));
  let inverse = 0;
  for (const s of recent) inverse += idiv(SCALE, s < 1 ? 1 : s);
  if (recent.length === 0) return 0;
  if (inverse === 0) return -1;
  return idiv(8 * recent.length * SCALE, 10 * inverse);
}

function bandwidthAt(i, ladder) {
  return i >= 0 && i < ladder.length ? ladder[i][1] : 0;
}

function viewportCap(viewportH, ladder) {
  if (viewportH <= 0) return 0;
  for (let i = 0; i < ladder.length; i++) if (ladder[i][0] >= viewportH) return i;
  return ladder.length - 1;
}

function fits(est, ladder) {
  let best = 0;
  ladder.forEach(([, bw], i) => { if (est < 0 || bw <= est) best = i; });
  return best;
}

// ladder: [[height, bit/s], ...] lowest first; samples: bit/s, newest last
export function choose(s, ladder) {
  const v = viewportCap(s.viewportH, ladder);
  const limit = s.saveData && v > 1 ? 1 : v;
  const current = s.current < 0 ? 0 : s.current;
  const est = estimate(s.samples);
  const covers = (bw) => est < 0 || est >= bw;
  if (ladder.length === 0) return 0;
  if (current > limit) return limit;
  if (s.bufferMs > 10000 && current + 1 <= limit && s.samples.length > 0 && covers(bandwidthAt(current + 1, ladder))) {
    return current + 1;
  }
  if (s.samples.length > 0 && current > 0 && (s.bufferMs < 5000 || !covers(bandwidthAt(current, ladder)))) {
    const f = fits(est, ladder);
    return f < current - 1 ? f : current - 1;
  }
  return current;
}

// ---- playlists ---------------------------------------------------------------------------

class PlayerError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

function attributes(text) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(text))) out[m[1]] = m[2].startsWith('"') ? m[2].slice(1, -1) : m[2];
  return out;
}

function parseMultivariant(text, base) {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '#EXTM3U') throw new PlayerError('manifest', 'the manifest is not an HLS playlist');
  const audio = [];
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = attributes(line.slice(13));
      if (a.TYPE === 'AUDIO' && a.URI) audio.push({ group: a['GROUP-ID'], uri: new URL(a.URI, base).href, isDefault: a.DEFAULT === 'YES' });
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = attributes(line.slice(18));
      let j = i + 1;
      while (j < lines.length && (lines[j] === '' || lines[j].startsWith('#'))) j++;
      if (j >= lines.length) throw new PlayerError('manifest', 'a variant has no URI');
      const [width, height] = (a.RESOLUTION || '0x0').split('x').map(Number);
      variants.push({
        bandwidth: Number(a.BANDWIDTH) || 0, width, height,
        codecs: (a.CODECS || '').split(',').map((c) => c.trim()).filter(Boolean),
        audio: a.AUDIO, uri: new URL(lines[j], base).href,
      });
      i = j;
    }
  }
  if (variants.length === 0) throw new PlayerError('manifest', 'the manifest names no variant');
  variants.sort((x, y) => x.bandwidth - y.bandwidth);
  return { audio, variants };
}

function parseMedia(text, base) {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '#EXTM3U') throw new PlayerError('manifest', 'a media playlist is not an HLS playlist');
  let init = null;
  let pending = 0;
  let start = 0;
  const segments = [];
  for (const line of lines) {
    if (line.startsWith('#EXT-X-MAP:')) init = new URL(attributes(line.slice(11)).URI, base).href;
    else if (line.startsWith('#EXTINF:')) pending = parseFloat(line.slice(8));
    else if (line && !line.startsWith('#')) {
      segments.push({ uri: new URL(line, base).href, start, duration: pending });
      start += pending;
      pending = 0;
    }
  }
  if (!init) throw new PlayerError('manifest', 'a media playlist has no init segment (EXT-X-MAP)');
  return { init, segments, duration: start };
}

// ---- fetching what an object URL names --------------------------------------------------------

const hexOf = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const canVerify = !!(globalThis.crypto && crypto.subtle);

// the bytes of /o/<hash>, checked against the hash (section 4.3), and how long they took
async function fetchObject(url, signal) {
  const started = performance.now();
  let res;
  try {
    res = await fetch(url, { signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new PlayerError('network', `cannot fetch ${url}: ${e.message}`);
  }
  if (!res.ok) throw new PlayerError('network', `${url} answered ${res.status}`);
  const bytes = await res.arrayBuffer();
  const ms = performance.now() - started;
  const name = new URL(url, location.href).pathname.split('/').pop();
  if (canVerify && /^[0-9a-f]{64}$/.test(name)) {
    const got = hexOf(await crypto.subtle.digest('SHA-256', bytes));
    if (got !== name) throw new PlayerError('integrity', `${url} does not hash to its name`);
  }
  return { bytes, ms };
}

async function fetchText(url, signal) {
  return new TextDecoder().decode((await fetchObject(url, signal)).bytes);
}

// a fetch that fails for the network is tried again, twice, after a pause
async function withRetries(f, signal) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await f();
    } catch (e) {
      if (e.name === 'AbortError' || e.kind !== 'network' || attempt >= 2) throw e;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      if (signal && signal.aborted) throw e;
    }
  }
}

// ---- the MSE engine ----------------------------------------------------------------------------

const GOAL_MS = 30000;  // how much video to keep ahead (tests/abr.fpr replays the same goal)

const MediaSourceClass = globalThis.ManagedMediaSource || globalThis.MediaSource;

class Track {
  constructor(engine, kind, renditions) {
    this.engine = engine;
    this.kind = kind;
    this.renditions = renditions;  // [{ media, mime, height, bandwidth, initBytes }]
    this.current = 0;
    this.appendedInit = -1;
    this.next = 0;
    this.samples = [];
    this.inflight = null;
    this.buffer = null;
    this.mime = null;
    this.done = false;
  }

  get segments() { return this.renditions[this.current].media.segments; }

  indexAt(t) {
    const segs = this.segments;
    for (let i = 0; i < segs.length; i++) if (t < segs[i].start + segs[i].duration - 0.05) return i;
    return segs.length;
  }

  // a segment wholly inside what is already buffered need not be fetched again
  buffered(i) {
    const seg = this.segments[i];
    const ranges = this.buffer.buffered;
    for (let r = 0; r < ranges.length; r++) {
      if (ranges.start(r) <= seg.start + 0.1 && ranges.end(r) >= seg.start + seg.duration - 0.1) return true;
    }
    return false;
  }

  aheadMs() {
    const t = this.engine.video.currentTime;
    const ranges = this.buffer.buffered;
    for (let r = 0; r < ranges.length; r++) {
      if (ranges.start(r) <= t + 0.1 && ranges.end(r) > t) return Math.round((ranges.end(r) - t) * 1000);
    }
    return 0;
  }

  seek(t) {
    if (this.inflight) this.inflight.abort();
    this.next = this.indexAt(t);
    this.done = false;
  }

  pick() {
    if (this.kind !== 'video') return 0;
    const ladder = this.renditions.map((r) => [r.height, r.bandwidth]);
    const video = this.engine.video;
    const saveData = !!(navigator.connection && navigator.connection.saveData);
    return choose({
      bufferMs: this.aheadMs(), samples: this.samples,
      viewportH: Math.round(video.clientHeight * (globalThis.devicePixelRatio || 1)),
      current: this.current, saveData,
    }, ladder);
  }

  async run() {
    while (!this.engine.closed) {
      if (this.next >= this.segments.length) {
        this.done = true;
        this.engine.maybeEnd();
        await this.engine.nap();
        continue;
      }
      if (this.aheadMs() >= GOAL_MS) { await this.engine.nap(); continue; }
      if (this.buffered(this.next)) { this.next += 1; continue; }
      // audio is small and every rendition shares it: it keeps pace with the
      // video instead of racing ahead, so a video segment (above all the
      // first, and the first after a seek) has the link to itself
      if (this.kind !== 'video' && this.aheadMs() > this.engine.tracks[0].aheadMs()) { await this.engine.nap(); continue; }
      const chosen = this.pick();
      if (chosen !== this.current) {
        this.engine.player.switched(this.current, chosen, this.renditions);
        this.current = chosen;
      }
      const rendition = this.renditions[this.current];
      const index = this.next;
      const controller = new AbortController();
      this.inflight = controller;
      try {
        const got = await withRetries(() => fetchObject(this.segments[index].uri, controller.signal), controller.signal);
        if (this.appendedInit !== this.current) {
          if (this.mime !== rendition.mime && this.buffer.changeType) this.buffer.changeType(rendition.mime);
          this.mime = rendition.mime;
          await this.append(rendition.initBytes);
          this.appendedInit = this.current;
        }
        await this.append(got.bytes);
        if (this.kind === 'video') {
          this.samples.push(Math.round(got.bytes.byteLength * 8000 / Math.max(1, got.ms)));
          if (this.samples.length > 20) this.samples.shift();
        }
        if (this.next === index) this.next = index + 1;
        if (this.kind === 'video') this.engine.wake();  // the audio may have been waiting for this
      } catch (e) {
        if (e.name === 'AbortError') continue;  // a seek moved us
        this.engine.fail(e);
        return;
      } finally {
        if (this.inflight === controller) this.inflight = null;
      }
    }
  }

  async append(bytes) {
    const sb = this.buffer;
    for (let attempt = 0; ; attempt++) {
      if (sb.updating) await new Promise((r) => sb.addEventListener('updateend', r, { once: true }));
      try {
        await new Promise((resolve, reject) => {
          const done = () => { sb.removeEventListener('error', failed); resolve(); };
          const failed = () => { sb.removeEventListener('updateend', done); reject(new PlayerError('media', `the ${this.kind} buffer refused a segment`)); };
          sb.addEventListener('updateend', done, { once: true });
          sb.addEventListener('error', failed, { once: true });
          sb.appendBuffer(bytes);
        });
        return;
      } catch (e) {
        // full: drop what is well behind the playhead (never what is ahead) and try again
        if (e.name !== 'QuotaExceededError' || attempt >= 1) throw e;
        const behind = this.engine.video.currentTime - 10;
        if (behind <= 0) throw new PlayerError('media', `the ${this.kind} buffer is full`);
        await new Promise((r) => { sb.addEventListener('updateend', r, { once: true }); sb.remove(0, behind); });
      }
    }
  }
}

class MseEngine {
  constructor(player) {
    this.player = player;
    this.video = player.video;
    this.name = 'mse';
    this.closed = false;
    this.tracks = [];
    this.waiters = [];
    this.prepared = null;
  }

  // the playlists and init segments: small, so fetched as soon as the page has the pointer
  prepare(manifestPath) {
    if (!this.prepared) {
      const manifestUrl = new URL(manifestPath, location.href).href;
      this.prepared = (async () => {
        const top = parseMultivariant(await fetchText(manifestUrl), manifestUrl);
        const group = top.audio.filter((a) => a.group === top.variants[0].audio);
        const audioEntry = group.find((a) => a.isDefault) || group[0];
        const load = async (uri) => {
          const media = parseMedia(await fetchText(uri), uri);
          const initBytes = (await fetchObject(media.init)).bytes;
          return { media, initBytes };
        };
        const [videos, audio] = await Promise.all([
          Promise.all(top.variants.map((v) => load(v.uri))),
          audioEntry ? load(audioEntry.uri) : Promise.resolve(null),
        ]);
        return { top, videos, audio };
      })();
    }
    return this.prepared;
  }

  async open(manifestUrl) {
    if (!MediaSourceClass) throw new PlayerError('unsupported', 'this browser has neither HLS nor Media Source Extensions');
    const ms = new MediaSourceClass();
    this.ms = ms;
    const opened = new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    if (globalThis.ManagedMediaSource && ms instanceof globalThis.ManagedMediaSource) this.video.disableRemotePlayback = true;
    this.video.src = URL.createObjectURL(ms);
    const [{ top, videos, audio }] = await Promise.all([this.prepare(manifestUrl), opened]);
    const videoCodec = (v) => v.codecs.find((c) => c.startsWith('avc') || c.startsWith('hvc') || c.startsWith('av01')) || v.codecs[0];
    const audioCodec = top.variants[0].codecs.find((c) => c.startsWith('mp4a')) || 'mp4a.40.2';
    const videoTrack = new Track(this, 'video', top.variants.map((v, i) => ({
      media: videos[i].media, initBytes: videos[i].initBytes, height: v.height, bandwidth: v.bandwidth,
      mime: `video/mp4; codecs="${videoCodec(v)}"`,
    })));
    this.tracks = [videoTrack];
    if (audio) this.tracks.push(new Track(this, 'audio', [{ media: audio.media, initBytes: audio.initBytes, height: 0, bandwidth: 0, mime: `audio/mp4; codecs="${audioCodec}"` }]));
    for (const t of this.tracks) {
      const first = t.renditions[0].mime;
      if (!MediaSourceClass.isTypeSupported(first)) throw new PlayerError('unsupported', `this browser cannot play ${first}`);
      t.mime = first;
      t.buffer = ms.addSourceBuffer(first);
    }
    ms.duration = Math.max(...this.tracks.map((t) => t.segments.length ? t.renditions[0].media.duration : 0));
    this.renditionNames = top.variants.map((v) => `${v.height}p`);
    for (const t of this.tracks) t.run();
  }

  rendition() {
    return this.renditionNames ? this.renditionNames[this.tracks[0].current] : '';
  }

  seek(t) {
    for (const track of this.tracks) track.seek(t);
    this.wake();
  }

  nap() {
    return new Promise((r) => {
      const timer = setTimeout(r, 250);
      this.waiters.push(() => { clearTimeout(timer); r(); });
    });
  }

  wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  maybeEnd() {
    if (this.ms.readyState === 'open' && this.tracks.every((t) => t.done && !t.buffer.updating)) {
      try { this.ms.endOfStream(); } catch (e) { /* a buffer started updating: the next turn ends it */ }
    }
  }

  fail(e) {
    if (this.closed) return;
    this.player.fail(e);
  }

  close() {
    this.closed = true;
    this.wake();
    for (const t of this.tracks) if (t.inflight) t.inflight.abort();
  }
}

class NativeEngine {
  constructor(player) { this.player = player; this.video = player.video; this.name = 'native'; }
  prepare() { return Promise.resolve(); }
  async open(manifestUrl) { this.video.src = manifestUrl; }
  rendition() { return this.video.videoHeight ? `${this.video.videoHeight}p` : ''; }
  seek(t) { this.video.currentTime = t; }
  close() {}
}

// Section 4.1's format at its largest rung: H.264 High at level 4.0 (1080p)
// and AAC-LC. A browser whose MSE plays these plays every rung.
const FORMAT = ['video/mp4; codecs="avc1.640028"', 'audio/mp4; codecs="mp4a.40.2"'];

// The MSE player wherever this browser's MSE (or ManagedMediaSource) can play
// the format, and the browser's own HLS only where it cannot. The MSE player
// meets section 7.3's budgets. Chromium's own HLS moves up to 720p on a seek,
// misses the seek budget, and cannot be steered from the page (the owner's
// decision of 10 Dec 2026: docs/2026-12-10-MILESTONE-1.md).
// ?engine=mse or ?engine=native picks one.
function pickEngine() {
  const asked = new URLSearchParams(location.search).get('engine');
  if (asked === 'mse' || asked === 'native') return asked;
  return MediaSourceClass && FORMAT.every((t) => MediaSourceClass.isTypeSupported(t)) ? 'mse' : 'native';
}

// ---- the player ------------------------------------------------------------------------------

const WAITING = new Set(['LoadingPointer', 'LoadingManifest', 'Buffering', 'Stalled', 'Seeking']);
const RUNNING = new Set(['Playing', 'Buffering', 'Stalled', 'Seeking']);

// once the next frame has been painted, or after 50 ms if no frame comes (a hidden page)
const afterPaint = () => new Promise((resolve) => {
  const timer = setTimeout(resolve, 50);
  requestAnimationFrame(() => setTimeout(() => { clearTimeout(timer); resolve(); }, 0));
});

const clock = (s) => {
  const t = Math.max(0, Math.floor(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

class Player {
  constructor(root, machine) {
    this.root = root;
    this.machine = machine;
    this.state = machine.initial;
    this.errorFrom = machine.initial;
    this.id = root.dataset.video;
    this.video = root.querySelector('.vp-video');
    this.poster = root.querySelector('.vp-poster');
    this.big = root.querySelector('.vp-big');
    this.toggle = root.querySelector('.vp-toggle');
    this.time = root.querySelector('.vp-time');
    this.bar = root.querySelector('.vp-seek');
    this.label = root.querySelector('.vp-rendition');
    this.mute = root.querySelector('.vp-mute');
    this.full = root.querySelector('.vp-full');
    this.message = root.querySelector('.vp-message');
    this.spinTimer = 0;
    this.pointer = null;
    this.engineName = pickEngine();
    this.engine = this.engineName === 'mse' ? new MseEngine(this) : new NativeEngine(this);
    this.metrics = {
      engine: this.engineName, verified: this.engineName === 'mse' && canVerify,
      playPressed: null, firstFrame: null, firstFrameMs: null,
      seeks: [], switches: [], stalls: [], transitions: [], acks: [], errors: [],
    };
    globalThis.vpMetrics = this.metrics;
    globalThis.vpPlayer = this;
    this.pointerLoad = fetch(`/v/${encodeURIComponent(this.id)}`).then(async (res) => {
      if (!res.ok) throw new PlayerError('network', `the video's pointer answered ${res.status}`);
      return res.json();
    });
    // warm the small things up: they cost little and save round trips on play
    this.pointerLoad.then((p) => { this.pointer = p; return this.engine.prepare(`/o/${p.manifest}`); }).catch(() => {});
    this.wire();
    this.render();
  }

  // ---- the machine ----

  dispatch(event, detail) {
    const from = this.state;
    let to;
    if (from === 'Error') {
      if (event !== 'retry') return false;
      to = this.machine.resume[this.errorFrom];
    } else {
      const row = this.machine.transitions[from] || {};
      if (!(event in row)) return false;
      to = row[event];
    }
    if (to === 'Error') this.errorFrom = from;
    this.state = to;
    const at = performance.now();
    this.metrics.transitions.push({ from, event, to, at });
    if (to === 'Stalled') this.stalledAt = at;
    if (from === 'Stalled' && to !== 'Stalled') this.metrics.stalls.push({ at: this.stalledAt, ms: at - this.stalledAt });
    this.render(detail);
    if (from !== to || event === 'retry') Promise.resolve().then(() => this.enter(to, from));
    return true;
  }

  async enter(state, from) {
    if (state !== this.state) return;
    try {
      if (state === 'LoadingPointer') {
        this.pointer = await this.pointerLoad.catch(() => {
          this.pointerLoad = fetch(`/v/${encodeURIComponent(this.id)}`).then((r) => {
            if (!r.ok) throw new PlayerError('network', `the video's pointer answered ${r.status}`);
            return r.json();
          });
          return this.pointerLoad;
        });
        if (!this.pointer.manifest) throw new PlayerError('manifest', 'the pointer names no manifest');
        this.dispatch('pointerOk');
      } else if (state === 'LoadingManifest') {
        if (from === 'Error') this.renewEngine();
        // starting the media element is the heaviest thing a click does: it
        // waits until the press has been acknowledged on screen (section 7.3)
        await afterPaint();
        if (state !== this.state) return;
        await this.engine.open(`/o/${this.pointer.manifest}`);
        this.dispatch('manifestOk');
      } else if (state === 'Buffering' && from === 'LoadingManifest') {
        await this.video.play();
      } else if (state === 'Buffering' && from === 'Error') {
        // a failure ended the engine's work: start again where playback was
        this.renewEngine();
        await this.engine.open(`/o/${this.pointer.manifest}`);
        if (this.resumeAt) {
          this.engine.seek(this.resumeAt);
          this.video.currentTime = this.resumeAt;
        }
        await this.video.play();
      }
    } catch (e) {
      if (e.name === 'NotAllowedError') this.dispatch('pausedReady');  // the browser wants a click first
      else this.fail(e);
    }
  }

  renewEngine() {
    this.engine.close();
    this.engine = this.engineName === 'mse' ? new MseEngine(this) : new NativeEngine(this);
  }

  fail(e) {
    const kind = e.kind || (e.name === 'NotSupportedError' ? 'unsupported' : 'media');
    this.metrics.errors.push({ kind, message: String(e.message || e), at: performance.now() });
    this.failure = { kind, message: String(e.message || e) };
    this.resumeAt = this.video.currentTime;
    this.dispatch('fail', this.failure);
  }

  // ---- what each state looks like ----

  render() {
    const s = this.state;
    this.root.dataset.state = s;
    this.root.dataset.engine = this.engineName;
    const running = RUNNING.has(s) || s === 'LoadingPointer' || s === 'LoadingManifest';
    this.toggle.setAttribute('aria-label', running ? 'Pause' : 'Play');
    this.big.setAttribute('aria-label', s === 'Ended' ? 'Play again' : 'Play');
    clearTimeout(this.spinTimer);
    this.root.classList.remove('vp-spin');
    if (WAITING.has(s)) {
      // a spinner only after spinnerDelayMs, so short waits show nothing (section 7.1)
      this.spinTimer = setTimeout(() => { if (WAITING.has(this.state)) this.root.classList.add('vp-spin'); }, this.machine.spinnerDelayMs);
    }
    if (s === 'Error') {
      const f = this.failure || { kind: 'media', message: '' };
      const what = { network: 'The video could not be loaded.', integrity: 'The video failed its integrity check.',
        manifest: 'The video\'s description is damaged.', unsupported: 'This browser cannot play this video.',
        media: 'The video could not be played.' }[f.kind] || 'Something went wrong.';
      this.message.replaceChildren(document.createTextNode(`${what} `));
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'vp-retry';
      retry.textContent = 'Try again';
      retry.addEventListener('click', (ev) => this.input(ev, 'retry', () => this.dispatch('retry')));
      this.message.append(retry);
    } else {
      this.message.replaceChildren();
    }
    this.label.textContent = this.engine.rendition ? this.engine.rendition() : '';
  }

  // ---- inputs ----

  // every input is acknowledged on screen by the next frame (section 7.3: 50 ms);
  // how long that took is measured after the frame is painted
  input(ev, name, act) {
    const t0 = ev.timeStamp;
    act();
    requestAnimationFrame(() => setTimeout(() => this.metrics.acks.push({ input: name, ms: performance.now() - t0 }), 0));
  }

  play(ev) {
    if (this.state === 'Idle') {
      this.metrics.playPressed = ev.timeStamp;
      this.watchFirstFrame();
      // the click's user activation lets play() start sound later (section 7.4: nothing autoplays)
      this.dispatch('play');
    } else if (this.state === 'Paused') {
      this.dispatch('play');
      this.video.play().catch((e) => this.fail(e));
    } else if (this.state === 'Ended') {
      this.seek(ev, 0);
      this.video.play().catch((e) => this.fail(e));
    }
  }

  pause() {
    if (this.dispatch('pause')) this.video.pause();
  }

  togglePlay(ev) {
    if (RUNNING.has(this.state)) this.pause();
    else this.play(ev);
  }

  seek(ev, t) {
    const duration = this.duration();
    const target = Math.max(0, Math.min(t, duration ? duration - 0.05 : t));
    if (!this.dispatch('seek')) return;
    const record = { to: target, at: ev.timeStamp, frameMs: null, playingMs: null };
    this.metrics.seeks.push(record);
    this.seekRecord = record;
    this.engine.seek(target);
    if (this.engineName === 'mse') this.video.currentTime = target;
    this.paint();
  }

  watchFirstFrame() {
    if (!this.video.requestVideoFrameCallback) return;
    this.video.requestVideoFrameCallback((now, md) => {
      const shown = md && md.presentationTime ? md.presentationTime : now;
      this.metrics.firstFrame = shown;
      this.metrics.firstFrameMs = shown - this.metrics.playPressed;
      this.root.dataset.started = '';
    });
  }

  watchSeekFrame(record) {
    if (!this.video.requestVideoFrameCallback) return;
    const look = () => this.video.requestVideoFrameCallback((now, md) => {
      if (record !== this.seekRecord) return;
      const shown = md && md.presentationTime ? md.presentationTime : now;
      if (record.frameMs === null) record.frameMs = shown - record.at;
      if (this.video.paused) return;
      if (md && md.mediaTime !== undefined && md.mediaTime < record.to - 0.5) { look(); return; }
      record.playingMs = shown - record.at;
      this.dispatch('playing');
    });
    look();
  }

  duration() {
    const d = this.video.duration;
    if (Number.isFinite(d) && d > 0) return d;
    return this.pointer && this.pointer.duration_ms ? this.pointer.duration_ms / 1000 : 0;
  }

  switched(from, to, renditions) {
    this.metrics.switches.push({ from: renditions[from].height, to: renditions[to].height, at: performance.now(), mediaTime: this.video.currentTime });
  }

  paint() {
    const t = this.video.currentTime;
    const d = this.duration();
    this.time.textContent = `${clock(t)} / ${clock(d)}`;
    if (!this.dragging) this.bar.value = String(Math.round(t * 1000));
    if (d) this.bar.max = String(Math.round(d * 1000));
    this.label.textContent = this.engine.rendition();
  }

  wire() {
    const v = this.video;
    this.big.addEventListener('click', (ev) => this.input(ev, 'play', () => this.play(ev)));
    this.toggle.addEventListener('click', (ev) => this.input(ev, 'toggle', () => this.togglePlay(ev)));
    this.poster.addEventListener('click', (ev) => this.input(ev, 'play', () => this.play(ev)));
    v.addEventListener('click', (ev) => this.input(ev, 'toggle', () => this.togglePlay(ev)));
    this.bar.addEventListener('input', () => {
      this.dragging = true;
      this.time.textContent = `${clock(Number(this.bar.value) / 1000)} / ${clock(this.duration())}`;
    });
    this.bar.addEventListener('change', (ev) => this.input(ev, 'seek', () => {
      this.dragging = false;
      this.seek(ev, Number(this.bar.value) / 1000);
    }));
    this.mute.addEventListener('click', (ev) => this.input(ev, 'mute', () => {
      v.muted = !v.muted;
      this.root.toggleAttribute('data-muted', v.muted);
      this.mute.setAttribute('aria-label', v.muted ? 'Unmute' : 'Mute');
    }));
    this.full.addEventListener('click', (ev) => this.input(ev, 'fullscreen', () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (this.root.requestFullscreen) this.root.requestFullscreen();
    }));
    this.root.addEventListener('keydown', (ev) => {
      if (ev.target === this.bar && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) return;
      const key = ev.key.toLowerCase();
      if (key === ' ' || key === 'k') { ev.preventDefault(); this.input(ev, 'toggle', () => this.togglePlay(ev)); }
      else if (key === 'arrowleft') { ev.preventDefault(); this.input(ev, 'seek', () => this.seek(ev, v.currentTime - 5)); }
      else if (key === 'arrowright') { ev.preventDefault(); this.input(ev, 'seek', () => this.seek(ev, v.currentTime + 5)); }
      else if (key === 'm') this.mute.click();
      else if (key === 'f') this.full.click();
    });
    // the media element's events, named as the table names them
    v.addEventListener('playing', () => this.dispatch('playing'));
    v.addEventListener('waiting', () => this.dispatch('waiting'));
    v.addEventListener('pause', () => { if (!v.ended && !v.seeking) this.dispatch('pause'); });
    v.addEventListener('seeked', () => {
      this.dispatch('seeked');
      if (this.seekRecord) this.watchSeekFrame(this.seekRecord);
      if (v.paused) this.dispatch('pausedReady');
    });
    v.addEventListener('ended', () => this.dispatch('end'));
    v.addEventListener('error', () => {
      const e = v.error;
      if (this.engine.closed) return;
      this.fail(new PlayerError(e && e.code === 4 ? 'unsupported' : 'media', e ? (e.message || `media error ${e.code}`) : 'media error'));
    });
    v.addEventListener('timeupdate', () => this.paint());
    v.addEventListener('durationchange', () => this.paint());
    v.addEventListener('resize', () => this.paint());
  }
}

const machine = JSON.parse(document.getElementById('vp-machine').textContent);
for (const root of document.querySelectorAll('.vp[data-video]')) new Player(root, machine);
