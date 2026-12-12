// tests/browser/upload.cjs -- accounts and uploads in a real browser: sign up
// with a name (the browser makes the key), stay signed in across a reload,
// save the key file, upload a video and watch it, comment and like it, sort
// the list, sign out, sign in again elsewhere with the key file, and the
// refusals. tools/check-browser.sol runs
// it against a fresh origin; by hand:
//
//   VP_NAME=checker VP_VIDEO_FILE=clip.mp4 VP_MAX_MB=1 VP_LOCKOUT=3 \
//     node tests/browser/upload.cjs BASE_URL [RESULTS_JSON]
//
// The origin must run with --max-upload-mb=VP_MAX_MB and --lockout-after=VP_LOCKOUT,
// on localhost or https (WebCrypto needs a secure context). It checks:
//   - /upload without an account says to sign in;
//   - a name that breaks the rules is refused;
//   - signing up moves the page to the list of videos in the same document, with
//     NAME#TAG in the header and a notice to save the key file, and a reload
//     signs in by itself (the key in IndexedDB);
//   - Save the key file (on the list, under the notice) downloads it, naming the
//     handle and the public key;
//   - a file over the cap is refused, naming the cap;
//   - switching files while a prior cancel or request is in flight keeps the new file;
//   - a file that is not a video fails with ffprobe's reason;
//   - the video: chosen, given a title, Publish; the page shows it queued or
//     working, then done with a Watch it link to /watch/ID; the watch page and the
//     index show it under the handle;
//   - a comment posted shows under the video and the box empties; Like counts
//     one; the list sorted by likes marks the order and shows the counts;
//   - Sign out forgets the key, and a reload stays signed out;
//   - another browser signs in with the key file and moves to the list;
//   - a browser whose signatures are forged is refused VP_LOCKOUT times, then
//     gets no challenge for a while.

const fs = require('fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const [base, resultsPath] = process.argv.slice(2);
const env = (k) => { const v = process.env[k]; if (!v) { console.error(`upload.cjs: ${k} is not set`); process.exit(2); } return v; };
if (!base) { console.error('usage: node tests/browser/upload.cjs BASE_URL [RESULTS_JSON]'); process.exit(2); }
const NAME = env('VP_NAME'), VIDEO_FILE = env('VP_VIDEO_FILE');
const MAX_MB = Number(env('VP_MAX_MB')), LOCKOUT = Number(env('VP_LOCKOUT'));
const TITLE = `Upload check ${Date.now()}`;
const pass = (what) => console.log('PASS ' + what);
const text = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, re, timeout) => page.waitForFunction((src) => new RegExp(src[0], src[1]).test(document.body.innerText), [re.source, re.flags], { timeout: timeout || 15000, polling: 50 })
  .catch(async () => { throw new Error(`the page never said ${re}; it says:\n${await text(page)}`); });

async function open(browser, init, prepare) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, acceptDownloads: true });
  if (init) await context.addInitScript(init);
  if (prepare) await prepare(context);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  return { context, page, errors };
}

