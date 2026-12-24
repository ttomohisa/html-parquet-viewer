'use strict';
// Runs without Cloudflare credentials, on a fresh runner and browser profile.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');

function previewTarget(url, name, digest) {
  assert.match(name, /^r[1-9]\d*-pr-[1-9]\d*$/);
  assert.match(digest, /^[a-f0-9]{64}$/);
  const origin = 'https://' + name + '-bk-previews.ttomohisa.workers.dev';
  assert.ok(url === origin || url === origin + '/', 'Unexpected Cloudflare preview URL');
  return origin + '/';
}

function verifyHTML(status, body, digest) {
  assert.equal(status, 200, 'Preview returned HTTP ' + status);
  assert.equal(createHash('sha256').update(body).digest('hex'), digest, 'Deployed HTML digest mismatch');
}

async function waitForDeployment(url, digest) {
  // A reused preview URL can serve the preceding commit while deployment propagates.
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, {redirect:'error', signal:AbortSignal.timeout(15000)});
      verifyHTML(response.status, Buffer.from(await response.arrayBuffer()), digest);
      return;
    } catch (error) {
      if (attempt === 12) throw error;
      console.log('Waiting for the current preview (' + attempt + '/12)');
      await delay(5000);
    }
  }
}

async function checkControls(page) {
  const language = page.locator('#language');
  const file = page.locator('#choose-file');
  await language.waitFor();
  await file.waitFor();
  assert.ok((await page.title()).trim(), 'Empty title');
  const initial = await page.evaluate(() => document.documentElement.lang.split('-')[0]);
  assert.ok(['ja','en'].includes(initial));
  const labels = new Set();
  for (const lang of [initial, initial === 'ja' ? 'en' : 'ja']) {
    await page.locator('html[lang|="' + lang + '"]').waitFor({state:'attached'});
    labels.add((await file.innerText()).trim());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'Horizontal overflow in ' + lang);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), file.click()]);
    assert.equal(await chooser.element().getAttribute('id'), 'file');
    await chooser.setFiles([]);
    await language.click();
  }
  await page.locator('html[lang|="' + initial + '"]').waitFor({state:'attached'});
  assert.equal(labels.size, 2, 'Choose file was not localized');
}

async function checkViewport(browser, url, digest, width, height) {
  const context = await browser.newContext({
    viewport:{width, height}, hasTouch:width <= 620, locale:'ja-JP',
    serviceWorkers:'block', acceptDownloads:false, reducedMotion:'reduce'
  });
  const page = await context.newPage();
  const label = browser.browserType().name() + '-' + width;
  const problems = [];
  try {
    page.setDefaultTimeout(8000);
    page.on('pageerror', () => problems.push('uncaught exception'));
    page.on('console', message => {
      if (message.type() === 'error') problems.push('console error');
    });
    let initial = true, verified = false;
    await context.route(/^https?:\/\//i, async route => {
      const request = route.request();
      if (initial && request.isNavigationRequest() && request.method() === 'GET' && request.url() === url) {
        initial = false;
        // Large documents can be evicted from the browser's response cache.
        // Verify the actual bytes first, then deliver that same response to the page.
        try {
          // Firefox advertises zstd, which this Playwright request client cannot decode.
          const response = await route.fetch({headers:{'accept-encoding':'gzip'}, maxRedirects:0, timeout:45000});
          verifyHTML(response.status(), await response.body(), digest);
          verified = true;
          await route.fulfill({response});
        } catch (error) {
          console.error('HTML verification failed:', error.message.split('\n')[0]);
          await route.abort().catch(() => {});
        }
        return;
      }
      problems.push('unexpected ' + request.resourceType() + ' request');
      return route.abort();
    });
    await context.routeWebSocket('**/*', socket => {
      problems.push('unexpected WebSocket');
      return socket.close();
    });
    const response = await page.goto(url, {waitUntil:'load', timeout:60000});
    assert.ok(response && response.url() === url && !response.request().redirectedFrom(), 'Unexpected navigation');
    assert.ok(verified, 'The published document was not verified');
    await checkControls(page);
    assert.deepEqual(problems, [], 'Browser errors or additional requests');
    console.log('PASS', label, 'HTML, ja/en, file chooser, layout, network');
  } catch (error) {
    await page.screenshot({path:'test-results/preview-browser/' + label + '.png', timeout:5000}).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

async function main() {
  const {PREVIEW_URL, PREVIEW_NAME, HTML_SHA256} = process.env;
  const url = previewTarget(PREVIEW_URL, PREVIEW_NAME, HTML_SHA256);
  await waitForDeployment(url, HTML_SHA256);
  const {chromium, firefox, webkit} = require('playwright');
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch();
    try {
      for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) {
        try {
          await checkViewport(browser, url, HTML_SHA256, width, height);
        } catch (error) {
          console.error('FAIL', engine.name(), width, error.message.split('\n')[0]);
          process.exitCode = 1;
        }
      }
    } finally {
      await browser.close();
    }
  }
}

module.exports = {previewTarget, verifyHTML, checkViewport};
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
