// Run against a disposable vp serve with the sample; playback records a play.
// node tests/browser/loading.cjs http://127.0.0.1:8080
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const base = process.argv[2];
const id = process.env.VIDEO || 'sample';

async function check(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12000);
  const pointer = await (await page.request.get(base + '/v/' + id)).json();
  let releasePoster, releaseManifest, releaseImages;
  const poster = new Promise(resolve => { releasePoster = resolve; });
  const manifest = new Promise(resolve => { releaseManifest = resolve; });
  const images = new Promise(resolve => { releaseImages = resolve; });
  await page.route('**/o/*', async route => {
    const name = route.request().url().split('/').pop();
    if (name === pointer.manifest) await manifest;
    else if (name === pointer.poster) await poster;
    else if (route.request().resourceType() === 'image') await images;
    await route.continue();
  });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  const link = page.locator('a[href="/watch/' + id + '"]').first();
  const thumb = link.locator('[data-photo]');
  await thumb.waitFor();
  assert.equal(await thumb.evaluate(el => getComputedStyle(el, '::before').animationName), 'vp-sweep');
  assert.equal(await thumb.getAttribute('data-detail'), null);
  releaseImages();
  await thumb.locator('img[data-ready=ok]').waitFor();
  await page.getByRole('button', {name:'Diagnostics'}).click();
  await page.locator('[data-diagnostics=on]').waitFor();
  await link.click();
  const player = page.locator('[data-media-screen]');
  await player.waitFor();
  await page.locator('#vp-loading').waitFor({state:'hidden'});
  await page.locator('[data-wait=Poster]').waitFor();
  releasePoster();
  await page.locator('[data-wait=Poster]').waitFor({state:'detached'});
  await page.getByRole('button',{name:'Play',exact:true}).first().click();
  await page.locator('[data-wait=LoadingManifest]').waitFor();
  await page.waitForFunction(() => /LoadingManifest · [1-9].*ms buffered/.test(document.querySelector('[data-media-screen]')?.dataset.detail));
  assert.equal(await player.evaluate(el => getComputedStyle(el,'::after').pointerEvents), 'none');
  await page.getByRole('button', {name:'Diagnostics'}).click();
  await page.locator('[data-diagnostics=off]').waitFor();
  assert.equal(await player.evaluate(el => getComputedStyle(el,'::after').content), 'none');
  releaseManifest();
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0.1);
  assert.equal(await player.getAttribute('data-wait'), null);
  await page.goBack();
  await link.waitFor();
  assert.deepEqual(errors, []);
  console.log('Delayed thumbnail, poster, manifest, diagnostics, playback and Back passed');
}

(async () => {
  const browser = await chromium.launch();
  try { await check(browser); } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
