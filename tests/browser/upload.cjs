// tests/browser/upload.cjs -- accounts and uploads in a real browser: sign in,
// stay signed in across a reload, upload a video and watch it, sign out, and
// the refusals. tools/check-browser.sol runs it against a fresh origin whose
// root has one account; by hand:
//
//   VP_USER=u VP_PASSWORD=p VP_VIDEO_FILE=clip.mp4 VP_NAME="Display" VP_MAX_MB=1 VP_LOCKOUT=3 \
//     node tests/browser/upload.cjs BASE_URL [RESULTS_JSON]
//
// The origin must run with --max-upload-mb=VP_MAX_MB and --lockout-after=VP_LOCKOUT.
// It checks:
//   - /upload without an account says to sign in;
//   - a wrong password gets the uniform message; VP_LOCKOUT wrong ones in a tab
//     stop the form for a while (with a name that has no account);
//   - the right password moves the page to /upload in the same document, with
//     the display name in the header, and a reload keeps it signed in
//     (the device's token in localStorage);
//   - a file over the cap is refused, naming the cap;
//   - a file that is not a video fails with ffprobe's reason;
//   - the video: chosen, given a title, Publish; the page shows it queued or
//     working, then done with a Watch it link to /watch/ID; the watch page and the
//     index show it with the display name;
//   - Sign out, and a reload stays signed out.

const fs = require('fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const [base, resultsPath] = process.argv.slice(2);
const env = (k) => { const v = process.env[k]; if (!v) { console.error(`upload.cjs: ${k} is not set`); process.exit(2); } return v; };
if (!base) { console.error('usage: node tests/browser/upload.cjs BASE_URL [RESULTS_JSON]'); process.exit(2); }
const USERNAME = env('VP_USER'), PASSWORD = env('VP_PASSWORD'), VIDEO_FILE = env('VP_VIDEO_FILE'), NAME = env('VP_NAME');
const MAX_MB = Number(env('VP_MAX_MB')), LOCKOUT = Number(env('VP_LOCKOUT'));
const NOBODY = `nobody-${Date.now()}`;
const TITLE = `Upload check ${Date.now()}`;
const pass = (what) => console.log('PASS ' + what);
const text = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, re, timeout) => page.waitForFunction((src) => new RegExp(src[0], src[1]).test(document.body.innerText), [re.source, re.flags], { timeout: timeout || 15000, polling: 50 })
  .catch(async () => { throw new Error(`the page never said ${re}; it says:\n${await text(page)}`); });

async function open(browser) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  return { context, page, errors };
}

async function signIn(page, user, password) {
  await page.fill('input[autocomplete="username"]', user);
  await page.fill('input[type="password"]', password);
  await page.click('button:has-text("Sign in")');
}

