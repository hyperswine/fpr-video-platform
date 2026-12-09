// tests/browser/playback.cjs -- playback in a real browser, against the
// timing contract of the design's section 7.3. tools/check-browser.sol runs
// it with an origin serving the sample; it can also be run by hand:
//
//   node tests/browser/playback.cjs BASE_URL VECTORS_JSON [RESULTS_JSON]
//
// Over an emulated 5 Mbit/s link with 20 ms added to every request it checks:
//   - navigation to the player with its poster, warm cache   budget 200 ms
// and for each engine (MSE, and the browser's own HLS), RUNS times on a cold cache:
//   - play pressed -> first frame shown                      budget 1000 ms (median)
//   - seek into media not yet fetched -> playing frames      budget 1500 ms (median)
//   - any input -> acknowledged on screen                    budget 50 ms (every one)
//   - no stall; the end, then play again; a pause from the keyboard
//   - every transition the player made is one machine.fpr's table has
// and once: web/player.js's choose() against abr.fpr's on every vector.
//
// The budgets bind the engine the page picks in this browser when no ?engine=
// asks: the MSE player wherever MSE can play the stream, so MSE in Chromium.
// The other engine is measured the same way, and its misses are reported for
// information: no viewer of this browser gets it. Every other check applies
// to both engines.
//
// A miss fails the check unless KNOWN lists it, with its reason; known misses
// are printed on every run all the same.
//
// Needs Playwright (NODE_PATH) and a Chromium with H.264 and AAC; CHROME_BIN
// points at the browser when Playwright's own is not installed.

const fs = require('fs');
const { chromium } = require('playwright');

const [base, vectorsPath, resultsPath] = process.argv.slice(2);
if (!base || !vectorsPath) {
  console.error('usage: node tests/browser/playback.cjs BASE_URL VECTORS_JSON [RESULTS_JSON]');
  process.exit(2);
}
const VIDEO = process.env.VIDEO || 'sample';
const RUNS = Number(process.env.RUNS || 3);
const RATE = 5000000;   // bit/s (section 7.3: "on a 5 Mbit/s link")
const LATENCY_MS = 20;  // added to every request
const BUDGET = { posterMs: 200, firstFrameMs: 1000, seekMs: 1500, ackMs: 50 };
const SEEK_TO = 24;     // s: well past what a second of playback has fetched

// Misses this check knows of and does not fail on, each with its reason, as
// { engine, budget, why }: each one an open decision in the README. None now.
const KNOWN = [];

const median = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};
const round = (x) => (typeof x === 'number' ? Math.round(x) : x);

async function throttle(context, page, cacheDisabled) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: LATENCY_MS, downloadThroughput: RATE / 8, uploadThroughput: RATE / 8,
  });
}

// the index, then the video's link, twice: the second time everything the
// page needs is in the browser's cache, as it is for a returning viewer; the
// poster should be the largest thing painted, and how soon is the measure
async function navigation(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await throttle(context, page, false);
  const visit = async () => {
    await page.goto(`${base}/`, { waitUntil: 'load' });
    await Promise.all([page.waitForURL(`**/watch/${VIDEO}`), page.click(`a[href="/watch/${VIDEO}"]`)]);
    await page.waitForFunction(() => document.querySelector('.vp-poster').complete);
    // the poster's own paint entry; if none comes, what was painted largest
    return page.evaluate(() => new Promise((resolve) => {
      let last = null;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          last = e;
          if (e.element && e.element.classList.contains('vp-poster')) resolve({ ms: e.renderTime || e.startTime, element: 'vp-poster' });
        }
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      setTimeout(() => resolve({ ms: last ? last.renderTime || last.startTime : null, element: last && last.element ? last.element.className : null }), 5000);
    }));
  };
  const cold = await visit();
  const warm = await visit();
  await context.close();
  return { coldMs: cold.ms, warmMs: warm.ms, element: warm.element, coldElement: cold.element };
}

// the engine the watch page picks in this browser when no ?engine= asks
async function defaultEngine(browser) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`${base}/watch/${VIDEO}`, { waitUntil: 'load' });
    return await page.evaluate(() => vpPlayer.engineName);
  } finally {
    await context.close();
  }
}

