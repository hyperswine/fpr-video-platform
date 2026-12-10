// tests/browser/playback.cjs -- the video platform in a real browser: the
// std/live application `vp serve` with std/media's player, against the
// design's timing contract (section 7.3). tools/check-browser.sol runs it with
// an origin serving the sample; it can also be run by hand:
//
//   node tests/browser/playback.cjs BASE_URL [RESULTS_JSON]
//
// It reads std/media's metric marks (performance.mark entries named media:*,
// fprisc's docs/2026-12-10-STD-MEDIA.md, S7) and the client fields std/livejs
// paints (live:locals). It checks:
//   - an object Range request: 206 with the bytes asked for;
//   - without scripts: the browser's own controls, the progressive MP4 and
//     the poster, and none of std's controls;
//   - the index links to the watch page, and following the link keeps the
//     document (std/live's routes);
//   - RUNS times, over an emulated 5 Mbit/s link with 20 ms added to every
//     request, on a cold cache:
//       play pressed -> first frame shown, by MSE        budget 1000 ms (median)
//       seek into media not yet fetched -> playing      budget 1500 ms (median)
//       a keyboard seek (ArrowRight) plays on
//       the session hears Playing (the page's play count goes up by one)
//       k pauses
//       any input -> acknowledged on the page            budget 50 ms (every one)
//   - an object that does not hash to its name (each response rewritten in
//     the browser) stops playback with an integrity error, and Retry plays.
//
// Needs Playwright (NODE_PATH) and a Chromium with H.264 and AAC; CHROME_BIN
// points at the browser when Playwright's own is not installed (the headless
// shell has MSE and no native HLS, so MSE is what plays).

const fs = require('fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const [base, resultsPath] = process.argv.slice(2);
if (!base) {
  console.error('usage: node tests/browser/playback.cjs BASE_URL [RESULTS_JSON]');
  process.exit(2);
}
const VIDEO = process.env.VIDEO || 'sample';
const RUNS = Number(process.env.RUNS || 3);
const RATE = 5000000;   // bit/s (section 7.3: "on a 5 Mbit/s link")
const LATENCY_MS = 20;  // added to every request
const BUDGET = { firstFrameMs: 1000, seekMs: 1500, ackMs: 50 };
const SEEK_TO = 24000;  // ms: well past what a second of playback has fetched

const pass = (what) => console.log('PASS ' + what);
const median = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};
const round = (x) => (typeof x === 'number' ? Math.round(x) : x);

const marks = (page) => page.evaluate(() => performance.getEntriesByType('mark')
  .filter((m) => m.name.startsWith('media:')).map((m) => ({ name: m.name, detail: m.detail || {} })));
const named = (all, name) => all.filter((m) => m.name === name);
const local = (page, name) => page.evaluate((k) => (window.__locals || {})[k], name);
const waitLocal = (page, name, value, timeout) => page.waitForFunction(([k, v]) => (window.__locals || {})[k] === v, [name, value], { timeout: timeout || 20000, polling: 20 })
  .catch(async () => { throw new Error(`the page's ${name} never became ${value} (it is ${await local(page, name)})`); });
const playsShown = (page) => page.evaluate(() => {
  const m = /(\d+) plays?\b/.exec(document.body.innerText);
  return m ? Number(m[1]) : null;
});

async function open(browser, options) {
  const context = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 800 } }, options || {}));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.addInitScript(() => {
    document.addEventListener('live:locals', (e) => { window.__locals = e.detail; });
  });
  return { context, page, errors };
}

async function throttle(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: LATENCY_MS, downloadThroughput: RATE / 8, uploadThroughput: RATE / 8,
  });
}

// the pointer, read the way any client may: /v/ID
async function pointer() {
  const res = await fetch(`${base}/v/${VIDEO}`);
  assert.equal(res.status, 200, `/v/${VIDEO}`);
  return res.json();
}

async function rangeRequest(p) {
  const whole = Buffer.from(await (await fetch(`${base}/o/${p.progressive}`)).arrayBuffer());
  const res = await fetch(`${base}/o/${p.progressive}`, { headers: { range: 'bytes=100-199' } });
  assert.equal(res.status, 206, 'a range of the progressive file');
  assert.equal(res.headers.get('content-range'), `bytes 100-199/${whole.length}`);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(whole.subarray(100, 200)), 'the range\'s bytes');
  const suffix = await fetch(`${base}/o/${p.progressive}`, { headers: { range: 'bytes=-10' } });
  assert.equal(suffix.status, 206, 'a suffix range');
  assert.ok(Buffer.from(await suffix.arrayBuffer()).equals(whole.subarray(whole.length - 10)), 'the suffix\'s bytes');
  assert.equal((await fetch(`${base}/o/${p.progressive}`, { headers: { range: `bytes=${whole.length}-` } })).status, 416, 'past the end');
  pass(`objects: Range 206 (bytes 100-199 of ${whole.length}), suffix 206, past the end 416`);
}