async function main() {
  const results = { base, steps: [] };
  const step = (name, ms) => results.steps.push({ name, ms: Math.round(ms) });
  const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {});
  let failed = false;
  try {
    // the brake, in a tab of its own, on a name with no account
    {
      const { context, page } = await open(browser);
      await page.goto(`${base}/signin`);
      for (let i = 0; i < LOCKOUT; i++) {
        await signIn(page, NOBODY, 'wrong');
        await waitText(page, /Wrong username or password\./);
        await page.evaluate(() => { for (const n of document.querySelectorAll('span')) if (n.innerText === 'Wrong username or password.') n.innerText = ''; });
      }
      await signIn(page, NOBODY, 'wrong');
      await waitText(page, /Too many failed sign-ins: try again in/);
      await context.close();
      pass(`${LOCKOUT} wrong passwords in a tab, each answered "Wrong username or password.", then the form refuses for a while`);
    }

    const { context, page, errors } = await open(browser);
    await page.goto(`${base}/upload`);
    await waitText(page, /Sign in to upload videos\./);
    pass('/upload without an account says to sign in');

    await page.goto(`${base}/signin`);
    await page.evaluate(() => { window.__sameDocument = true; });
    await signIn(page, USERNAME, 'not the password');
    await waitText(page, /Wrong username or password\./);
    pass('a wrong password: "Wrong username or password."');

    let t0 = Date.now();
    await signIn(page, USERNAME, PASSWORD);
    await page.waitForFunction(() => location.pathname === '/upload', null, { timeout: 20000 })
      .catch(async () => { throw new Error(`signing in did not reach /upload; at ${page.url()} the page says:\n${await text(page)}`); });
    await waitText(page, /Upload a video/);
    step('sign in to the upload page', Date.now() - t0);
    assert.equal(await page.evaluate(() => window.__sameDocument), true, 'signing in kept the document');
    assert.ok((await text(page)).includes(NAME), 'the header names the account');
    assert.ok(await page.evaluate(() => (localStorage.getItem('vp-device') || '').length === 64), 'the device token is in localStorage');
    pass(`signed in (${results.steps[0].ms} ms), moved to /upload in the same document, ${NAME} in the header, a 64-digit token in localStorage`);

    await page.reload();
    await waitText(page, /Upload a video/);
    assert.ok((await text(page)).includes(NAME), 'still signed in after a reload');
    pass('a reload stays signed in');

    // over the cap
    const big = `${process.env.TMPDIR || '/tmp'}/vp-upload-check-big.mp4`;
    fs.writeFileSync(big, Buffer.alloc(MAX_MB * 1000000 + 1000, 7));
    await page.setInputFiles('input[type="file"]', big);
    await waitText(page, new RegExp(`the limit is [0-9,]+ bytes \\(${MAX_MB} MB\\)`));
    pass(`a file over the cap is refused: "${(await text(page)).match(/[^\n]*the limit is[^\n]*/)[0]}"`);

    // not a video
    const junk = `${process.env.TMPDIR || '/tmp'}/vp-upload-check-junk.mp4`;
    fs.writeFileSync(junk, 'this is not a video\n'.repeat(100));
    await page.setInputFiles('input[type="file"]', junk);
    await waitText(page, /is here: give it a title/);
    await page.locator('label:has-text("Title") input').fill(`${TITLE} junk`);
    await page.click('button:has-text("Publish")');
    await waitText(page, /failed\s+not a video/i, 30000);
    pass(`a file that is not a video fails: "${(await text(page)).match(/not a video[^\n]*/)[0]}"`);

    // the video
    t0 = Date.now();
    await page.setInputFiles('input[type="file"]', VIDEO_FILE);
    await waitText(page, /is here: give it a title/, 30000);
    step('file chosen to received', Date.now() - t0);
    await page.locator('label:has-text("Title") input').fill(TITLE);
    const t1 = Date.now();
    await page.click('button:has-text("Publish")');
    await waitText(page, /queued|working/i, 10000);
    const seen = new Set();
    const watcher = setInterval(async () => {
      try { const m = (await text(page)).match(/(queued|working)\s*\n[^\n]*/i); if (m) seen.add(m[0].replace(/\s*\n/, ': ')); } catch (e) {}
    }, 100);
    await page.waitForSelector('a:has-text("Watch it")', { timeout: 180000 });
    clearInterval(watcher);
    step('Upload pressed to Done', Date.now() - t1);
    const href = await page.locator('a:has-text("Watch it")').first().getAttribute('href');
    assert.match(href, /^\/watch\/upload-check-\d+$/, 'the ID is the title\'s slug');
    pass(`uploaded: Done in ${results.steps[2].ms} ms after Upload (states seen: ${[...seen].join('; ') || 'none between polls'}), linked to ${href}`);
    results.states = [...seen];

    await page.locator('a:has-text("Watch it")').first().click();
    await page.waitForFunction((h) => location.pathname === h, href, { timeout: 10000 });
    await waitText(page, new RegExp(`${NAME} · 0 plays`));
    assert.ok((await text(page)).includes(TITLE), 'the watch page has the title');
    await page.waitForSelector('video[data-media]', { timeout: 10000 });
    pass(`the watch page has the video, the title and "${NAME} · 0 plays"`);

    // the catalogue's rescan puts it on the index
    await page.goto(`${base}/`);
    await page.waitForSelector(`a[href="${href}"]`, { timeout: 15000 });
    assert.ok((await text(page)).includes(NAME), 'the index names the uploader');
    const pointer = await (await fetch(`${base}/v/${href.slice(7)}`)).json();
    assert.equal(pointer.uploader, NAME);
    assert.equal(pointer.account, USERNAME);
    pass(`the index lists it; its pointer says uploader "${pointer.uploader}", account "${pointer.account}"`);

    await page.click('button:has-text("Sign out")');
    await page.waitForSelector('a[href="/signin"]', { timeout: 10000 });
    await page.reload();
    await page.waitForSelector('a[href="/signin"]', { timeout: 10000 });
    await page.waitForTimeout(1000);
    assert.ok(!(await text(page)).includes('Sign out'), 'still signed out after a reload');
    assert.equal(await page.evaluate(() => localStorage.getItem('vp-device')), null, 'the token is gone from localStorage');
    pass('signed out; a reload stays signed out and localStorage holds no token');
    assert.deepEqual(errors, [], 'no page errors');
    await context.close();
  } catch (e) {
    failed = true;
    results.failure = String(e && e.stack || e);
    console.error('FAIL ' + results.failure);
  } finally {
    await browser.close();
    if (resultsPath) fs.writeFileSync(resultsPath, JSON.stringify(results, null, 1) + '\n');
  }
  process.exitCode = failed ? 1 : 0;
}

main();