async function once(browser, engine) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  await throttle(context, page, true);
  const wait = (f, arg, ms = 20000) => page.waitForFunction(f, arg, { timeout: ms, polling: 20 });
  const acks = () => page.evaluate(() => vpMetrics.acks.length);
  try {
    await page.goto(`${base}/watch/${VIDEO}?engine=${engine}`, { waitUntil: 'load' });
    // what the page has before a viewer presses play: the pointer, and for
    // MSE the playlists and init segments it warms up
    await wait(() => window.vpPlayer && window.vpPlayer.pointer);
    await page.evaluate(async () => { if (vpPlayer.engine.prepared) await vpPlayer.engine.prepared; return true; });
    const posterFirst = await page.evaluate(() => !document.querySelector('.vp').hasAttribute('data-started')
      && getComputedStyle(document.querySelector('.vp-poster')).display !== 'none');

    await page.click('.vp-big');
    await wait(() => vpMetrics.firstFrameMs !== null);
    const posterGone = await page.evaluate(() => getComputedStyle(document.querySelector('.vp-poster')).display === 'none');
    await wait(() => vpPlayer.state === 'Playing' && document.querySelector('video').currentTime > 1);

    // seek by clicking the bar where SEEK_TO is; for MSE, whether that was
    // fetched already (Chromium's own HLS reports the whole video as buffered)
    const bar = await page.locator('.vp-seek').boundingBox();
    const max = await page.evaluate(() => Number(document.querySelector('.vp-seek').max));
    const fetched = await page.evaluate((t) => {
      const b = document.querySelector('video').buffered;
      for (let i = 0; i < b.length; i++) if (b.start(i) <= t && b.end(i) > t + 0.5) return true;
      return false;
    }, SEEK_TO);
    await page.mouse.click(bar.x + bar.width * (SEEK_TO * 1000 / max), bar.y + bar.height / 2);
    await wait(() => { const s = vpMetrics.seeks[vpMetrics.seeks.length - 1]; return s && s.playingMs !== null; });
    const seek = await page.evaluate(() => vpMetrics.seeks[vpMetrics.seeks.length - 1]);

    // the end, then play again from the start
    await page.evaluate(() => vpPlayer.seek({ timeStamp: performance.now() }, vpPlayer.duration() - 1.5));
    await wait(() => vpPlayer.state === 'Ended');
    await page.click('.vp-big');
    await wait(() => vpPlayer.state === 'Playing' && document.querySelector('video').currentTime < 10);

    // pause from the keyboard, and wait for that input's acknowledgement too
    const before = await acks();
    await page.focus('.vp');
    await page.keyboard.press('k');
    await wait(() => vpPlayer.state === 'Paused', null, 5000);
    await wait((n) => vpMetrics.acks.length > n, before, 5000);

    const m = await page.evaluate(() => JSON.parse(JSON.stringify(window.vpMetrics)));
    const strays = await page.evaluate(() => vpMetrics.transitions.filter((t) =>
      !(t.from === 'Error' && t.event === 'retry') && (vpPlayer.machine.transitions[t.from] || {})[t.event] !== t.to)
      .map((t) => `${t.from} -${t.event}-> ${t.to}`));
    const script = await page.evaluate(() => document.querySelector('script[type=module]').src);
    const slowest = m.acks.reduce((a, b) => (b.ms > a.ms ? b : a), { input: '-', ms: 0 });
    return {
      engine: m.engine, verified: m.verified, firstFrameMs: m.firstFrameMs,
      seekMs: seek.playingMs, seekTo: seek.to, seekAlreadyFetched: engine === 'mse' ? fetched : null,
      acks: m.acks, slowestAck: slowest,
      stallMs: m.stalls.reduce((t, s) => t + s.ms, 0), switches: m.switches.map((s) => `${s.from}->${s.to}`),
      transitions: m.transitions.map((t) => `${t.from}-${t.event}->${t.to}`),
      strays, errors: m.errors, problems, posterFirst, posterGone, script, page,
      close: () => context.close(),
    };
  } catch (e) {
    const state = await page.evaluate(() => window.vpPlayer && { state: vpPlayer.state, metrics: vpMetrics }).catch(() => null);
    await context.close();
    throw new Error(`${engine}: ${e.message}\n${JSON.stringify(state)}\n${problems.join('\n')}`);
  }
}