async function noScripts(browser, p) {
  const { context, page } = await open(browser, { javaScriptEnabled: false });
  await page.goto(`${base}/watch/${VIDEO}`);
  const doc = await page.content();
  const tag = (/<video[^>]*>/.exec(doc) || [''])[0];
  for (const want of [' controls', `src="/o/${p.progressive}"`, `poster="/o/${p.poster}"`])
    assert.ok(tag.includes(want), `the video element has ${want}: ${tag}`);
  assert.equal(await page.locator('[data-media-cmd]').count(), 0, 'std\'s controls are not in the document');
  assert.ok(doc.includes(`href="/o/${p.progressive}"`), 'the MP4 link');
  assert.ok(doc.includes(`<title>${p.title}</title>`), 'the title');
  await context.close();
  pass('without scripts: the browser\'s own controls, the progressive MP4 and the poster; none of std\'s controls');
}

async function navigation(browser, p) {
  const { context, page, errors } = await open(browser);
  await page.goto(`${base}/`);
  await page.evaluate(() => { window.__sameDocument = true; });
  await page.click(`a[href="/watch/${VIDEO}"]`);
  await page.waitForSelector('video[data-media]:not([controls])', { timeout: 10000 });
  assert.equal(await page.evaluate(() => window.__sameDocument), true, 'the link kept the document');
  assert.equal(new URL(page.url()).pathname, `/watch/${VIDEO}`);
  assert.equal(await page.title(), p.title, 'the title follows the page');
  await page.goBack();
  await page.waitForFunction(() => !document.querySelector('video'), null, { timeout: 10000 });
  assert.equal(await page.evaluate(() => window.__sameDocument), true, 'back kept the document too');
  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
  pass('the index links to the watch page; the link and back keep the document');
}

async function once(browser, run) {
  const { context, page, errors } = await open(browser);
  await throttle(context, page);
  try {
    await page.goto(`${base}/watch/${VIDEO}`, { waitUntil: 'load' });
    await page.waitForSelector('video[data-media]:not([controls])', { timeout: 10000 });
    const playsBefore = await playsShown(page);
    await page.click('button[aria-label="Play"]');
    await waitLocal(page, 'player_state', 'Playing');
    await page.waitForFunction((n) => {
      const m = /(\d+) plays?\b/.exec(document.body.innerText);
      return m && Number(m[1]) === n + 1;
    }, playsBefore, { timeout: 10000 })
      .catch(async () => { throw new Error(`the session never counted the play: ${await playsShown(page)} (was ${playsBefore})`); });
    await page.waitForFunction(() => performance.getEntriesByName('media:first-frame').length >= 1, null, { timeout: 10000 });
    let all = await marks(page);
    const first = named(all, 'media:first-frame');
    assert.equal(first.length, 1, 'one first frame');
    assert.equal(first[0].detail.engine, 'mse', 'MSE plays here');

    // a keyboard seek plays on
    await page.waitForFunction(() => document.querySelector('video').currentTime > 1, null, { timeout: 10000 });
    const before = await page.evaluate(() => document.querySelector('video').currentTime);
    await page.focus('[data-media-screen]');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => performance.getEntriesByName('media:seek-playing').length >= 1, null, { timeout: 15000 });
    const after = await page.evaluate(() => document.querySelector('video').currentTime);
    assert.ok(after > before + 4, `ArrowRight seeks 5 s: ${before} -> ${after}`);
    await waitLocal(page, 'player_state', 'Playing');
    const keySeekMs = named(await marks(page), 'media:seek-playing')[0].detail.ms;

    // the seek bar, into media not yet fetched
    const fetched = await page.evaluate((t) => {
      const b = document.querySelector('video').buffered;
      for (let i = 0; i < b.length; i++) if (b.start(i) <= t && b.end(i) > t + 0.5) return true;
      return false;
    }, SEEK_TO / 1000);
    await page.evaluate((ms) => {
      const s = document.querySelector('input[data-media-seek]');
      s.value = String(ms);
      s.dispatchEvent(new Event('input', { bubbles: true }));
      s.dispatchEvent(new Event('change', { bubbles: true }));
    }, SEEK_TO);
    await page.waitForFunction(() => performance.getEntriesByName('media:seek-playing').length >= 2, null, { timeout: 15000 });
    const barSeek = named(await marks(page), 'media:seek-playing')[1].detail.ms;
    const at = await page.evaluate(() => document.querySelector('video').currentTime);
    assert.ok(Math.abs(at - SEEK_TO / 1000) < 3, `the seek bar moved the player to ${SEEK_TO / 1000} s: ${at}`);

    // pause from the keyboard
    await page.focus('[data-media-screen]');
    await page.keyboard.press('k');
    await waitLocal(page, 'player_state', 'Paused');
    assert.ok(await page.evaluate(() => document.querySelector('video').paused), 'the element is paused');
    // play, ArrowRight, the seek bar and k: four inputs, each marked once acknowledged
    await page.waitForFunction(() => performance.getEntriesByName('media:input').length >= 4, null, { timeout: 5000 })
      .catch(async () => { throw new Error('inputs measured: ' + JSON.stringify(named(await marks(page), 'media:input'))); });

    all = await marks(page);
    const inputs = named(all, 'media:input');
    const stalls = named(all, 'media:stall');
    const switches = named(all, 'media:switch');
    assert.deepEqual(errors, [], 'no page errors');
    return {
      run, firstFrameMs: first[0].detail.ms, keySeekMs, seekMs: barSeek, seekFetched: fetched,
      inputs: inputs.map((m) => ({ input: m.detail.input, ms: m.detail.ms })),
      stalls: stalls.map((m) => m.detail.ms), switches: switches.map((m) => m.detail),
      rendition: await local(page, 'player_rendition'),
    };
  } finally {
    await context.close();
  }
}