// Delay two real server orders, without changing their contents or order.
// This makes selection rollover deterministic even on a fast loopback link.
function uploadDelay() {
  let pending = null;
  const configure = context => context.routeWebSocket('**/*', client => {
    const server = client.connectToServer();
    client.onMessage(raw => {
      if (pending) {
        let message;
        try { message = JSON.parse(raw); } catch {}
        const selection = typeof message?.arg === 'string' && /^(\d+):start:/.exec(message.arg);
        if (selection) pending.selections.add(selection[1]);
      }
      server.send(raw);
    });
    server.onMessage(raw => {
      let frame;
      try { frame = JSON.parse(raw); } catch { client.send(raw); return; }
      // Accept the old shape here too, so this fixture can fail against 0.23.
      const order = typeof frame.detail === 'string' && /^(?:(\d+):)?(-1|0)$/.exec(frame.detail);
      if (pending && order &&
          (frame.emit === 'upload' || (frame.emit === 'vp-upload' && pending.selections.has(order[1])))) {
        pending.orders.push({ offset: Number(order[2]), deliver: () => client.send(raw) });
      } else {
        client.send(raw);
      }
    });
  });
  return {
    configure,
    hold() { pending = { selections: new Set(), orders: [] }; },
    async waitFor(index) {
      const deadline = Date.now() + 10000;
      while (pending.orders.length <= index && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.ok(pending.orders.length > index, 'upload order did not reach the delay fixture');
      return pending.orders[index].offset;
    },
    release() {
      const held = pending.orders;
      pending = null;
      for (const event of held) event.deliver();
    },
  };
}

async function checkReselection(page, delay, first, firstOffset, replacement) {
  const picker = page.locator('input[type="file"]');
  delay.hold();
  await picker.setInputFiles(first);
  assert.equal(await delay.waitFor(0), firstOffset);
  // Give each replacement a unique name: a late notice for an earlier
  // already-staged file cannot satisfy the assertion.
  await picker.setInputFiles(replacement);
  assert.equal(await delay.waitFor(1), 0);
  delay.release();
  await waitText(page, new RegExp(replacement.name.replace('.', '\\.') + ' \\(.*is here: give it a title'), 6000);
}

async function main() {
  const results = { base, steps: [] };
  const step = (name, ms) => results.steps.push({ name, ms: Math.round(ms) });
  const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {});
  const keyFile = `${process.env.TMPDIR || '/tmp'}/vp-upload-check-key-${Date.now()}.json`;
  let failed = false;
  try {
    const delay = uploadDelay();
    const { context, page, errors } = await open(browser, null, delay.configure);
    await page.goto(`${base}/upload`);
    await waitText(page, /Sign in to upload videos\./);
    pass('/upload without an account says to sign in');

    await page.goto(`${base}/register`);
    await page.evaluate(() => { window.__sameDocument = true; });
    const nameInput = page.locator('label:has-text("Name") input');
    await nameInput.fill('X!');
    await page.click('button:has-text("Make the account")');
    await waitText(page, /A name is 3 to 24 characters long\./);
    pass('a name that breaks the rules is refused');

    let t0 = Date.now();
    await nameInput.fill(NAME);
    await page.click('button:has-text("Make the account")');
    await page.waitForFunction(() => location.pathname === '/', null, { timeout: 20000 })
      .catch(async () => { throw new Error(`signing up did not reach the list; at ${page.url()} the page says:\n${await text(page)}`); });
    await waitText(page, /Save your key file now/);
    step('sign up to the list', Date.now() - t0);
    const handle = (await text(page)).match(new RegExp(`${NAME}#[a-z2-7]{6}`))[0];
    assert.equal(await page.evaluate(() => window.__sameDocument), true, 'signing up kept the document');
    pass(`signed up as ${handle} (${results.steps[0].ms} ms), moved to the list in the same document, told to save the key file`);

    const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Save the key file")')]);
    await download.saveAs(keyFile);
    const saved = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    assert.equal(saved.name, handle);
    assert.match(saved.public, /^[0-9a-f]{64}$/);
    assert.equal(download.suggestedFilename(), `${handle.replace('#', '-')}.vpkey.json`);
    pass(`Save the key file: ${download.suggestedFilename()}, naming ${saved.name} and its public key`);

    await page.goto(`${base}/upload`);
    await waitText(page, /Upload a video/);
    t0 = Date.now();
    await page.reload();
    await waitText(page, /Upload a video/);
    step('reload to signed in', Date.now() - t0);
    assert.ok((await text(page)).includes(handle), 'still signed in after a reload');
    pass(`a reload signs in by itself (${results.steps[1].ms} ms): the key stayed in IndexedDB`);

    // over the cap
    const big = `${process.env.TMPDIR || '/tmp'}/vp-upload-check-big.mp4`;
    fs.writeFileSync(big, Buffer.alloc(MAX_MB * 1000000 + 1000, 7));
    await page.setInputFiles('input[type="file"]', big);
    await waitText(page, new RegExp(`the limit is [0-9,]+ bytes \\(${MAX_MB} MB\\)`));
    pass(`a file over the cap is refused: "${(await text(page)).match(/[^\n]*the limit is[^\n]*/)[0]}"`);

    // A rejection for an empty file can be in flight when the user picks a
    // valid replacement. The rejection must not clear the new File object.
    const clip = fs.readFileSync(VIDEO_FILE);
    const file = (name, buffer) => ({ name, mimeType: 'video/mp4', buffer });
    await checkReselection(page, delay, file('empty.mp4', Buffer.alloc(0)), -1, file('after-empty.mp4', clip));
    pass('a delayed empty-file rejection does not stop the replacement');
    await checkReselection(page, delay, file('replaced.mp4', clip), 0, file('after-request.mp4', clip));
    pass('a delayed piece request does not stop the replacement');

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
    pass(`uploaded: Done in ${results.steps[3].ms} ms after Upload (states seen: ${[...seen].join('; ') || 'none between polls'}), linked to ${href}`);
    results.states = [...seen];

    await page.locator('a:has-text("Watch it")').first().click();
    await page.waitForFunction((h) => location.pathname === h, href, { timeout: 10000 });
    await waitText(page, new RegExp(`${handle} · 0 plays`));
    assert.ok((await text(page)).includes(TITLE), 'the watch page has the title');
    await page.waitForSelector('video[data-media]', { timeout: 10000 });
    pass(`the watch page has the video, the title and "${handle} · 0 plays"`);

    // a comment and a like
    const box = page.locator('textarea[aria-label="Comment"]');
    await box.fill('A comment from the browser check.');
    await page.click('button:has-text("Comment")');
    await waitText(page, new RegExp(`${handle}\\s+just now\\s+Delete\\s+A comment from the browser check\\.`));
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="Comment"]').value === '', null, { timeout: 5000 });
    await page.click('button:has-text("♥ 0 likes")');
    await waitText(page, /♥ 1 like/);
    pass('a comment posted shows under the video, the box empties, and Like counts one');

    // the catalogue's rescan puts it on the index
    await page.goto(`${base}/`);
    await page.waitForSelector(`a[href="${href}"]`, { timeout: 15000 });
    assert.ok((await text(page)).includes(handle), 'the index names the uploader');
    await page.click('a[href="/?sort=likes"]');
    await page.waitForFunction(() => location.search === '?sort=likes', null, { timeout: 5000 });
    await page.waitForSelector('a[href="/?sort=likes"] [aria-current="true"]', { timeout: 5000 });
    await waitText(page, /1 like · 1 comment/);
    pass('the list sorted by likes marks the order and shows the counts');
    const pointer = await (await fetch(`${base}/v/${href.slice(7)}`)).json();
    assert.equal(pointer.uploader, handle);
    assert.equal(pointer.account, handle);
    pass(`the index lists it; its pointer says uploader and account "${pointer.account}"`);

    // signing out forgets the key
    await page.goto(`${base}/signin`);
    await waitText(page, /Your account/);
    await page.click('button:has-text("Sign out and forget the key")');
    await page.waitForSelector('a[href="/register"]', { timeout: 10000 });
    await page.reload();
    await page.waitForSelector('a[href="/register"]', { timeout: 10000 });
    await page.waitForTimeout(1000);
    assert.ok(!(await text(page)).includes(handle), 'still signed out after a reload');
    pass('signed out: the key is forgotten, and a reload stays signed out');
    assert.deepEqual(errors, [], 'no page errors');
    await context.close();

    // another browser, with the key file
    {
      const { context, page, errors } = await open(browser);
      await page.goto(`${base}/signin`);
      await waitText(page, /choose its key file/);
      t0 = Date.now();
      await page.setInputFiles('input[data-signkey-import]', keyFile);
      await page.waitForFunction(() => location.pathname === '/', null, { timeout: 20000 })
        .catch(async () => { throw new Error(`the key file did not reach the list; at ${page.url()} the page says:\n${await text(page)}`); });
      await waitText(page, new RegExp(handle));
      step('key file to signed in', Date.now() - t0);
      assert.deepEqual(errors, [], 'no page errors');
      pass(`another browser signs in as ${handle} with the key file and moves to the list (${results.steps[4].ms} ms)`);
      await context.close();
    }

    // forged signatures, then the brake
    {
      const forge = () => { crypto.subtle.sign = async () => new Uint8Array(64).buffer; };
      const { context, page } = await open(browser, forge);
      await page.goto(`${base}/signin`);
      await page.setInputFiles('input[data-signkey-import]', keyFile);
      await waitText(page, /The browser's signature was refused\./);
      for (let i = 1; i < LOCKOUT; i++) {
        await page.reload();
        await waitText(page, /The browser's signature was refused\./);
      }
      await page.reload();
      await waitText(page, /Too many refused signatures: try again in/);
      assert.ok(!(await text(page)).includes(handle), 'never signed in');
      pass(`${LOCKOUT} forged signatures are refused, then the browser gets no challenge for a while`);
      await context.close();
    }
  } catch (e) {
    failed = true;
    results.failure = String(e && e.stack || e);
    console.error('FAIL ' + results.failure);
  } finally {
    await browser.close();
    try { fs.unlinkSync(keyFile); } catch (e) {}
    if (resultsPath) fs.writeFileSync(resultsPath, JSON.stringify(results, null, 1) + '\n');
  }
  process.exitCode = failed ? 1 : 0;
}

main();