(async () => {
  const vectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
  const results = { browser: browser.version(), rate: RATE, latencyMs: LATENCY_MS, runs: RUNS, budget: BUDGET, defaultEngine: null, navigation: null, engines: {}, abr: null };
  const failures = [];
  const known = [];
  const info = [];
  const miss = (engine, budget, text) => {
    const k = KNOWN.find((x) => x.engine === engine && x.budget === budget);
    if (k) known.push(`${text}; known: ${k.why}`);
    else failures.push(text);
  };
  // a budget binds the engine this browser's viewers get; the other's misses are reported
  const over = (engine, budget, text) => (engine === results.defaultEngine ? miss(engine, budget, text) : info.push(text));
  try {
    results.defaultEngine = await defaultEngine(browser);
    if (results.defaultEngine !== 'mse') failures.push(`the page picked the ${results.defaultEngine} engine by default; the MSE player comes first where MSE can play the stream`);
    results.navigation = await navigation(browser);
    if (results.navigation.element !== 'vp-poster' || results.navigation.coldElement !== 'vp-poster') {
      failures.push(`navigation: the poster was not painted as the largest thing (${results.navigation.coldElement}, ${results.navigation.element})`);
    }
    if (!(results.navigation.warmMs <= BUDGET.posterMs)) miss('page', 'posterMs', `navigation to the poster took ${round(results.navigation.warmMs)} ms with a warm cache (budget ${BUDGET.posterMs})`);

    for (const engine of ['mse', 'native']) {
      const runs = [];
      for (let i = 0; i < RUNS; i++) {
        const r = await once(browser, engine);
        if (!results.abr) {
          // abr.fpr's answers against player.js's, in the page the player runs in
          const differ = await r.page.evaluate(async ({ src, vectors }) => {
            const m = await import(src);
            return vectors.map((v, i) => ({ i, want: v.want, got: m.choose(v, v.ladder) })).filter((x) => x.got !== x.want);
          }, { src: r.script, vectors });
          results.abr = { cases: vectors.length, differ };
          if (differ.length) failures.push(`ABR: player.js differs from abr.fpr on ${differ.length} of ${vectors.length} cases, first ${JSON.stringify(vectors[differ[0].i])}`);
        }
        await r.close();
        delete r.page; delete r.close;
        runs.push(r);
        if (r.engine !== engine) failures.push(`${engine}: the page chose the ${r.engine} engine`);
        if (r.errors.length || r.problems.length) failures.push(`${engine}: ${JSON.stringify(r.errors.concat(r.problems))}`);
        if (r.strays.length) failures.push(`${engine}: transitions not in the table: ${r.strays.join(', ')}`);
        if (!r.posterFirst || !r.posterGone) failures.push(`${engine}: the poster should show until the first frame (${r.posterFirst}, ${r.posterGone})`);
        if (r.slowestAck.ms > BUDGET.ackMs) over(engine, 'ackMs', `${engine}: the ${r.slowestAck.input} input took ${round(r.slowestAck.ms)} ms to acknowledge (budget ${BUDGET.ackMs})`);
        if (r.stallMs > 0) over(engine, 'stall', `${engine}: playback stalled for ${round(r.stallMs)} ms on a link it should not stall on`);
        if (r.seekAlreadyFetched) failures.push(`${engine}: the seek landed in media already fetched, so it measured nothing`);
        if (engine === 'mse' && !r.verified) failures.push('mse: objects were not checked against their hashes');
      }
      const first = median(runs.map((r) => r.firstFrameMs));
      const seek = median(runs.map((r) => r.seekMs));
      results.engines[engine] = { firstFrameMs: first, seekMs: seek, runs };
      if (!(first <= BUDGET.firstFrameMs)) over(engine, 'firstFrameMs', `${engine}: play to first frame took ${round(first)} ms (budget ${BUDGET.firstFrameMs})`);
      if (!(seek <= BUDGET.seekMs)) over(engine, 'seekMs', `${engine}: seek to playing took ${round(seek)} ms (budget ${BUDGET.seekMs})`);
    }
  } finally {
    await browser.close();
  }

  const line = (cells) => cells.map((c, i) => String(c).padEnd(i === 0 ? 8 : 24)).join('');
  console.log(`Chromium ${results.browser}, ${RATE / 1e6} Mbit/s with ${LATENCY_MS} ms added to each request`);
  console.log(`navigation to the poster: ${round(results.navigation.warmMs)} ms with a warm cache (budget ${BUDGET.posterMs}), ${round(results.navigation.coldMs)} ms cold`);
  console.log(`the page picks ${results.defaultEngine} here: the budgets bind it, and the other engine is measured for information`);
  console.log(`${RUNS} cold runs per engine: the median, then each run in brackets`);
  console.log(line(['engine', 'play -> first frame', 'seek -> playing', 'slowest input', 'stalls', 'switches']));
  for (const [engine, e] of Object.entries(results.engines)) {
    const slow = e.runs.reduce((a, r) => (r.slowestAck.ms > a.ms ? r.slowestAck : a), { input: '-', ms: 0 });
    console.log(line([engine,
      `${round(e.firstFrameMs)} ms [${e.runs.map((r) => round(r.firstFrameMs)).join(' ')}]`,
      `${round(e.seekMs)} ms [${e.runs.map((r) => round(r.seekMs)).join(' ')}]`,
      `${round(slow.ms)} ms (${slow.input})`,
      `${round(e.runs.reduce((t, r) => t + r.stallMs, 0))} ms`,
      e.runs[0].switches.join(' ') || '-']));
  }
  console.log(line(['budget', `${BUDGET.firstFrameMs} ms`, `${BUDGET.seekMs} ms`, `${BUDGET.ackMs} ms`, '0 ms', '']));
  console.log(`ABR: player.js and abr.fpr agree on ${results.abr.cases - results.abr.differ.length} of ${results.abr.cases} cases`);
  results.known = known;
  results.info = info;
  results.failures = failures;
  if (resultsPath) fs.writeFileSync(resultsPath, JSON.stringify(results, null, 2) + '\n');
  for (const t of info) console.log(`FOR INFORMATION ${t}: not the engine this browser's viewers get`);
  for (const k of known) console.log(`KNOWN MISS ${k}`);
  if (failures.length) {
    console.log(`FAIL\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log(known.length ? `PASS, with ${known.length} known miss${known.length > 1 ? 'es' : ''}` : 'PASS');
})().catch((e) => { console.error(e.stack || String(e)); process.exit(1); });