async function integrity(browser) {
  const { context, page, errors } = await open(browser);
  let tamper = true, tampered = 0;
  // every object but a playlist comes back with its last byte changed
  await page.route('**/o/*', async (route) => {
    try {
      const response = await route.fetch();
      const body = Buffer.from(await response.body());
      if (tamper && body.length > 0 && !body.subarray(0, 7).equals(Buffer.from('#EXTM3U'))) {
        body[body.length - 1] ^= 1;
        tampered++;
      }
      await route.fulfill({ response, body });
    } catch (e) {
      // the page went away while this object was in flight
    }
  });
  await page.goto(`${base}/watch/${VIDEO}`);
  await page.waitForSelector('video[data-media]:not([controls])');
  await page.click('button[aria-label="Play"]');
  await waitLocal(page, 'player_state', 'Error');
  assert.equal(await local(page, 'player_error'), 'integrity');
  assert.ok(await page.locator('text=does not hash to its name').isVisible(), 'the error says why');
  assert.ok(named(await marks(page), 'media:error').some((m) => m.detail.kind === 'integrity'), 'an error mark');
  tamper = false;
  await page.click('text=Try again');
  await waitLocal(page, 'player_state', 'Playing');
  assert.deepEqual(errors.filter((e) => !e.includes('does not hash')), [], 'no other page errors');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await context.close();
  pass(`an object that does not hash to its name (${tampered} rewritten) stopped playback with an integrity error; Retry played`);
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {});
  const results = { base, video: VIDEO, runs: [], budget: BUDGET };
  let failed = false;
  try {
    const p = await pointer();
    await rangeRequest(p);
    await noScripts(browser, p);
    await navigation(browser, p);
    for (let i = 1; i <= RUNS; i++) {
      const r = await once(browser, i);
      results.runs.push(r);
      console.log(`run ${i}: first frame ${round(r.firstFrameMs)} ms, ArrowRight to playing ${round(r.keySeekMs)} ms, seek bar to ${SEEK_TO / 1000} s ${round(r.seekMs)} ms${r.seekFetched ? ' (already fetched)' : ''}, inputs ${r.inputs.map((x) => `${x.input} ${round(x.ms)}`).join(', ')}, stalls ${r.stalls.length}, rendition ${r.rendition}`);
    }
    const first = median(results.runs.map((r) => r.firstFrameMs));
    const seek = median(results.runs.map((r) => r.seekMs));
    const acks = results.runs.flatMap((r) => r.inputs.map((x) => x.ms));
    results.median = { firstFrameMs: first, seekMs: seek, keySeekMs: median(results.runs.map((r) => r.keySeekMs)), maxAckMs: Math.max(...acks) };
    pass(`MSE first frame, median of ${RUNS}: ${round(first)} ms (budget ${BUDGET.firstFrameMs})`);
    pass(`a keyboard seek played on (median ${round(results.median.keySeekMs)} ms); the session heard Playing (the play count rose by one each run); k paused`);
    pass(`seek into media not yet fetched to playing, median: ${round(seek)} ms (budget ${BUDGET.seekMs})`);
    pass(`${acks.length} inputs, the slowest acknowledged in ${round(results.median.maxAckMs)} ms (budget ${BUDGET.ackMs})`);
    const misses = [];
    if (!(first <= BUDGET.firstFrameMs)) misses.push(`first frame ${round(first)} ms`);
    if (!(seek <= BUDGET.seekMs)) misses.push(`seek ${round(seek)} ms`);
    if (!acks.every((ms) => ms < BUDGET.ackMs)) misses.push(`an input took ${round(results.median.maxAckMs)} ms`);
    if (results.runs.some((r) => r.inputs.length < 4)) misses.push('fewer than four inputs measured in a run');
    if (misses.length) throw new Error(`budgets missed: ${misses.join('; ')}`);
    await integrity(browser);
  } catch (e) {
    failed = true;
    results.failure = String(e && e.stack || e);
    console.error('FAIL ' + results.failure);
  } finally {
    await browser.close();
    if (resultsPath) fs.writeFileSync(resultsPath, JSON.stringify(results, null, 1) + '\n');
  }
  process.exitCode = failed ? 1 : 0;
})();
